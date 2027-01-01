import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { xdr } from '@stellar/stellar-sdk';
import { analyzeEvidence, analyzeFootprints, type Footprint } from '../src/analyzer.js';
import type { Evidence } from '../src/model.js';
import { INITIAL_BALANCES, assertConservation, assertState, assertSupplyDependency } from '../scripts/token-case.js';
import { verifyChecksums } from '../scripts/saved-evidence.js';

const directory = new URL('../evidence/token-supply-2027-01-01/', import.meta.url);
function captured(file: string): Evidence { return JSON.parse(readFileSync(new URL(file, directory), 'utf8')); }
function model(extraRead: boolean) {
  const fp = (readOnly: string[], readWrite: string[]): Footprint => ({ readOnly, readWrite });
  return analyzeFootprints([
    { id: 'T1', footprint: fp(extraRead ? ['supply'] : [], ['balance-1', 'balance-2']) },
    { id: 'T2', footprint: fp(extraRead ? ['supply'] : [], ['balance-3', 'balance-4']) },
    { id: 'M', footprint: fp([], ['balance-5', 'supply']) },
    { id: 'B', footprint: fp([], ['balance-6', 'supply']) },
    { id: 'S', footprint: fp(['supply'], []) },
  ]);
}
test('the modeled supply read adds four transfer/mint-burn edges, never a read/read edge', () => {
  const baseline = model(true), candidate = model(false);
  assert.equal(baseline.conflictCount, 7); assert.equal(candidate.conflictCount, 3);
  const remaining = new Set(candidate.pairs.map(p => p.calls.join('/')));
  assert.deepEqual(baseline.pairs.filter(p => !remaining.has(p.calls.join('/'))).map(p => p.calls), [['T1', 'M'], ['T1', 'B'], ['T2', 'M'], ['T2', 'B']]);
  assert.ok(!baseline.pairs.some(p => p.calls.join('/') === 'T1/T2'));
  assert.deepEqual(candidate.pairs.map(p => p.calls), [['M', 'B'], ['M', 'S'], ['B', 'S']]);
});
test('removing the global read does not remove an actual shared-balance conflict', () => {
  const result = analyzeFootprints([{ id: 'transfer', footprint: { readOnly: [], readWrite: ['balance-1', 'balance-2'] } }, { id: 'mint', footprint: { readOnly: [], readWrite: ['balance-1', 'supply'] } }]);
  assert.equal(result.conflictCount, 1); assert.deepEqual(result.pairs[0]?.keys, ['balance-1']);
});
test('conservation uses exact bounded integer balances and rejects inflation or overflow', () => {
  assert.doesNotThrow(() => assertConservation(INITIAL_BALANCES, 300n));
  assert.doesNotThrow(() => assertConservation([95n, 55n, 73n, 47n, 21n, 17n], 308n));
  assert.throws(() => assertConservation([101n, ...INITIAL_BALANCES.slice(1)], 300n), /do not sum/);
  assert.throws(() => assertConservation([-1n, 0n, 0n, 0n, 0n, 0n], 0n));
  assert.throws(() => assertConservation([0xffffffffffffffffn, 1n, 0n, 0n, 0n, 0n], 0x10000000000000000n));
});
test('genuine token captures prove exact storage dependency removal and both CLI verdict directions', () => {
  const evidence = captured('testnet.json');
  assert.doesNotThrow(() => assertSupplyDependency(evidence));
  const forward = analyzeEvidence(evidence), reverse = analyzeEvidence(captured('reversed.json'));
  assert.equal(forward.verdict, 'PASS'); assert.equal(forward.delta?.conflictCount, -4);
  assert.equal(forward.baseline?.hotKeys[0]?.conflictPairs, 7); assert.equal(forward.candidate?.hotKeys[0]?.conflictPairs, 3);
  assert.equal(reverse.verdict, 'BLOCKED'); assert.equal(reverse.delta?.conflictCount, 4);
  const overlap = analyzeEvidence(captured('overlap.json'));
  assert.equal(overlap.baseline?.conflictCount, 1); assert.equal(overlap.candidate?.conflictCount, 1);
  assert.equal(analyzeEvidence(captured('invalid.json')).verdict, 'UNKNOWN');
});
test('a mutated copy reintroducing the candidate supply read fails the case-study invariant', () => {
  const evidence = captured('testnet.json');
  const supply = evidence.samples.find(s => s.side === 'candidate' && s.callId === 'supply')!;
  const supplyData = xdr.SorobanTransactionData.fromXDR((supply.response as { transactionData: string }).transactionData, 'base64');
  const key = supplyData.resources.footprint.readOnly.find(k => k.type === 'contractData' && k.contractData.key.type !== 'scvLedgerKeyContractInstance');
  assert.ok(key);
  const transfer = evidence.samples.find(s => s.side === 'candidate' && s.callId === 'transfer-1-2')!;
  const raw = transfer.response as { transactionData: string };
  const wire = xdr.SorobanTransactionData.fromXDR(raw.transactionData, 'base64').toXdrObject();
  wire.resources.footprint.readOnly.push(key.toXdrObject());
  raw.transactionData = xdr.SorobanTransactionData.fromXdrObject(wire).toXDR('base64');
  assert.throws(() => assertSupplyDependency(evidence), /Unexpected transfer supply read/);
});
test('matching outcomes alone cannot hide non-conserved balances in a mutated state snapshot', () => {
  const state = captured('state-00-initial.json');
  assert.doesNotThrow(() => assertState(state, INITIAL_BALANCES));
  for (const sample of state.samples.filter(s => s.callId === 'balance-1')) {
    (sample.response as { results: { xdr: string }[] }).results[0]!.xdr = xdr.ScVal.scvU64(101n).toXDR('base64');
  }
  assert.throws(() => assertState(state, INITIAL_BALANCES), /do not sum/);
});
test('shared checksum verification rejects modified files, duplicate paths and traversal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'parallelscope-token-checksum-'));
  try {
    const hash = createHash('sha256').update('original').digest('hex');
    await writeFile(`${dir}/sample.json`, 'original');
    await writeFile(`${dir}/SHA256SUMS`, `${hash}  sample.json\n`);
    assert.equal(await verifyChecksums(dir), 1);
    await writeFile(`${dir}/sample.json`, 'changed');
    await assert.rejects(verifyChecksums(dir), /Checksum mismatch/);
    await writeFile(`${dir}/sample.json`, 'original');
    await writeFile(`${dir}/SHA256SUMS`, `${hash}  sample.json\n${hash}  sample.json\n`);
    await assert.rejects(verifyChecksums(dir), /duplicate/);
    await writeFile(`${dir}/SHA256SUMS`, `${hash}  ../sample.json\n`);
    await assert.rejects(verifyChecksums(dir), /Invalid/);
  } finally { await rm(dir, { recursive: true }); }
});
