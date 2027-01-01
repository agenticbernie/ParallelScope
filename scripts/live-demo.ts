import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Contract, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { analyzeEvidence, renderReport } from '../src/analyzer.js';
import { capture } from '../src/capture.js';
import { RPC_URL, assert, type Manifest } from '../src/model.js';
import { TestnetSession } from './testnet.js';

const root = resolve(import.meta.dirname, '..');
process.chdir(root);
const directory = resolve(process.argv[2] ?? `evidence/live-${new Date().toISOString().replace(/[:.]/g, '-')}`);
execFileSync('cargo', ['build', '--locked', '--manifest-path', 'contracts/Cargo.toml', '--target', 'wasm32v1-none', '--release'], { stdio: 'inherit' });
const session = new TestnetSession(directory);
await session.initialize();
const deployments = {
  baseline: await session.deploy('baseline', await readFile('contracts/target/wasm32v1-none/release/counter_baseline.wasm')),
  candidate: await session.deploy('candidate', await readFile('contracts/target/wasm32v1-none/release/counter_candidate.wasm')),
};
await writeFile(`${directory}/deployments.json`, JSON.stringify({ capturedAt: new Date().toISOString(), rpcUrl: RPC_URL, source: session.key.publicKey(), ...deployments }, null, 2) + '\n', { flag: 'wx' });

const parity: { method: string; user: number; expected: string; baseline: string; candidate: string; hashes: string[] }[] = [];
for (const [method, user, expected] of [
  ['get', 1, '0'], ['get', 2, '0'], ['increment', 1, '1'], ['increment', 2, '1'],
  ['increment', 1, '2'], ['get', 1, '2'], ['get', 2, '1'], ['get', 3, '0'],
] as const) {
  const values: string[] = [], hashes: string[] = [];
  for (const side of ['baseline', 'candidate'] as const) {
    const receipt = await session.submit(`parity-${side}-${method}-${user}-${parity.length}`, new Contract(deployments[side].contractId).call(method, nativeToScVal(user, { type: 'u32' })));
    assert(receipt.returnValueXdr, 'Parity call has no return value');
    const value = String(scValToNative(xdr.ScVal.fromXDR(receipt.returnValueXdr, 'base64')));
    assert(value === expected, `Parity failed: ${side} ${method}(${user}) expected ${expected}, got ${value}`);
    values.push(value); hashes.push(receipt.hash);
  }
  parity.push({ method, user, expected, baseline: values[0]!, candidate: values[1]!, hashes });
  await writeFile(`${directory}/parity.json`, JSON.stringify(parity, null, 2) + '\n');
}
const manifest: Manifest = {
  schemaVersion: 1, network: 'testnet', rpcUrl: RPC_URL, source: session.key.publicKey(),
  baseline: deployments.baseline.contractId, candidate: deployments.candidate.contractId,
  calls: [
    { id: 'alice-write-1', method: 'increment', args: [{ type: 'u32', value: 1 }] },
    { id: 'bob-write', method: 'increment', args: [{ type: 'u32', value: 2 }] },
    { id: 'alice-write-2', method: 'increment', args: [{ type: 'u32', value: 1 }] },
    { id: 'alice-read', method: 'get', args: [{ type: 'u32', value: 1 }] },
    { id: 'bob-read', method: 'get', args: [{ type: 'u32', value: 2 }] },
  ],
  thresholds: { maxConflictPairIncrease: 0, maxConflictRatioIncrease: 0 }, maxLedgerDrift: 10,
};
await writeFile(`${directory}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
const evidence = await capture(manifest);
await writeFile(`${directory}/testnet.json`, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
const report = analyzeEvidence(evidence);
await writeFile(`${directory}/report.json`, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(renderReport(report));
assert(report.verdict === 'PASS', `Live demo was ${report.verdict}: ${report.reasons.join('; ')}`);
assert(report.baseline?.conflictCount === 9 && report.candidate?.conflictCount === 4, 'Unexpected counter contention result');
assert(report.candidate.pairs.some(p => p.calls.includes('alice-write-1') && p.calls.includes('alice-write-2')), 'Same-user conflict missing');
assert(!report.candidate.pairs.some(p => p.calls.includes('alice-write-1') && p.calls.includes('bob-write')), 'Distinct-user writes unexpectedly conflict');

// Reverse the real captures, without altering RPC responses, to prove regression blocking.
const reversed = structuredClone(evidence);
[reversed.manifest.baseline, reversed.manifest.candidate] = [reversed.manifest.candidate, reversed.manifest.baseline];
for (const sample of reversed.samples) sample.side = sample.side === 'baseline' ? 'candidate' : 'baseline';
const blocked = analyzeEvidence(reversed);
assert(blocked.verdict === 'BLOCKED' && blocked.delta?.conflictCount === 5, 'Reverse comparison must block');
await writeFile(`${directory}/reversed.json`, JSON.stringify(reversed, null, 2) + '\n', { flag: 'wx' });
await writeFile(`${directory}/reversed-report.json`, JSON.stringify(blocked, null, 2) + '\n', { flag: 'wx' });
const { readdir } = await import('node:fs/promises');
const files = (await readdir(directory)).sort();
const checksums = await Promise.all(files.map(async file => `${createHash('sha256').update(await readFile(`${directory}/${file}`)).digest('hex')}  ${file}`));
await writeFile(`${directory}/SHA256SUMS`, checksums.join('\n') + '\n', { flag: 'wx' });
console.log(`Live evidence saved to ${directory}; forward PASS, reversed BLOCKED, 8 parity checks passed.`);
