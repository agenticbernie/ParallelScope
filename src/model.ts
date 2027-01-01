import { Address, Contract, Networks, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';

export const NETWORK = Networks.TESTNET;
export const RPC_URL = 'https://soroban-testnet.stellar.org';
export type Argument = { type: 'u32' | 'u64' | 'address' | 'symbol' | 'string' | 'bool'; value: string | number | boolean };
export type Call = { id: string; method: string; args: Argument[] };
export type Manifest = {
  schemaVersion: 1;
  network: 'testnet';
  rpcUrl: string;
  source: string;
  baseline: string;
  candidate: string;
  calls: Call[];
  thresholds: { maxConflictPairIncrease: number; maxConflictRatioIncrease: number };
  maxLedgerDrift: number;
};
export type Sample = {
  side: 'baseline' | 'candidate';
  callId: string;
  contractId: string;
  capturedAt: string;
  requestXdr: string;
  response?: unknown;
  transportError?: string;
};
export type Evidence = {
  schemaVersion: 1;
  capturedAt: string;
  network: { name: 'testnet'; rpcUrl: string; passphrase: string; protocolVersion: number };
  manifest: Manifest;
  samples: Sample[];
};

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export function record(value: unknown): Record<string, unknown> {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value), 'Expected an object');
  return value as Record<string, unknown>;
}
export function integer(value: unknown, name: string, min = 0): number {
  assert(typeof value === 'number' && Number.isSafeInteger(value) && value >= min, `Invalid ${name}`);
  return value;
}
export function timestamp(value: unknown): number {
  assert(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)), 'Invalid capture timestamp');
  assert(new Date(value).toISOString() === value, 'Noncanonical capture timestamp');
  return Date.parse(value);
}
export function argumentToScVal(argument: Argument): xdr.ScVal {
  const a = record(argument);
  const value = a.value;
  switch (a.type) {
    case 'u32':
      assert(typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff, 'Invalid u32 argument');
      return nativeToScVal(value, { type: 'u32' });
    case 'u64':
      assert(typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) <= 0xffffffffffffffffn, 'u64 arguments require an unsigned decimal string');
      return nativeToScVal(BigInt(value), { type: 'u64' });
    case 'address':
      assert(typeof value === 'string', 'Invalid address argument');
      return new Address(value).toScVal();
    case 'symbol':
      assert(typeof value === 'string' && /^[a-zA-Z0-9_]{1,32}$/.test(value), 'Invalid symbol argument');
      return nativeToScVal(value, { type: 'symbol' });
    case 'string':
      assert(typeof value === 'string', 'Invalid string argument');
      return nativeToScVal(value, { type: 'string' });
    case 'bool':
      assert(typeof value === 'boolean', 'Invalid bool argument');
      return nativeToScVal(value);
    default: throw new Error('Unsupported argument type');
  }
}
export function validateManifest(value: unknown): Manifest {
  const m = record(value);
  assert(m.schemaVersion === 1 && m.network === 'testnet', 'Only manifest schema 1 and testnet are supported');
  assert(typeof m.rpcUrl === 'string', 'Missing RPC URL');
  const url = new URL(m.rpcUrl);
  assert(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash, 'RPC URL must be HTTPS without credentials, query or fragment');
  assert(typeof m.source === 'string' && StrKey.isValidEd25519PublicKey(m.source), 'Invalid source public key');
  for (const side of ['baseline', 'candidate'] as const) {
    assert(typeof m[side] === 'string' && StrKey.isValidContract(m[side]), `Invalid ${side} contract ID`);
    new Contract(m[side]);
  }
  assert(m.baseline !== m.candidate, 'Baseline and candidate must be different deployments');
  assert(Array.isArray(m.calls) && m.calls.length >= 2 && m.calls.length <= 1000, 'Workload must have 2–1000 calls');
  const ids = new Set<string>();
  for (const value of m.calls) {
    const call = record(value);
    assert(typeof call.id === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(call.id) && !ids.has(call.id), 'Call IDs must be unique, printable identifiers');
    ids.add(call.id);
    assert(typeof call.method === 'string' && /^[a-zA-Z0-9_]{1,32}$/.test(call.method), 'Invalid method');
    assert(Array.isArray(call.args), 'Call args must be an array');
    call.args.forEach(a => argumentToScVal(a as Argument));
  }
  const t = record(m.thresholds);
  integer(t.maxConflictPairIncrease, 'maxConflictPairIncrease');
  assert(typeof t.maxConflictRatioIncrease === 'number' && Number.isFinite(t.maxConflictRatioIncrease) && t.maxConflictRatioIncrease >= 0 && t.maxConflictRatioIncrease <= 1, 'Invalid maxConflictRatioIncrease');
  integer(m.maxLedgerDrift, 'maxLedgerDrift');
  return value as Manifest;
}
