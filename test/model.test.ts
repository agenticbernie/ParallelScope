import test from 'node:test';
import assert from 'node:assert/strict';
import { Address, Keypair, scValToNative } from '@stellar/stellar-sdk';
import { argumentToScVal, timestamp, validateManifest, type Argument, type Manifest } from '../src/model.js';

function valid(): Manifest {
  return { schemaVersion: 1, network: 'testnet', rpcUrl: 'https://rpc.example.test', source: Keypair.random().publicKey(), baseline: Address.contract(Buffer.alloc(32, 1)).toString(), candidate: Address.contract(Buffer.alloc(32, 2)).toString(), calls: [{ id: 'a', method: 'get', args: [{ type: 'u32', value: 1 }] }, { id: 'b', method: 'get', args: [{ type: 'u32', value: 2 }] }], thresholds: { maxConflictPairIncrease: 0, maxConflictRatioIncrease: 0 }, maxLedgerDrift: 0 };
}
test('capture timestamps must be unambiguous canonical UTC instants', () => {
  assert.equal(timestamp('2027-01-01T00:00:00.000Z'), Date.UTC(2027, 0, 1));
  for (const value of ['2027-02-30T00:00:00.000Z', '2027-01-01T00:00:00', '2027-01-01', 'not-a-date']) assert.throws(() => timestamp(value));
});

test('typed arguments round-trip without integer precision loss at supported boundaries', () => {
  for (const [argument, expected] of [
    [{ type: 'u32', value: 0 }, 0], [{ type: 'u32', value: 4294967295 }, 4294967295],
    [{ type: 'u64', value: '18446744073709551615' }, 18446744073709551615n],
    [{ type: 'bool', value: false }, false], [{ type: 'symbol', value: 'hello_1' }, 'hello_1'],
    [{ type: 'string', value: 'text' }, 'text'],
  ] as [Argument, unknown][]) assert.equal(scValToNative(argumentToScVal(argument)), expected);
  const publicKey = Keypair.random().publicKey();
  assert.equal(scValToNative(argumentToScVal({ type: 'address', value: publicKey })), publicKey);
});
test('invalid argument types, bounds and lossy u64 numbers are rejected', () => {
  for (const value of [
    { type: 'u32', value: -1 }, { type: 'u32', value: 4294967296 }, { type: 'u32', value: 0.5 },
    { type: 'u64', value: 9007199254740992 }, { type: 'u64', value: '18446744073709551616' }, { type: 'u64', value: '-1' },
    { type: 'u64', value: '01' }, { type: 'symbol', value: 'invalid symbol' }, { type: 'bool', value: 'false' },
    { type: 'address', value: 'invalid' }, { type: 'not-supported', value: 1 }, null,
  ]) assert.throws(() => argumentToScVal(value as Argument));
});
test('manifest requires explicit bounded policy, unique calls and testnet-only provenance', () => {
  assert.doesNotThrow(() => validateManifest(valid()));
  const mutations: ((m: Manifest) => void)[] = [
    m => { m.thresholds.maxConflictPairIncrease = -1; }, m => { m.thresholds.maxConflictPairIncrease = 0.5; },
    m => { m.thresholds.maxConflictRatioIncrease = NaN; }, m => { m.thresholds.maxConflictRatioIncrease = 1.1; },
    m => { m.maxLedgerDrift = -1; }, m => { m.candidate = m.baseline; },
    m => { m.calls[1]!.id = m.calls[0]!.id; }, m => { m.calls = [m.calls[0]!]; },
    m => { m.rpcUrl = 'http://rpc.example.test'; }, m => { m.rpcUrl = 'https://user:password@rpc.example.test'; },
    m => { m.rpcUrl = 'https://rpc.example.test/?token=secret'; }, m => { m.source = 'not-a-public-key'; },
    m => { m.calls[0]!.id = '\u001b[2J'; }, m => { m.calls[0]!.method = 'not a method'; },
  ];
  for (const mutate of mutations) { const m = valid(); mutate(m); assert.throws(() => validateManifest(m)); }
  assert.throws(() => validateManifest({ ...valid(), network: 'mainnet' }));
  assert.throws(() => validateManifest({ ...valid(), thresholds: undefined }));
  assert.throws(() => validateManifest(null));
});
