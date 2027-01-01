import test from 'node:test';
import assert from 'node:assert/strict';
import { Account, Address, Contract, Keypair, Transaction, TransactionBuilder, xdr, nativeToScVal } from '@stellar/stellar-sdk';
import { capture, type CaptureServer } from '../src/capture.js';
import { analyzeEvidence } from '../src/analyzer.js';
import { NETWORK, type Manifest } from '../src/model.js';

const manifest: Manifest = {
  schemaVersion: 1, network: 'testnet', rpcUrl: 'https://rpc.example.test', source: Keypair.random().publicKey(),
  baseline: Address.contract(Buffer.alloc(32, 1)).toString(),
  candidate: Address.contract(Buffer.alloc(32, 2)).toString(),
  calls: [
    { id: 'read-a', method: 'get', args: [{ type: 'u32', value: 1 }] },
    { id: 'read-b', method: 'get', args: [{ type: 'u32', value: 2 }] },
  ], thresholds: { maxConflictPairIncrease: 0, maxConflictRatioIncrease: 0 }, maxLedgerDrift: 1,
};
// This server is a synthetic offline fixture; it never contacts a network.
function server(simulate?: CaptureServer['_simulateTransaction']): CaptureServer {
  return {
    getNetwork: async () => ({ passphrase: NETWORK, protocolVersion: '30' }),
    getAccount: async () => new Account(manifest.source, '100'),
    _simulateTransaction: simulate ?? (async tx => {
      assert.ok(tx instanceof Transaction);
      const operation = tx.operations[0]!;
      assert.equal(operation.type, 'invokeHostFunction');
      assert.ok(operation.type === 'invokeHostFunction' && operation.func.type === 'hostFunctionTypeInvokeContract');
      const contractId = Address.fromScAddress(operation.func.invokeContract.contractAddress).toString();
      const data = new xdr.SorobanTransactionData({
        ext: xdr.SorobanTransactionDataExt.v0(), resourceFee: 1n,
        resources: new xdr.SorobanResources({ footprint: new xdr.LedgerFootprint({ readOnly: [new Contract(contractId).getFootprint()], readWrite: [] }), instructions: 100, diskReadBytes: 200, writeBytes: 0 }),
      });
      return { id: 'synthetic', latestLedger: 10, transactionData: data.toXDR('base64'), minResourceFee: '1', results: [{ xdr: nativeToScVal(0n, { type: 'u64' }).toXDR('base64'), auth: [] }] };
    }),
  };
}

test('capture preserves raw responses and interleaves matching calls with one source sequence', async () => {
  const evidence = await capture(manifest, server());
  assert.deepEqual(evidence.samples.map(s => `${s.side}/${s.callId}`), ['baseline/read-a', 'candidate/read-a', 'baseline/read-b', 'candidate/read-b']);
  assert.ok(evidence.samples.every(s => parseRequest(s.requestXdr).sequence === '101'));
  assert.equal((evidence.samples[0]!.response as { id: string }).id, 'synthetic');
  const result = analyzeEvidence(evidence);
  assert.equal(result.verdict, 'PASS', JSON.stringify(result));
  assert.equal(result.baseline?.conflictCount, 0);
  assert.equal(result.delta?.minResourceFee, '0');
});
function parseRequest(s: string): Transaction {
  const tx = TransactionBuilder.fromXDR(s, NETWORK); assert.ok(tx instanceof Transaction); return tx;
}
test('sample timestamps cannot postdate completed evidence', async () => {
  const evidence = await capture(manifest, server());
  evidence.samples[0]!.capturedAt = new Date(Date.parse(evidence.capturedAt) + 1000).toISOString();
  assert.match(analyzeEvidence(evidence).reasons[0]!, /after evidence completion/);
});

test('capture records every transport failure, and the resulting evidence can never pass', async () => {
  const evidence = await capture(manifest, server(async () => { throw new Error('synthetic network outage'); }));
  assert.equal(evidence.samples.length, 4);
  assert.ok(evidence.samples.every(s => s.transportError === 'synthetic network outage' && !s.response));
  assert.equal(analyzeEvidence(evidence).verdict, 'UNKNOWN');
});
test('capture preserves RPC simulation error responses without manufacturing footprints', async () => {
  const evidence = await capture(manifest, server(async () => ({ id: 'synthetic', latestLedger: 10, error: 'synthetic host failure' })));
  assert.equal(evidence.samples.length, 4);
  assert.equal(analyzeEvidence(evidence).exitCode, 2);
});
test('capture rejects a non-testnet endpoint before accessing any account', async () => {
  let accountCalls = 0;
  const wrong = server();
  wrong.getNetwork = async () => ({ passphrase: 'Public Global Stellar Network ; September 2015', protocolVersion: '30' });
  wrong.getAccount = async () => { accountCalls++; return new Account(manifest.source, '100'); };
  await assert.rejects(capture(manifest, wrong), /not Stellar testnet/);
  assert.equal(accountCalls, 0);
});
test('capture preflight account failures reject rather than create plausible successful evidence', async () => {
  const failed = server(); failed.getAccount = async () => { throw new Error('synthetic missing account'); };
  await assert.rejects(capture(manifest, failed), /missing account/);
});
test('malformed optional RPC event/auth/state XDR and parsed-object masquerading fail closed', async () => {
  const original = await capture(manifest, server());
  for (const mutation of [
    (raw: Record<string, unknown>) => { raw.events = ['not-base64-xdr']; },
    (raw: Record<string, unknown>) => { (raw.results as { auth: string[] }[])[0]!.auth = ['not-base64-xdr']; },
    (raw: Record<string, unknown>) => { raw.stateChanges = [{ key: 'bad', before: null, after: null }]; },
    (raw: Record<string, unknown>) => { raw._parsed = true; },
  ]) {
    const evidence = structuredClone(original);
    mutation(evidence.samples[0]!.response as Record<string, unknown>);
    assert.equal(analyzeEvidence(evidence).verdict, 'UNKNOWN');
  }
});

test('contradictory fee metadata cannot produce a successful estimate', async () => {
  const evidence = await capture(manifest, server());
  (evidence.samples[0]!.response as Record<string, unknown>).minResourceFee = '2';
  assert.match(analyzeEvidence(evidence).reasons[0]!, /fee disagrees/);
});

test('restore preambles and missing success fields are UNKNOWN, even if other samples succeed', async () => {
  const evidence = await capture(manifest, server());
  const raw = evidence.samples[0]!.response as Record<string, unknown>;
  raw.restorePreamble = { minResourceFee: '1', transactionData: raw.transactionData };
  assert.equal(analyzeEvidence(evidence).verdict, 'UNKNOWN');
  delete raw.restorePreamble; delete raw.minResourceFee;
  assert.equal(analyzeEvidence(evidence).verdict, 'UNKNOWN');
});
