#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { analyzeEvidence, renderReport, unknownReport, type Report } from './analyzer.js';
import { capture } from './capture.js';

const HELP = `ParallelScope v0.1.0 — Soroban testnet footprint regression checks

  parallelscope capture manifest.json --out evidence.json [--json report.json]
  parallelscope replay evidence.json [--json report.json]

Exit codes: 0 PASS, 1 BLOCKED (threshold exceeded), 2 UNKNOWN (invalid/incomplete input or RPC failure).
Capture only simulates; it does not sign or submit transactions. Replay is offline.
`;
export async function main(args = process.argv.slice(2)): Promise<number> {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') { process.stdout.write(HELP); return args.length ? 0 : 2; }
  let report: Report;
  let jsonPath: string | undefined;
  let allowReport = false;
  try {
    const [command, input, ...options] = args;
    if (!['capture', 'replay'].includes(command!) || !input || input.startsWith('--')) throw new Error('Expected capture/replay and a JSON input path; see --help');
    let outPath: string | undefined;
    for (let i = 0; i < options.length; i += 2) {
      const option = options[i], path = options[i + 1];
      if (!path || path.startsWith('--')) throw new Error(`Missing path for ${option}`);
      if (option === '--json' && !jsonPath) jsonPath = path;
      else if (option === '--out' && command === 'capture' && !outPath) outPath = path;
      else throw new Error(`Unknown or repeated option: ${option}`);
    }
    if (command === 'capture' && !outPath) throw new Error('Capture requires --out evidence.json');
    const { resolve } = await import('node:path');
    const paths = [input, outPath, jsonPath].filter((p): p is string => !!p).map(p => resolve(p));
    if (new Set(paths).size !== paths.length) throw new Error('Input, evidence and report paths must be distinct');
    allowReport = true;
    const value: unknown = JSON.parse(await readFile(input, 'utf8'));
    if (command === 'capture') {
      const evidence = await capture(value);
      await writeFile(outPath!, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
      report = analyzeEvidence(evidence);
    } else report = analyzeEvidence(value);
  } catch (error) { report = unknownReport(error); }
  if (jsonPath && allowReport) {
    try { await writeFile(jsonPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }); }
    catch (error) { report = unknownReport(error); }
  }
  process.stdout.write(renderReport(report) + '\n');
  return report.exitCode;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
