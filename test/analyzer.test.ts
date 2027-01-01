import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Account, Address, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { analyzeEvidence, analyzeFootprints, renderReport, unknownReport } from '../src/analyzer.js';
import { argumentToScVal, NETWORK, type Evidence, type Manifest, type Sample } from '../src/model.js';

// Every fixture below is synthetic and offline; XDR is constructed with the official SDK 17.5 API.
const now = '2026-01-01T00:00:00.000Z';
const kp = Keypair.random();
const contractA = Address.contract(Buffer.alloc(32, 1)).toString();
const contractB = Address.contract(Buffer.alloc(32, 2)).toString();
const manifest: Manifest = {
  schemaVersion: 1, network: 'testnet', rpcUrl: 'https://rpc.example.test', source: kp.publicKey(),
  baseline: contractA, candidate: contractB,
  calls: [{ id: 'one', method: 'increment', args: [{ type: 'u32', value: 7 }] }, { id: 'two', method: 'increment', args: [{ type: 'u32', value: 7 }] }],
  thresholds: { maxConflictPairIncrease: 0, maxConflictRatioIncrease: 0 }, maxLedgerDrift: 2,
};
function key(label: string): xdr.LedgerKey {
  const address = Address.contract(createHash('sha256').update(label).digest());
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: address.toScAddress(), key: nativeToScVal(label, { type: 'symbol' }), durability: xdr.ContractDataDurability.persistent }));
}
function txXdr(side: 'baseline' | 'candidate', call = manifest.calls[0]!) {
  return new TransactionBuilder(new Account(manifest.source, '77'), { fee: '100', networkPassphrase: NETWORK })
    .addOperation(new Contract(manifest[side]).call(call.method, ...call.args.map(argumentToScVal))).setTimeout(300).build().toXDR();
}
function response(footprint: { readOnly?: xdr.LedgerKey[]; readWrite?: xdr.LedgerKey[] }, ledger = 100, retval = nativeToScVal(8, { type: 'u32' }).toXDR('base64')) {
  const data = new xdr.SorobanTransactionData({ ext: xdr.SorobanTransactionDataExt.v0(), resources: new xdr.SorobanResources({ footprint: new xdr.LedgerFootprint({ readOnly: footprint.readOnly ?? [], readWrite: footprint.readWrite ?? [] }), instructions: 10, diskReadBytes: 20, writeBytes: 30 }), resourceFee: 4n });
  return { latestLedger: ledger, results: [{ xdr: retval }], transactionData: data.toXDR('base64'), minResourceFee: '4' };
}
function syntheticEvidence(opts: { footprints?: Record<string, { readOnly?: xdr.LedgerKey[]; readWrite?: xdr.LedgerKey[] }>; ledgers?: number[]; returns?: string[]; fail?: boolean } = {}): Evidence {
  const samples: Sample[] = [];
  let ix = 0;
  for (const side of ['baseline', 'candidate'] as const) for (const call of manifest.calls) {
    const id = `${side}/${call.id}`;
    const footprint = opts.footprints?.[id] ?? { readWrite: [key('synthetic-shared')] };
    const instance = new Contract(manifest[side]).getFootprint();
    const completeFootprint = { readOnly: [instance, ...(footprint.readOnly ?? [])], readWrite: footprint.readWrite ?? [] };
    const sample: Sample = { side, callId: call.id, contractId: manifest[side], capturedAt: now, requestXdr: txXdr(side, call), response: response(completeFootprint, opts.ledgers?.[ix] ?? 100, opts.returns?.[ix] ?? nativeToScVal(8, { type: 'u32' }).toXDR('base64')) };
    if (opts.fail && ix === 0) { delete sample.response; sample.transportError = 'synthetic RPC failure'; }
    samples.push(sample); ix++;
  }
  return { schemaVersion: 1, capturedAt: now, network: { name: 'testnet', rpcUrl: manifest.rpcUrl, passphrase: NETWORK, protocolVersion: 23 }, manifest: structuredClone(manifest), samples };
}
const conflict = (...footprints: { readOnly?: string[]; readWrite?: string[] }[]) => analyzeFootprints(footprints.map((footprint, i) => ({ id: String(i), footprint: { readOnly: footprint.readOnly ?? [], readWrite: footprint.readWrite ?? [] } })));

