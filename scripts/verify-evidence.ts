import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Transaction, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import { analyzeEvidence } from '../src/analyzer.js';
import { NETWORK, assert } from '../src/model.js';
import type { Receipt } from './testnet.js';

const directory = resolve(process.argv[2] ?? 'evidence/testnet-2027-01-01');
const json = async (file: string) => JSON.parse(await readFile(`${directory}/${file}`, 'utf8'));
const checksums = (await readFile(`${directory}/SHA256SUMS`, 'utf8')).trim().split('\n');
for (const entry of checksums) {
  const match = /^([0-9a-f]{64})  ([a-zA-Z0-9_.-]+)$/.exec(entry);
  assert(match, 'Invalid checksum inventory');
  const actual = createHash('sha256').update(await readFile(`${directory}/${match[2]}`)).digest('hex');
  assert(actual === match[1], `Checksum mismatch: ${match[2]}`);
}
const deployments = await json('deployments.json');
const receipts: Receipt[] = await json('transactions.json');
assert(receipts.length === 20, 'Expected 4 upload/deploy and 16 parity transactions');
const byHash = new Map(receipts.map(r => [r.hash, r]));
assert(byHash.size === receipts.length, 'Duplicate transaction receipt');
for (const receipt of receipts) {
  const raw = receipt.raw;
  assert(raw.status === 'SUCCESS' && raw.txHash === receipt.hash && raw.ledger === receipt.ledger, 'Inconsistent successful receipt');
  assert(raw.envelopeXdr && raw.resultXdr && raw.resultMetaXdr && receipt.returnValueXdr, 'Incomplete receipt XDR');
  const transaction = TransactionBuilder.fromXDR(raw.envelopeXdr, NETWORK);
  assert(transaction instanceof Transaction && Buffer.from(transaction.hash()).toString('hex') === receipt.hash && transaction.source === deployments.source, 'Transaction hash/source mismatch');
  assert(xdr.TransactionResult.fromXDR(raw.resultXdr, 'base64').result.type === 'txSuccess', 'Non-success transaction result');
  const meta = xdr.TransactionMeta.fromXDR(raw.resultMetaXdr, 'base64');
  assert(meta.type === 'v3' || meta.type === 'v4', 'Unsupported Soroban metadata version');
  const value = (meta.type === 'v3' ? meta.v3.sorobanMeta : meta.v4.sorobanMeta)?.returnValue;
  assert(value?.toXDR('base64') === receipt.returnValueXdr, 'Return value not backed by transaction metadata');
}
for (const side of ['baseline', 'candidate'] as const) {
  const deployment = deployments[side];
  const upload = byHash.get(deployment.uploadHash), deploy = byHash.get(deployment.deploymentHash);
  assert(upload && deploy && deploy.returnValueXdr, 'Missing upload/deployment receipts');
  const contract = scValToNative(xdr.ScVal.fromXDR(deploy.returnValueXdr, 'base64'));
  assert(contract === deployment.contractId, 'Deployment ID mismatch');
  const uploadTx = TransactionBuilder.fromXDR(upload.raw.envelopeXdr!, NETWORK);
  assert(uploadTx instanceof Transaction, 'Unexpected fee bump upload');
  const operation = uploadTx.operations[0];
  assert(operation?.type === 'invokeHostFunction' && operation.func.type === 'hostFunctionTypeUploadContractWasm', 'Not a Wasm upload');
  const hash = createHash('sha256').update(operation.func.wasm).digest('hex');
  assert(hash === deployment.wasmHash, 'Uploaded Wasm hash mismatch');
}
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
console.log(`PASS: ${checksums.length} checksums, 20 receipt hashes/results/metadata, deployment IDs/Wasm, 8 parity steps, forward PASS and reverse BLOCKED. Offline consistency checks are not signed RPC attestations.`);
