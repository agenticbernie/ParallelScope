import { mkdtempSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const source = resolve(import.meta.dirname, '..');
const directory = mkdtempSync(join(tmpdir(), 'parallelscope-fresh-'));
const destination = join(directory, 'source');
const excluded = new Set(['node_modules', 'target', 'dist', '.git', '.claude', 'test_snapshots']);
cpSync(source, destination, { recursive: true, filter: path => !excluded.has(basename(path)) });
const logs = [`Fresh isolated source copy verification: ${new Date().toISOString()}`, `Directory: ${destination}`, 'Excluded: node_modules, target, dist, .git, .claude, test_snapshots', 'This is a fresh-copy test, not a claim of cloning an unpublished remote repository.', 'Shared npm/Cargo download caches and installed toolchains may be used.'];
let failed = false;
for (const [command, args] of [
  ['npm', ['ci']], ['npm', ['run', 'check']], ['npm', ['run', 'demo']], ['npm', ['run', 'verify:evidence']],
  ['cargo', ['test', '--locked', '--manifest-path', 'contracts/Cargo.toml']],
  ['cargo', ['build', '--locked', '--manifest-path', 'contracts/Cargo.toml', '--target', 'wasm32v1-none', '--release']],
] as const) {
  const result = spawnSync(command, [...args], { cwd: destination, encoding: 'utf8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
  logs.push(`\n$ ${command} ${args.join(' ')}`, result.stdout ?? '', result.stderr ?? '', `Exit: ${result.status}; error: ${result.error?.message ?? 'none'}`);
  console.log(`${command} ${args.join(' ')}: ${result.status === 0 ? 'PASS' : 'FAIL'}`);
  if (result.status !== 0) { failed = true; break; }
}
if (!failed) {
  try {
    const deployments = JSON.parse(readFileSync(join(destination, 'evidence/testnet-2027-01-01/deployments.json'), 'utf8'));
    for (const side of ['baseline', 'candidate'] as const) {
      const wasm = readFileSync(join(destination, `contracts/target/wasm32v1-none/release/counter_${side}.wasm`));
      const hash = createHash('sha256').update(wasm).digest('hex');
      if (hash !== deployments[side].wasmHash) throw new Error(`${side}: clean-build Wasm does not match deployed Wasm`);
      logs.push(`${side}: clean-build Wasm matches deployed hash ${hash}`);
    }
    console.log('Both clean-build Wasm artifacts match the testnet uploads: PASS');
  } catch (error) {
    logs.push(String(error)); failed = true;
  }
}
const logDirectory = join(source, 'docs', 'verification');
mkdirSync(logDirectory, { recursive: true });
const logPath = join(logDirectory, `fresh-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`);
writeFileSync(logPath, logs.join('\n') + '\n', { flag: 'wx' });
console.log(`Verification log: ${logPath}`);
process.exitCode = failed ? 1 : 0;
