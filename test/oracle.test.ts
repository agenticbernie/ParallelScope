import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeFootprints, type Footprint, type Pair } from '../src/analyzer.js';

function oracle(calls: { id: string; footprint: Footprint }[]): Pair[] {
  const pairs: Pair[] = [];
  for (let i = 0; i < calls.length; i++) for (let j = i + 1; j < calls.length; j++) {
    const a = calls[i]!, b = calls[j]!;
    const aReads = new Set(a.footprint.readOnly), aWrites = new Set(a.footprint.readWrite);
    const bReads = new Set(b.footprint.readOnly), bWrites = new Set(b.footprint.readWrite);
    const keys = [...new Set([...aReads, ...aWrites])].filter(k => (aWrites.has(k) && (bReads.has(k) || bWrites.has(k))) || (bWrites.has(k) && (aReads.has(k) || aWrites.has(k)))).sort((a, b) => a.localeCompare(b));
    if (keys.length) pairs.push({ calls: [a.id, b.id], keys });
  }
  return pairs;
}
test('writer-indexed analysis matches a naive pairwise oracle over 300 deterministic mixed workloads', () => {
  let seed = 0x5eed1234;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let run = 0; run < 300; run++) {
    const calls = Array.from({ length: 1 + random() % 12 }, (_, i) => {
      const footprint: Footprint = { readOnly: [], readWrite: [] };
      for (let k = 0; k < 10; k++) {
        const mode = random() % 5, key = `key-${k}`;
        if (mode === 1 || mode === 3) footprint.readOnly.push(key, key);
        if (mode === 2 || mode === 3) footprint.readWrite.push(key, key);
      }
      return { id: `call-${i}`, footprint };
    });
    const result = analyzeFootprints(calls), expected = oracle(calls);
    assert.deepEqual(result.pairs, expected, `workload ${run}`);
    assert.equal(result.conflictCount, expected.length);
    for (const hot of result.hotKeys) assert.equal(hot.conflictPairs, expected.filter(p => p.keys.includes(hot.key)).length);
  }
});
test('all-read workloads have no pairs or hot keys, and a mixed RO/RW key counts as a write', () => {
  const reads = Array.from({ length: 1000 }, (_, i) => ({ id: `r${i}`, footprint: { readOnly: ['shared'], readWrite: [] } }));
  const result = analyzeFootprints(reads);
  assert.equal(result.possiblePairs, 499500); assert.deepEqual(result.pairs, []); assert.deepEqual(result.hotKeys, []);
  const mixed = analyzeFootprints([{ id: 'one', footprint: { readOnly: ['k'], readWrite: ['k'] } }, { id: 'two', footprint: { readOnly: ['k'], readWrite: [] } }]);
  assert.equal(mixed.conflictCount, 1); assert.deepEqual(mixed.hotKeys[0]?.writers, ['one']); assert.deepEqual(mixed.hotKeys[0]?.readers, ['two']);
});