test('terminal report sanitizes control characters and injected lines in error reasons', () => {
  const rendered = renderReport(unknownReport(new Error('bad\x1b[2J\nPASS')));
  assert.doesNotMatch(rendered, /\x1b/);
  assert.doesNotMatch(rendered, /\nPASS/);
  assert.match(rendered, /Reason: bad/);
});
test('footprint conflict matrix covers read/read, read/write, write/write and disjoint', () => {
  assert.equal(conflict({ readOnly: ['k'] }, { readOnly: ['k'] }).conflictCount, 0);
  assert.deepEqual(conflict({ readOnly: ['k'] }, { readWrite: ['k'] }).pairs, [{ calls: ['0', '1'], keys: ['k'] }]);
  assert.equal(conflict({ readWrite: ['k'] }, { readWrite: ['k'] }).conflictCount, 1);
  assert.equal(conflict({ readWrite: ['k'] }, { readWrite: ['z'] }).conflictCount, 0);
});
test('duplicate keys are deduplicated per call and a pair lists each shared key once', () => {
  const result = conflict({ readWrite: ['k', 'k', 'z'] }, { readOnly: ['k', 'k'], readWrite: ['z', 'z'] });
  assert.deepEqual(result.pairs, [{ calls: ['0', '1'], keys: ['k', 'z'] }]);
  assert.equal(result.hotKeys.reduce((n, k) => n + k.conflictPairs, 0), 2);
});
test('duplicate call IDs are rejected', () => assert.throws(() => analyzeFootprints([{ id: 'x', footprint: { readOnly: [], readWrite: [] } }, { id: 'x', footprint: { readOnly: [], readWrite: [] } }]), /Duplicate call ID/));
test('same-user calls remain distinct scheduled calls and conflict on shared writable key', () => {
  const result = conflict({ readWrite: ['same-user-state'] }, { readWrite: ['same-user-state'] });
  assert.equal(result.callCount, 2); assert.equal(result.conflictCount, 1);
});
test('synthetic evidence with equal returns, valid provenance and bounded ledgers passes', () => {
  const report = analyzeEvidence(syntheticEvidence());
  assert.equal(report.verdict, 'PASS'); assert.equal(report.exitCode, 0);
  assert.equal(report.baseline?.conflictCount, 1); assert.equal(report.candidate?.conflictCount, 1);
});
test('read/read, read/write, write/write and disjoint evidence footprints are decoded from SDK XDR', () => {
  const shared = key('shared'); const unique = key('unique');
  const evidence = syntheticEvidence({ footprints: {
    'baseline/one': { readOnly: [shared] }, 'baseline/two': { readOnly: [shared] },
    'candidate/one': { readOnly: [shared] }, 'candidate/two': { readWrite: [shared] },
  } });
  evidence.manifest.thresholds = { maxConflictPairIncrease: 1, maxConflictRatioIncrease: 1 };
  const result = analyzeEvidence(evidence);
  assert.equal(result.verdict, 'PASS'); assert.equal(result.baseline?.conflictCount, 0); assert.equal(result.candidate?.conflictCount, 1);
  assert.match(result.candidate?.hotKeys[0]?.description ?? '', /contractData\/persistent\/key:/);
  const disjoint = analyzeEvidence(syntheticEvidence({ footprints: { 'baseline/one': { readWrite: [shared] }, 'baseline/two': { readWrite: [unique] }, 'candidate/one': { readWrite: [shared] }, 'candidate/two': { readWrite: [unique] } } }));
  assert.equal(disjoint.baseline?.conflictCount, 0); assert.equal(disjoint.candidate?.conflictCount, 0);
});
test('returns must match for equivalent calls independent of footprint differences', () => {
  const returns = [nativeToScVal(8, { type: 'u32' }).toXDR('base64'), nativeToScVal(8, { type: 'u32' }).toXDR('base64'), nativeToScVal(8, { type: 'u32' }).toXDR('base64'), nativeToScVal(9, { type: 'u32' }).toXDR('base64')];
  const report = analyzeEvidence(syntheticEvidence({ returns }));
  assert.equal(report.verdict, 'UNKNOWN'); assert.match(report.reasons[0]!, /Non-equivalent/);
});
test('malformed XDR, malformed response, and RPC failure fail closed as UNKNOWN', () => {
  const malformed = syntheticEvidence(); malformed.samples[0]!.requestXdr = 'not-xdr';
  assert.equal(analyzeEvidence(malformed).exitCode, 2);
  const badResponse = syntheticEvidence(); (badResponse.samples[0]!.response as Record<string, unknown>).latestLedger = -1;
  assert.equal(analyzeEvidence(badResponse).verdict, 'UNKNOWN');
  assert.match(analyzeEvidence(syntheticEvidence({ fail: true })).reasons[0]!, /RPC failure/);
});
test('network/request provenance mismatch, missing or extra samples and ledger drift fail closed', () => {
  const wrongNetwork = syntheticEvidence(); wrongNetwork.network.rpcUrl = 'https://other.example';
  assert.equal(analyzeEvidence(wrongNetwork).verdict, 'UNKNOWN');
  const wrongRequest = syntheticEvidence(); wrongRequest.samples[0]!.requestXdr = txXdr('candidate');
  assert.match(analyzeEvidence(wrongRequest).reasons[0]!, /Invocation\/arguments mismatch|provenance/);
  const wrongInstance = syntheticEvidence();
  const wrongData = response({ readOnly: [new Contract(manifest.candidate).getFootprint()] });
  wrongInstance.samples[0]!.response = wrongData;
  assert.match(analyzeEvidence(wrongInstance).reasons[0]!, /missing invoked contract instance/);
  const missing = syntheticEvidence(); missing.samples.pop(); assert.equal(analyzeEvidence(missing).exitCode, 2);
  const extra = syntheticEvidence(); extra.samples.push(structuredClone(extra.samples[0]!)); assert.equal(analyzeEvidence(extra).exitCode, 2);
  assert.equal(analyzeEvidence(syntheticEvidence({ ledgers: [100, 100, 100, 102] })).verdict, 'PASS');
  assert.match(analyzeEvidence(syntheticEvidence({ ledgers: [100, 100, 100, 103] })).reasons[0]!, /ledger drift/);
});
test('ratio threshold equality is exact at one tenth over ten possible pairs', () => {
  const originalCalls = manifest.calls;
  try {
    manifest.calls = Array.from({ length: 5 }, (_, i) => ({ id: `ratio-${i}`, method: 'increment', args: [{ type: 'u32', value: i }] }));
    const graph = (side: 'baseline' | 'candidate', edges: number[][]) => {
      const footprints: Record<string, { readWrite: xdr.LedgerKey[] }> = {};
      for (const [a, b] of edges) {
        const shared = key(`edge-${a}-${b}`);
        for (const index of [a, b]) {
          const id = `${side}/ratio-${index}`; (footprints[id] ??= { readWrite: [] }).readWrite.push(shared);
        }
      }
      return footprints;
    };
    const baselineEdges = [[0, 1], [0, 2], [0, 3], [0, 4], [1, 2], [1, 3], [1, 4]];
    const candidateEdges = [...baselineEdges, [2, 3]];
    const evidence = syntheticEvidence({ footprints: { ...graph('baseline', baselineEdges), ...graph('candidate', candidateEdges) } });
    evidence.manifest.thresholds = { maxConflictPairIncrease: 1, maxConflictRatioIncrease: 0.1 };
    const report = analyzeEvidence(evidence);
    assert.equal(report.baseline?.possiblePairs, 10); assert.equal(report.delta?.conflictCount, 1);
    assert.equal(report.delta?.conflictRatio, 0.1); assert.equal(report.verdict, 'PASS');
  } finally { manifest.calls = originalCalls; }
});
test('thresholds block only on strict exceed; equality passes', () => {
  const evidence = syntheticEvidence({ footprints: {
    'baseline/one': { readWrite: [key('a')] }, 'baseline/two': { readWrite: [key('b')] },
    'candidate/one': { readWrite: [key('c')] }, 'candidate/two': { readWrite: [key('c')] },
  } });
  evidence.manifest.thresholds = { maxConflictPairIncrease: 1, maxConflictRatioIncrease: 1 };
  assert.equal(analyzeEvidence(evidence).verdict, 'PASS');
  evidence.manifest.thresholds.maxConflictPairIncrease = 0;
  assert.equal(analyzeEvidence(evidence).verdict, 'BLOCKED');
  evidence.manifest.thresholds.maxConflictPairIncrease = 1; evidence.manifest.thresholds.maxConflictRatioIncrease = 0;
  assert.equal(analyzeEvidence(evidence).verdict, 'BLOCKED');
});
test('compiled CLI emits report JSON, exit codes, rejects invalid input and does not overwrite', async () => {
  const project = new URL('..', import.meta.url).pathname;
  const dir = await mkdtemp(join(project, 'test/.compiled-cli-'));
  try {
    execFileSync(join(project, 'node_modules/.bin/tsc'), ['--outDir', dir, '--declaration', 'false'], { cwd: project });
    const cli = join(dir, 'cli.js');
    const evidencePath = join(dir, 'evidence.json'), reportPath = join(dir, 'report.json');
    await writeFile(evidencePath, JSON.stringify(syntheticEvidence()));
    const passed = spawnSync(process.execPath, [cli, 'replay', evidencePath, '--json', reportPath], { encoding: 'utf8' });
    assert.equal(passed.status, 0, `${passed.stdout}\n${passed.stderr}`); assert.match(passed.stdout, /ParallelScope PASS/);
    assert.equal(JSON.parse(await readFile(reportPath, 'utf8')).verdict, 'PASS');
    const overwrite = spawnSync(process.execPath, [cli, 'replay', evidencePath, '--json', reportPath], { encoding: 'utf8' });
    assert.equal(overwrite.status, 2); assert.equal(JSON.parse(await readFile(reportPath, 'utf8')).verdict, 'PASS');
    const blockedEvidence = syntheticEvidence({ footprints: { 'baseline/one': { readWrite: [key('a')] }, 'baseline/two': { readWrite: [key('b')] }, 'candidate/one': { readWrite: [key('c')] }, 'candidate/two': { readWrite: [key('c')] } } });
    blockedEvidence.manifest.thresholds.maxConflictPairIncrease = 0;
    const blockedPath = join(dir, 'blocked.json'); await writeFile(blockedPath, JSON.stringify(blockedEvidence));
    assert.equal(spawnSync(process.execPath, [cli, 'replay', blockedPath], { encoding: 'utf8' }).status, 1);
    const invalidJson = join(dir, 'invalid.json'), invalidReport = join(dir, 'invalid-report.json');
    await writeFile(invalidJson, '{ malformed');
    const invalid = spawnSync(process.execPath, [cli, 'replay', invalidJson, '--json', invalidReport], { encoding: 'utf8' });
    assert.equal(invalid.status, 2); assert.equal(JSON.parse(await readFile(invalidReport, 'utf8')).verdict, 'UNKNOWN');
    assert.equal(spawnSync(process.execPath, [cli, 'replay', join(dir, 'missing.json')], { encoding: 'utf8' }).status, 2);
    assert.equal(spawnSync(process.execPath, [cli, 'replay', evidencePath, '--bogus', 'x'], { encoding: 'utf8' }).status, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
