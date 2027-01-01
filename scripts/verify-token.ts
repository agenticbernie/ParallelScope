import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Address, scValToNative, xdr } from '@stellar/stellar-sdk';
import { analyzeEvidence } from '../src/analyzer.js';
import { argumentToScVal, assert, type Evidence } from '../src/model.js';
import { verifyChecksums, verifyDeployment, verifyReceipt } from './saved-evidence.js';
import { EDGE_CALLS, INITIAL_BALANCES, SEED_CALLS, TOKEN_CALLS, assertState, assertSupplyDependency } from './token-case.js';
import type { Receipt } from './testnet.js';

const directory = resolve(process.argv[2] ?? 'evidence/token-supply-2027-01-01');
const json = async (file: string) => JSON.parse(await readFile(`${directory}/${file}`, 'utf8'));
const checksumCount = await verifyChecksums(directory);
const deployments = await json('deployments.json');
const receipts: Receipt[] = await json('transactions.json');
assert(receipts.length === 30, 'Expected 30 successful token transactions');
const byHash = new Map(receipts.map(r => [r.hash, r]));
assert(byHash.size === receipts.length, 'Duplicate receipt');
const transactions = new Map(receipts.map(r => [r.hash, verifyReceipt(r, deployments.source)]));
for (const side of ['baseline', 'candidate'] as const) verifyDeployment(deployments[side], byHash);
const calls = [...SEED_CALLS, ...TOKEN_CALLS, ...EDGE_CALLS];
const returns = [...INITIAL_BALANCES, 55n, 47n, 21n, 17n, 308n, 95n, 55n];
const parity = await json('parity.json');
assert(parity.length === calls.length && parity.length === 13, 'Expected 13 equivalent committed calls');
const used = new Set<string>();
for (const [i, step] of parity.entries()) {
  const call = calls[i]!;
  assert(step.id === call.id && step.method === call.method && step.expectedReturn === String(returns[i]) && step.hashes.length === 2, 'Unexpected parity plan');
  for (const [sideIndex, hash] of step.hashes.entries()) {
    assert(!used.has(hash), 'Parity transaction reused'); used.add(hash);
    const receipt = byHash.get(hash), tx = transactions.get(hash);
    assert(receipt?.returnValueXdr && tx && scValToNative(xdr.ScVal.fromXDR(receipt.returnValueXdr, 'base64')) === returns[i], 'Parity result not backed by receipt');
    const operation = tx.operations[0];
    assert(tx.operations.length === 1 && operation?.type === 'invokeHostFunction' && operation.func.type === 'hostFunctionTypeInvokeContract', 'Not a single direct token invocation');
    const side = sideIndex === 0 ? 'baseline' : 'candidate';
    const expected = new xdr.InvokeContractArgs({ contractAddress: new Address(deployments[side].contractId).toScAddress(), functionName: call.method, args: call.args.map(argumentToScVal) });
    assert(operation.func.invokeContract.toXDR('base64') === expected.toXDR('base64'), 'Parity method/arguments/deployment mismatch');
  }
}
const forward: Evidence = await json('testnet.json');
assertSupplyDependency(forward);
for (const [file, expected, expectedBaseline, expectedCandidate] of [
  ['testnet', 'PASS', 7, 3], ['reversed', 'BLOCKED', 3, 7], ['overlap', 'PASS', 1, 1],
] as const) {
  const report = analyzeEvidence(await json(`${file}.json`));
  assert(report.verdict === expected && report.baseline?.conflictCount === expectedBaseline && report.candidate?.conflictCount === expectedCandidate, `Wrong ${file} conflict result`);
  assert(JSON.stringify(report) === JSON.stringify(await json(`${file}-report.json`)), `Saved ${file} report differs from replay`);
}
const invalid: Evidence = await json('invalid.json');
assert(analyzeEvidence(invalid).verdict === 'UNKNOWN' && invalid.samples.length === 4 && invalid.samples.every(s => typeof (s.response as { error?: unknown })?.error === 'string'), 'Invalid token calls must remain genuine failed RPC simulations/UNKNOWN');
assert(JSON.stringify(analyzeEvidence(invalid)) === JSON.stringify(await json('invalid-report.json')), 'Saved invalid report differs');
const states = await json('invariants.json');
assert(states.length === 8, 'Expected 8 conserved state snapshots');
const expectedStates = [
  INITIAL_BALANCES,
  [95n, 55n, 80n, 40n, 10n, 20n],
  [95n, 55n, 73n, 47n, 10n, 20n],
  [95n, 55n, 73n, 47n, 21n, 20n],
  ...Array.from({ length: 4 }, () => [95n, 55n, 73n, 47n, 21n, 17n]),
];
for (const [index, state] of states.entries()) {
  assert(typeof state.file === 'string' && /^state-\d\d-[a-z0-9-]+\.json$/.test(state.file), 'Invalid state evidence path');
  const actual = assertState(await json(state.file), expectedStates[index]!);
  assert(JSON.stringify(actual) === JSON.stringify(state.state), 'Saved state summary differs from raw getter simulations');
  if (index > 0) assert(parity[5 + index].snapshot === state.file, 'Committed operation/state snapshot binding mismatch');
}
const summary = await json('summary.json');
assert(summary.transactionCount === 30 && summary.snapshots === 8 && summary.initialSupply === '300' && summary.finalSupply === '308' && summary.forwardVerdict === 'PASS' && summary.reverseVerdict === 'BLOCKED', 'Summary mismatch');
console.log(`PASS token case: ${checksumCount} checksums; 30 transaction hashes/results/metadata; 13 paired committed outcomes; 8 balanced/conserved state snapshots; exact transfer supply-read removal; 7/10 → 3/10 PASS, reverse BLOCKED; shared-balance control preserved; invalid RPC calls UNKNOWN.`);
