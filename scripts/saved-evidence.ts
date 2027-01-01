import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Transaction, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import { NETWORK, assert } from '../src/model.js';
import type { Receipt, TestnetSession } from './testnet.js';

type Deployment = Awaited<ReturnType<TestnetSession['deploy']>>;
export async function verifyChecksums(directory: string): Promise<number> {
  const entries = (await readFile(`${directory}/SHA256SUMS`, 'utf8')).trim().split('\n');
  const seen = new Set<string>();
  for (const entry of entries) {
    const match = /^([0-9a-f]{64})  ([a-zA-Z0-9_.-]+)$/.exec(entry);
    assert(match && !seen.has(match[2]!), 'Invalid or duplicate checksum inventory');
    seen.add(match[2]!);
    const actual = createHash('sha256').update(await readFile(`${directory}/${match[2]}`)).digest('hex');
    assert(actual === match[1], `Checksum mismatch: ${match[2]}`);
  }
  return entries.length;
}
export function verifyReceipt(receipt: Receipt, source: string): Transaction {
  const raw = receipt.raw;
  assert(raw.status === 'SUCCESS' && raw.txHash === receipt.hash && raw.ledger === receipt.ledger, 'Inconsistent successful receipt');
  assert(raw.envelopeXdr && raw.resultXdr && raw.resultMetaXdr && receipt.returnValueXdr, 'Incomplete receipt XDR');
  const transaction = TransactionBuilder.fromXDR(raw.envelopeXdr, NETWORK);
  assert(transaction instanceof Transaction && Buffer.from(transaction.hash()).toString('hex') === receipt.hash && transaction.source === source, 'Transaction hash/source mismatch');
  assert(xdr.TransactionResult.fromXDR(raw.resultXdr, 'base64').result.type === 'txSuccess', 'Non-success transaction result');
  const meta = xdr.TransactionMeta.fromXDR(raw.resultMetaXdr, 'base64');
  assert(meta.type === 'v3' || meta.type === 'v4', 'Unsupported Soroban metadata version');
  const value = (meta.type === 'v3' ? meta.v3.sorobanMeta : meta.v4.sorobanMeta)?.returnValue;
  assert(value?.toXDR('base64') === receipt.returnValueXdr, 'Return value not backed by transaction metadata');
  return transaction;
}
export function verifyDeployment(deployment: Deployment, byHash: Map<string, Receipt>): void {
  const upload = byHash.get(deployment.uploadHash), deploy = byHash.get(deployment.deploymentHash);
  assert(upload && deploy && deploy.returnValueXdr, 'Missing upload/deployment receipts');
  assert(scValToNative(xdr.ScVal.fromXDR(deploy.returnValueXdr, 'base64')) === deployment.contractId, 'Deployment ID mismatch');
  const uploadTx = TransactionBuilder.fromXDR(upload.raw.envelopeXdr!, NETWORK);
  assert(uploadTx instanceof Transaction, 'Unexpected fee bump upload');
  const operation = uploadTx.operations[0];
  assert(operation?.type === 'invokeHostFunction' && operation.func.type === 'hostFunctionTypeUploadContractWasm', 'Not a Wasm upload');
  assert(createHash('sha256').update(operation.func.wasm).digest('hex') === deployment.wasmHash, 'Uploaded Wasm hash mismatch');
}
