import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Transaction, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import { analyzeEvidence } from '../src/analyzer.js';
import { NETWORK, assert } from '../src/model.js';
import type { Receipt } from './testnet.js';
import { verifyChecksums, verifyDeployment, verifyReceipt } from './saved-evidence.js';

const directory = resolve(process.argv[2] ?? 'evidence/testnet-2027-01-01');
const json = async (file: string) => JSON.parse(await readFile(`${directory}/${file}`, 'utf8'));
const checksumCount = await verifyChecksums(directory);
const deployments = await json('deployments.json');
const receipts: Receipt[] = await json('transactions.json');
assert(receipts.length === 20, 'Expected 4 upload/deploy and 16 parity transactions');
const byHash = new Map(receipts.map(r => [r.hash, r]));
assert(byHash.size === receipts.length, 'Duplicate transaction receipt');
for (const receipt of receipts) verifyReceipt(receipt, deployments.source);
for (const side of ['baseline', 'candidate'] as const) verifyDeployment(deployments[side], byHash);
const parity = await json('parity.json');
assert(Array.isArray(parity) && parity.length === 8, 'Expected 8 parity steps');
for (const step of parity) {
  assert(step.baseline === step.expected && step.candidate === step.expected && step.hashes.length === 2, 'Parity result mismatch');
  for (const [index, hash] of step.hashes.entries()) {
    const receipt = byHash.get(hash);
    assert(receipt?.returnValueXdr && String(scValToNative(xdr.ScVal.fromXDR(receipt.returnValueXdr, 'base64'))) === step.expected, 'Parity assertion not backed by receipt');
    const transaction = TransactionBuilder.fromXDR(receipt.raw.envelopeXdr!, NETWORK);
    assert(transaction instanceof Transaction, 'Unexpected parity fee bump');
    const operation = transaction.operations[0];
    assert(operation?.type === 'invokeHostFunction' && operation.func.type === 'hostFunctionTypeInvokeContract', 'Parity receipt is not a contract call');
    const invocation = operation.func.invokeContract;
    const expectedContract = deployments[index === 0 ? 'baseline' : 'candidate'].contractId;
    const { Address, nativeToScVal } = await import('@stellar/stellar-sdk');
    const expected = new xdr.InvokeContractArgs({ contractAddress: new Address(expectedContract).toScAddress(), functionName: step.method, args: [nativeToScVal(step.user, { type: 'u32' })] });
    assert(expected.toXDR('base64') === invocation.toXDR('base64'), 'Parity method/user/contract mismatch');
  }
}
const forward = analyzeEvidence(await json('testnet.json'));
const reverse = analyzeEvidence(await json('reversed.json'));
assert(forward.verdict === 'PASS' && forward.baseline?.conflictCount === 9 && forward.candidate?.conflictCount === 4, 'Forward replay failed');
assert(reverse.verdict === 'BLOCKED' && reverse.delta?.conflictCount === 5, 'Reverse replay failed');
assert(JSON.stringify(forward) === JSON.stringify(await json('report.json')), 'Saved forward report differs from replay');
assert(JSON.stringify(reverse) === JSON.stringify(await json('reversed-report.json')), 'Saved reverse report differs from replay');
if ((await readdir(directory)).includes('cli-capture.json')) {
  const cli = analyzeEvidence(await json('cli-capture.json'));
  assert(cli.verdict === 'PASS' && cli.baseline?.conflictCount === 9 && cli.candidate?.conflictCount === 4, 'Compiled CLI live replay failed');
  assert(JSON.stringify(cli) === JSON.stringify(await json('cli-report.json')), 'Compiled CLI report differs from replay');
}
console.log(`PASS: ${checksumCount} checksums, 20 receipt hashes/results/metadata, deployment IDs/Wasm, 8 parity steps, forward PASS and reverse BLOCKED. Offline consistency checks are not signed RPC attestations.`);
