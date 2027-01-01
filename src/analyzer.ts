import { Address, Contract, Transaction, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk';
import { NETWORK, argumentToScVal, assert, integer, record, timestamp, validateManifest, type Evidence } from './model.js';

export type Footprint = { readOnly: string[]; readWrite: string[] };
export type Pair = { calls: [string, string]; keys: string[] };
export type Metrics = {
  callCount: number; possiblePairs: number; conflictCount: number; conflictRatio: number;
  pairs: Pair[];
  hotKeys: { key: string; readers: string[]; writers: string[]; conflictPairs: number; description: string }[];
};
export type ResourceEstimate = { callId: string; instructions: number; diskReadBytes: number; writeBytes: number; minResourceFee: string };
export type SideReport = Metrics & { resources: ResourceEstimate[]; ledgerRange: [number, number] };
export type Report = {
  schemaVersion: 1; verdict: 'PASS' | 'BLOCKED' | 'UNKNOWN'; exitCode: 0 | 1 | 2;
  scope: string; reasons: string[];
  baseline?: SideReport; candidate?: SideReport;
  delta?: { conflictCount: number; conflictRatio: number; instructions: number; diskReadBytes: number; writeBytes: number; minResourceFee: string };
};
const SCOPE = 'Declared contract-footprint contention estimate; not validator scheduling, throughput or measured performance.';

function describeKey(key: string): string {
  try {
    const decoded = xdr.LedgerKey.fromXDR(key, 'base64');
    if (decoded.type === 'contractData') {
      const data = decoded.contractData;
      return `contractData/${data.durability.name}/key:${data.key.toXDR('base64')}`;
    }
    return decoded.type;
  } catch { return 'ledger key'; }
}

export function analyzeFootprints(calls: { id: string; footprint: Footprint }[]): Metrics {
  const accesses = new Map<string, { readers: Set<string>; writers: Set<string> }>();
  const seen = new Set<string>();
  for (const { id, footprint } of calls) {
    assert(!seen.has(id), 'Duplicate call ID'); seen.add(id);
    const writes = new Set(footprint.readWrite);
    for (const key of new Set([...footprint.readOnly, ...writes])) {
      let access = accesses.get(key);
      if (!access) { access = { readers: new Set(), writers: new Set() }; accesses.set(key, access); }
      (writes.has(key) ? access.writers : access.readers).add(id);
    }
  }
  const pairKeys = new Map<string, Pair>();
  const order = new Map(calls.map((c, i) => [c.id, i]));
  const hotKeys: Metrics['hotKeys'] = [];
  for (const [key, { readers, writers }] of [...accesses.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    let conflictPairs = 0;
    const addPair = (a: string, b: string) => {
      const ordered: [string, string] = order.get(a)! < order.get(b)! ? [a, b] : [b, a];
      const pairId = JSON.stringify(ordered);
      let pair = pairKeys.get(pairId);
      if (!pair) { pair = { calls: ordered, keys: [] }; pairKeys.set(pairId, pair); }
      pair.keys.push(key); conflictPairs++;
    };
    const writes = [...writers];
    for (let i = 0; i < writes.length; i++) {
      for (const reader of readers) addPair(writes[i]!, reader);
      for (let j = i + 1; j < writes.length; j++) addPair(writes[i]!, writes[j]!);
    }
    if (conflictPairs) hotKeys.push({ key, readers: [...readers], writers: [...writers], conflictPairs, description: describeKey(key) });
  }
  const pairs = [...pairKeys.values()].sort((a, b) => order.get(a.calls[0])! - order.get(b.calls[0])! || order.get(a.calls[1])! - order.get(b.calls[1])!);
  hotKeys.sort((a, b) => b.conflictPairs - a.conflictPairs || a.key.localeCompare(b.key));
  const possiblePairs = calls.length * (calls.length - 1) / 2;
  return { callCount: calls.length, possiblePairs, conflictCount: pairs.length, conflictRatio: possiblePairs ? pairs.length / possiblePairs : 0, pairs, hotKeys };
}

export function canonicalXdr<T extends { toXDR(format: 'base64'): string }>(value: unknown, parse: (s: string) => T): T {
  assert(typeof value === 'string' && value.length > 0, 'Missing XDR');
  const decoded = parse(value);
  assert(decoded.toXDR('base64') === value, 'Noncanonical or trailing XDR');
  return decoded;
}

export function analyzeEvidence(value: unknown): Report {
  try {
    const e = record(value);
    assert(e.schemaVersion === 1, 'Unsupported evidence schema');
    const completedAt = timestamp(e.capturedAt);
    const manifest = validateManifest(e.manifest);
    const network = record(e.network);
    assert(network.name === 'testnet' && network.rpcUrl === manifest.rpcUrl && network.passphrase === NETWORK, 'Inconsistent network provenance');
    integer(network.protocolVersion, 'protocol version', 1);
    assert(Array.isArray(e.samples) && e.samples.length === manifest.calls.length * 2, 'Missing or excess simulations');
    const evidence = value as Evidence;
    const sampleIds = new Set<string>();
    const sides = {} as Record<'baseline' | 'candidate', SideReport>;
    const returns = new Map<string, string>();
    const allLedgers: number[] = [];
    let sourceSequence: string | undefined;
    for (const side of ['baseline', 'candidate'] as const) {
      const calls: { id: string; footprint: Footprint }[] = [];
      const resources: ResourceEstimate[] = [];
      const ledgers: number[] = [];
      for (const call of manifest.calls) {
        const matches = evidence.samples.filter(s => s?.side === side && s?.callId === call.id);
        assert(matches.length === 1, `Missing or duplicate simulation: ${side}/${call.id}`);
        const sample = matches[0]!; record(sample);
        assert(timestamp(sample.capturedAt) <= completedAt, 'Sample captured after evidence completion');
        const id = `${side}/${call.id}`; assert(!sampleIds.has(id), `Duplicate simulation ${id}`); sampleIds.add(id);
        assert(!('transportError' in sample), `RPC failure: ${id}`);
        assert(sample.contractId === manifest[side], `Contract provenance mismatch: ${id}`);
        const tx = canonicalXdr(sample.requestXdr, s => TransactionBuilder.fromXDR(s, NETWORK));
        assert(tx instanceof Transaction, `Fee bump requests not supported: ${id}`);
        assert(tx.source === manifest.source && tx.operations.length === 1 && tx.signatures.length === 0, `Unexpected transaction source, signatures or operation count: ${id}`);
        sourceSequence ??= tx.sequence;
        assert(tx.sequence === sourceSequence, 'Simulations must use the same source sequence and snapshot workflow');
        const op = tx.operations[0]!;
        assert(op.type === 'invokeHostFunction' && !op.source && op.func.type === 'hostFunctionTypeInvokeContract', `Not a direct contract invocation: ${id}`);
        const invoke = op.func.invokeContract;
        const expected = argumentToInvocation(manifest[side], call.method, call.args.map(argumentToScVal));
        assert(invoke.toXDR('base64') === expected.toXDR('base64'), `Invocation/arguments mismatch: ${id}`);
        assert(!op.auth || op.auth.length === 0, `Unexpected invocation authorization: ${id}`);
        const raw = record(sample.response);
        assert(!('error' in raw) && !('restorePreamble' in raw), `Failed simulation or required restoration: ${id}`);
        assert(!('_parsed' in raw), `Expected raw RPC simulation response: ${id}`);
        rpc.parseRawSimulation(raw as unknown as rpc.Api.RawSimulateTransactionResponse);
        const ledger = integer(raw.latestLedger, 'simulation ledger', 1); ledgers.push(ledger); allLedgers.push(ledger);
        assert(Array.isArray(raw.results) && raw.results.length === 1, `Missing invocation result: ${id}`);
        const result = record(raw.results[0]);
        const retval = canonicalXdr(result.xdr, s => xdr.ScVal.fromXDR(s, 'base64')).toXDR('base64');
        if (side === 'baseline') returns.set(call.id, retval);
        else assert(returns.get(call.id) === retval, `Non-equivalent simulation return value: ${call.id}`);
        const data = canonicalXdr(raw.transactionData, s => xdr.SorobanTransactionData.fromXDR(s, 'base64'));
        const r = data.resources, fp = r.footprint;
        const readOnly = fp.readOnly.map(k => k.toXDR('base64'));
        const readWrite = fp.readWrite.map(k => k.toXDR('base64'));
        assert(readOnly.length + readWrite.length > 0, `Empty invocation footprint: ${id}`);
        const instanceKey = new Contract(manifest[side]).getFootprint().toXDR('base64');
        assert(readOnly.includes(instanceKey) || readWrite.includes(instanceKey), `Footprint missing invoked contract instance: ${id}`);
        assert(typeof raw.minResourceFee === 'string' && /^(0|[1-9][0-9]*)$/.test(raw.minResourceFee), `Missing or invalid minimum resource fee: ${id}`);
        assert(data.resourceFee.toString() === raw.minResourceFee, `Resource fee disagrees with transaction-data XDR: ${id}`);
        resources.push({ callId: call.id, instructions: r.instructions, diskReadBytes: r.diskReadBytes, writeBytes: r.writeBytes, minResourceFee: raw.minResourceFee });
        calls.push({ id: call.id, footprint: { readOnly, readWrite } });
      }
      sides[side] = { ...analyzeFootprints(calls), resources, ledgerRange: [Math.min(...ledgers), Math.max(...ledgers)] };
    }
    assert(Math.max(...allLedgers) - Math.min(...allLedgers) <= manifest.maxLedgerDrift, 'Simulation ledger drift exceeds manifest bound');
    const { baseline, candidate } = sides;
    const sum = (s: SideReport, key: 'instructions' | 'diskReadBytes' | 'writeBytes') => s.resources.reduce((n, r) => n + r[key], 0);
    const fees = (s: SideReport) => s.resources.reduce((n, r) => n + BigInt(r.minResourceFee), 0n);
    const delta = {
      conflictCount: candidate.conflictCount - baseline.conflictCount,
      conflictRatio: (candidate.conflictCount - baseline.conflictCount) / baseline.possiblePairs,
      instructions: sum(candidate, 'instructions') - sum(baseline, 'instructions'),
      diskReadBytes: sum(candidate, 'diskReadBytes') - sum(baseline, 'diskReadBytes'),
      writeBytes: sum(candidate, 'writeBytes') - sum(baseline, 'writeBytes'),
      minResourceFee: (fees(candidate) - fees(baseline)).toString(),
    };
    const reasons: string[] = [];
    if (delta.conflictCount > manifest.thresholds.maxConflictPairIncrease) reasons.push('Conflict pair increase exceeds threshold');
    if (delta.conflictRatio > manifest.thresholds.maxConflictRatioIncrease) reasons.push('Conflict ratio increase exceeds threshold');
    return { schemaVersion: 1, verdict: reasons.length ? 'BLOCKED' : 'PASS', exitCode: reasons.length ? 1 : 0, scope: SCOPE, reasons, baseline, candidate, delta };
  } catch (error) {
    return unknownReport(error);
  }
}

function argumentToInvocation(contractId: string, method: string, args: xdr.ScVal[]): xdr.InvokeContractArgs {
  return new xdr.InvokeContractArgs({ contractAddress: new Address(contractId).toScAddress(), functionName: method, args });
}

export function unknownReport(error: unknown): Report {
  return { schemaVersion: 1, verdict: 'UNKNOWN', exitCode: 2, scope: SCOPE, reasons: [error instanceof Error ? error.message : 'Invalid evidence or RPC failure'] };
}

export function renderReport(report: Report): string {
  const lines = [`ParallelScope ${report.verdict}`, report.scope];
  for (const side of ['baseline', 'candidate'] as const) {
    const result = report[side]; if (!result) continue;
    lines.push(`\n${side}: ${result.conflictCount}/${result.possiblePairs} pairs (${(100 * result.conflictRatio).toFixed(2)}%); ledgers ${result.ledgerRange.join('–')}`);
    const ids = result.resources.map(r => r.callId);
    if (ids.length <= 30) {
      const pairs = new Set(result.pairs.map(p => JSON.stringify(p.calls)));
      lines.push('    ' + ids.map((_, i) => String(i + 1).padStart(2)).join(' '));
      for (let i = 0; i < ids.length; i++) {
        const cells = ids.map((_, j) => i === j ? ' -' : pairs.has(JSON.stringify([ids[Math.min(i, j)], ids[Math.max(i, j)]])) ? ' X' : ' .');
        lines.push(`${String(i + 1).padStart(3)} ${cells.join(' ')}  ${ids[i]}`);
      }
      lines.push('X = shared key with a writer; . = no conflict; - = same call');
    } else lines.push('Matrix omitted above 30 calls; exact pairs remain in JSON.');
    for (const pair of result.pairs.slice(0, 30)) lines.push(`  ${pair.calls.join(' × ')}: ${pair.keys.length} shared conflicting key(s)`);
    if (result.pairs.length > 30) lines.push('  Remaining pairs are in JSON.');
    for (const key of result.hotKeys.slice(0, 10)) lines.push(`  Hot key (${key.conflictPairs} pairs) ${key.description}\n    ${key.key}`);
    for (const r of result.resources.slice(0, 30)) lines.push(`  ${r.callId}: instructions=${r.instructions} diskReadBytes=${r.diskReadBytes} writeBytes=${r.writeBytes} minResourceFee=${r.minResourceFee} stroops`);
  }
  if (report.delta) lines.push(`\nCandidate − baseline: pairs=${report.delta.conflictCount}, ratio=${report.delta.conflictRatio.toFixed(6)}, instructions=${report.delta.instructions}, diskReadBytes=${report.delta.diskReadBytes}, writeBytes=${report.delta.writeBytes}, minResourceFee=${report.delta.minResourceFee} stroops (sums of independent simulation estimates)`);
  lines.push(...report.reasons.map(r => `Reason: ${r.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')}`));
  return lines.join('\n');
}
