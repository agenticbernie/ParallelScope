import { Address, xdr, scValToNative } from '@stellar/stellar-sdk';
import { analyzeEvidence } from '../src/analyzer.js';
import { assert, type Call, type Evidence, type Manifest } from '../src/model.js';

export const INITIAL_BALANCES = [100n, 50n, 80n, 40n, 10n, 20n];
const user = (value: number) => ({ type: 'u32' as const, value });
const amount = (value: string) => ({ type: 'u64' as const, value });
export const SEED_CALLS: Call[] = INITIAL_BALANCES.map((balance, i) => ({ id: `seed-user-${i + 1}`, method: 'mint', args: [user(i + 1), amount(String(balance))] }));
export const EDGE_CALLS: Call[] = [
  { id: 'self-transfer', method: 'transfer', args: [user(1), user(1), amount('5')] },
  { id: 'zero-transfer', method: 'transfer', args: [user(1), user(2), amount('0')] },
];
export const TOKEN_CALLS: Call[] = [
  { id: 'transfer-1-2', method: 'transfer', args: [user(1), user(2), amount('5')] },
  { id: 'transfer-3-4', method: 'transfer', args: [user(3), user(4), amount('7')] },
  { id: 'mint-5', method: 'mint', args: [user(5), amount('11')] },
  { id: 'burn-6', method: 'burn', args: [user(6), amount('3')] },
  { id: 'supply', method: 'total_supply', args: [] },
];
export const STATE_CALLS: Call[] = [
  ...INITIAL_BALANCES.map((_, i) => ({ id: `balance-${i + 1}`, method: 'balance', args: [user(i + 1)] })),
  { id: 'supply', method: 'total_supply', args: [] },
];
export function assertConservation(balances: bigint[], supply: bigint): void {
  const max = 0xffffffffffffffffn;
  assert(balances.length === 6 && balances.every(n => n >= 0n && n <= max) && supply >= 0n && supply <= max, 'Invalid modeled balances/supply');
  assert(balances.reduce((a, b) => a + b, 0n) === supply, 'Modeled balances do not sum to total supply');
}
export function assertState(evidence: Evidence, expected: bigint[]) {
  assert(JSON.stringify(evidence.manifest.calls) === JSON.stringify(STATE_CALLS), 'Unexpected state getter workload');
  const report = analyzeEvidence(evidence);
  assert(report.verdict === 'PASS' && report.baseline?.conflictCount === 0 && report.candidate?.conflictCount === 0, `Invalid read-only state snapshot: ${report.reasons.join('; ')}`);
  const results = {} as Record<'baseline' | 'candidate', { balances: string[]; supply: string }>;
  for (const side of ['baseline', 'candidate'] as const) {
    const read = (id: string) => {
      const sample = evidence.samples.find(s => s.side === side && s.callId === id)!;
      assert(sample, `Missing ${side}/${id}`);
      const raw = sample.response as { transactionData: string; results: { xdr: string }[] };
      assert(xdr.SorobanTransactionData.fromXDR(raw.transactionData, 'base64').resources.footprint.readWrite.length === 0, 'State getter unexpectedly writes');
      const result = xdr.ScVal.fromXDR(raw.results[0]!.xdr, 'base64');
      assert(result.type === 'scvU64', 'State getter must return u64');
      const value = scValToNative(result);
      assert(typeof value === 'bigint', 'State getter must decode as bigint');
      return value;
    };
    const balances = INITIAL_BALANCES.map((_, i) => read(`balance-${i + 1}`));
    const supply = read('supply');
    assertConservation(balances, supply);
    assert(balances.every((balance, i) => balance === expected[i]), `Unexpected ${side} balances`);
    results[side] = { balances: balances.map(String), supply: String(supply) };
  }
  return results;
}
function localFootprint(evidence: Evidence, side: 'baseline' | 'candidate', id: string) {
  const sample = evidence.samples.find(s => s.side === side && s.callId === id)!;
  assert(sample, `Missing footprint ${side}/${id}`);
  const fp = xdr.SorobanTransactionData.fromXDR((sample.response as { transactionData: string }).transactionData, 'base64').resources.footprint;
  const contract = new Address(evidence.manifest[side]).toScAddress().toXDR('base64');
  const keys = (list: xdr.LedgerKey[]) => list.flatMap(key => key.type === 'contractData' && key.contractData.contract.toXDR('base64') === contract && key.contractData.key.type !== 'scvLedgerKeyContractInstance' ? [`${key.contractData.durability.name}/${key.contractData.key.toXDR('base64')}`] : []).sort();
  return { readOnly: keys(fp.readOnly), readWrite: keys(fp.readWrite) };
}
export function assertSupplyDependency(evidence: Evidence): void {
  assert(JSON.stringify(evidence.manifest.calls) === JSON.stringify(TOKEN_CALLS), 'Unexpected token comparison workload');
  for (const side of ['baseline', 'candidate'] as const) {
    const supply = localFootprint(evidence, side, 'supply').readOnly;
    assert(supply.length === 1 && supply[0]!.startsWith('persistent/'), 'Expected one separate persistent supply storage key');
    for (const id of ['mint-5', 'burn-6']) assert(localFootprint(evidence, side, id).readWrite.includes(supply[0]!), `${side}/${id} must write supply`);
    for (const id of ['transfer-1-2', 'transfer-3-4']) {
      const fp = localFootprint(evidence, side, id);
      assert(!fp.readWrite.includes(supply[0]!), 'Transfer must not write supply');
      assert(fp.readOnly.includes(supply[0]!) === (side === 'baseline'), `Unexpected transfer supply read: ${side}`);
    }
  }
  const supply = localFootprint(evidence, 'baseline', 'supply').readOnly[0]!;
  for (const id of ['transfer-1-2', 'transfer-3-4']) {
    const baseline = localFootprint(evidence, 'baseline', id), candidate = localFootprint(evidence, 'candidate', id);
    assert(JSON.stringify(baseline.readWrite) === JSON.stringify(candidate.readWrite), 'Transfer local write sets changed');
    assert(JSON.stringify(baseline.readOnly.filter(k => k !== supply)) === JSON.stringify(candidate.readOnly), 'Transfer changed more than the extra supply read');
  }
}
export function caseManifest(base: Manifest, calls: Call[]): Manifest {
  return { ...base, calls, thresholds: { maxConflictPairIncrease: 0, maxConflictRatioIncrease: 0 } };
}
