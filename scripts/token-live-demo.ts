import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Contract, scValToNative, xdr } from '@stellar/stellar-sdk';
import { analyzeEvidence } from '../src/analyzer.js';
import { capture } from '../src/capture.js';
import { RPC_URL, argumentToScVal, assert, type Call, type Evidence, type Manifest } from '../src/model.js';
import { TestnetSession } from './testnet.js';
import { EDGE_CALLS, INITIAL_BALANCES, SEED_CALLS, STATE_CALLS, TOKEN_CALLS, assertState, assertSupplyDependency, caseManifest } from './token-case.js';

process.chdir(resolve(import.meta.dirname, '..'));
const directory = resolve(process.argv[2] ?? `evidence/token-supply-${new Date().toISOString().replace(/[:.]/g, '-')}`);
execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
execFileSync('cargo', ['build', '--locked', '--manifest-path', 'contracts/Cargo.toml', '--target', 'wasm32v1-none', '--release', '-p', 'token-baseline', '-p', 'token-candidate'], { stdio: 'inherit' });
const session = new TestnetSession(directory);
await session.initialize();
const save = async (file: string, value: unknown) => writeFile(`${directory}/${file}`, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const deployments = {
  baseline: await session.deploy('token-baseline', await readFile('contracts/target/wasm32v1-none/release/token_baseline.wasm')),
  candidate: await session.deploy('token-candidate', await readFile('contracts/target/wasm32v1-none/release/token_candidate.wasm')),
};
await save('deployments.json', { capturedAt: new Date().toISOString(), rpcUrl: RPC_URL, source: session.key.publicKey(), ...deployments });
const base: Manifest = { schemaVersion: 1, network: 'testnet', rpcUrl: RPC_URL, source: session.key.publicKey(), baseline: deployments.baseline.contractId, candidate: deployments.candidate.contractId, calls: TOKEN_CALLS, thresholds: { maxConflictPairIncrease: 0, maxConflictRatioIncrease: 0 }, maxLedgerDrift: 10 };
const u32 = (value: number) => ({ type: 'u32' as const, value });
const u64 = (value: bigint) => ({ type: 'u64' as const, value: String(value) });
const parity: { id: string; method: string; expectedReturn: string; hashes: string[]; snapshot?: string }[] = [];
async function submitPair(call: Call, expected: bigint) {
  const hashes = [];
  for (const side of ['baseline', 'candidate'] as const) {
    const receipt = await session.submit(`${side}-${call.id}`, new Contract(deployments[side].contractId).call(call.method, ...call.args.map(argumentToScVal)));
    assert(receipt.returnValueXdr, 'Missing token return value');
    const value = scValToNative(xdr.ScVal.fromXDR(receipt.returnValueXdr, 'base64'));
    assert(value === expected, `${side}/${call.id}: expected ${expected}, got ${String(value)}`);
    hashes.push(receipt.hash);
  }
  parity.push({ id: call.id, method: call.method, expectedReturn: String(expected), hashes });
  await writeFile(`${directory}/parity.json`, JSON.stringify(parity, null, 2) + '\n');
}
for (const [i, call] of SEED_CALLS.entries()) await submitPair(call, INITIAL_BALANCES[i]!);

function cliCapture(name: string, manifestName: string, expectedExit: number): number {
  const start = performance.now();
  const run = spawnSync(process.execPath, ['dist/cli.js', 'capture', `${directory}/${manifestName}.json`, '--out', `${directory}/${name}.json`, '--json', `${directory}/${name}-report.json`], { encoding: 'utf8', timeout: 180_000, maxBuffer: 4 * 1024 * 1024 });
  const elapsed = performance.now() - start;
  console.log(run.stdout);
  assert(!run.error && run.status === expectedExit, `CLI ${name}: expected exit ${expectedExit}, got ${run.status}; ${run.error?.message ?? run.stderr}`);
  return elapsed;
}
await save('manifest.json', base);
const forwardMs = cliCapture('testnet', 'manifest', 0);
const forward: Evidence = JSON.parse(await readFile(`${directory}/testnet.json`, 'utf8'));
assertSupplyDependency(forward);
const report = analyzeEvidence(forward);
assert(report.baseline?.conflictCount === 7 && report.candidate?.conflictCount === 3 && report.delta?.conflictCount === -4, 'Unexpected token footprint result');
const reversed = { ...base, baseline: base.candidate, candidate: base.baseline };
await save('reversed-manifest.json', reversed);
const reverseMs = cliCapture('reversed', 'reversed-manifest', 1);
const reversedEvidence = JSON.parse(await readFile(`${directory}/reversed.json`, 'utf8'));
assert(analyzeEvidence(reversedEvidence).delta?.conflictCount === 4, 'Expected four-pair regression');

const overlap = caseManifest(base, [TOKEN_CALLS[0]!, { id: 'mint-1-overlap', method: 'mint', args: [u32(1), u64(11n)] }]);
await save('overlap-manifest.json', overlap);
cliCapture('overlap', 'overlap-manifest', 0);
const overlapReport = analyzeEvidence(JSON.parse(await readFile(`${directory}/overlap.json`, 'utf8')));
assert(overlapReport.baseline?.conflictCount === 1 && overlapReport.candidate?.conflictCount === 1, 'Shared-balance conflicts must remain');
const invalid = caseManifest(base, [
  { id: 'insufficient-transfer', method: 'transfer', args: [u32(1), u32(2), u64(1000n)] },
  { id: 'insufficient-burn', method: 'burn', args: [u32(6), u64(1000n)] },
]);
await save('invalid-manifest.json', invalid);
cliCapture('invalid', 'invalid-manifest', 2);
const invalidEvidence: Evidence = JSON.parse(await readFile(`${directory}/invalid.json`, 'utf8'));
assert(invalidEvidence.samples.every(s => typeof (s.response as { error?: unknown })?.error === 'string'), 'Expected actual RPC host failures for every invalid call');

const balances = [...INITIAL_BALANCES];
const snapshots: { file: string; state: ReturnType<typeof assertState> }[] = [];
async function snapshot(label: string) {
  const file = `state-${String(snapshots.length).padStart(2, '0')}-${label}.json`;
  const evidence = await capture(caseManifest(base, STATE_CALLS));
  await save(file, evidence);
  snapshots.push({ file, state: assertState(evidence, balances) });
  await writeFile(`${directory}/invariants.json`, JSON.stringify(snapshots, null, 2) + '\n');
  return file;
}
await snapshot('initial');
for (const [index, call] of TOKEN_CALLS.entries()) {
  if (index === 0) { balances[0] = balances[0]! - 5n; balances[1] = balances[1]! + 5n; }
  if (index === 1) { balances[2] = balances[2]! - 7n; balances[3] = balances[3]! + 7n; }
  if (index === 2) balances[4] = balances[4]! + 11n;
  if (index === 3) balances[5] = balances[5]! - 3n;
  await submitPair(call, [55n, 47n, 21n, 17n, 308n][index]!);
  parity.at(-1)!.snapshot = await snapshot(call.id);
}
for (const call of EDGE_CALLS) {
  await submitPair(call, call.id === 'self-transfer' ? balances[0]! : balances[1]!);
  parity.at(-1)!.snapshot = await snapshot(call.id);
}
await writeFile(`${directory}/parity.json`, JSON.stringify(parity, null, 2) + '\n');
const times = [];
for (let i = 0; i < 23; i++) {
  const start = performance.now();
  assert(analyzeEvidence(forward).verdict === 'PASS', 'Replay changed during timing experiment');
  if (i >= 3) times.push(performance.now() - start);
}
await save('timings.json', { forwardCaptureCommandMs: forwardMs, reverseCaptureCommandMs: reverseMs, replaySamples: times.length, replayMedianMs: [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)], note: 'Local command wall time and offline replay CPU timing, not transaction execution latency, validator throughput or an optimization speedup claim.' });
await save('summary.json', { schemaVersion: 1, completedAt: new Date().toISOString(), baselineConflicts: 7, candidateConflicts: 3, possiblePairs: 10, forwardVerdict: report.verdict, reverseVerdict: 'BLOCKED', overlapConflictsBoth: 1, invalidVerdict: 'UNKNOWN', committedEquivalentCalls: parity.length, transactionCount: session.receipts.length, snapshots: snapshots.length, initialSupply: '300', finalSupply: '308', finalBalances: balances.map(String) });
const files = (await readdir(directory)).sort();
await writeFile(`${directory}/SHA256SUMS`, (await Promise.all(files.map(async file => `${createHash('sha256').update(await readFile(`${directory}/${file}`)).digest('hex')}  ${file}`))).join('\n') + '\n', { flag: 'wx' });
console.log(`PASS token case study: 7/10 → 3/10; reverse BLOCKED; overlap preserved; invalid calls UNKNOWN; ${parity.length} equivalent committed calls, ${snapshots.length} conserved state snapshots. Evidence: ${directory}`);
