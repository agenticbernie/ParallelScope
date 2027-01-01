import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { Address, Keypair, Operation, TransactionBuilder, rpc, scValToNative, type Transaction, type xdr } from '@stellar/stellar-sdk';
import { NETWORK, RPC_URL, assert } from '../src/model.js';

export type Receipt = {
  label: string; hash: string; ledger: number; returnValueXdr?: string;
  raw: rpc.Api.RawGetTransactionResponse;
};
export class TestnetSession {
  readonly key = Keypair.random();
  readonly server = new rpc.Server(RPC_URL, { timeout: 30_000 });
  readonly receipts: Receipt[] = [];
  constructor(readonly directory: string) {}
  async initialize(): Promise<void> {
    const network = await this.server.getNetwork();
    assert(network.passphrase === NETWORK, 'Refusing non-testnet RPC');
    await mkdir(this.directory, { recursive: false });
    const response = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(this.key.publicKey())}`, { signal: AbortSignal.timeout(60_000) });
    assert(response.ok, `Testnet faucet failed: HTTP ${response.status}`);
    const faucet = await response.json();
    await writeFile(`${this.directory}/faucet.json`, JSON.stringify({ publicKey: this.key.publicKey(), response: faucet }, null, 2) + '\n', { flag: 'wx' });
    // The fresh identity exists only in memory; evidence contains public data, never its seed.
  }
  async submit(label: string, operation: ReturnType<typeof Operation.invokeHostFunction>): Promise<Receipt> {
    const account = await this.server.getAccount(this.key.publicKey());
    const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: NETWORK }).addOperation(operation).setTimeout(300).build();
    const prepared: Transaction = await this.server.prepareTransaction(tx);
    prepared.sign(this.key);
    const sent = await this.server.sendTransaction(prepared);
    assert(sent.status === 'PENDING' || sent.status === 'DUPLICATE', `${label}: send rejected (${sent.status}) ${sent.errorResult?.toXDR('base64') ?? ''}`);
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const result = await this.server.getTransaction(sent.hash);
      if (result.status === 'SUCCESS') {
        const raw = await this.server._getTransaction(sent.hash);
        const receipt: Receipt = { label, hash: sent.hash, ledger: result.ledger, returnValueXdr: result.returnValue?.toXDR('base64'), raw };
        this.receipts.push(receipt);
        await writeFile(`${this.directory}/transactions.json`, JSON.stringify(this.receipts, null, 2) + '\n');
        console.log(`${label}: SUCCESS ledger=${result.ledger} tx=${sent.hash}`);
        return receipt;
      }
      assert(result.status !== 'FAILED', `${label}: transaction FAILED ${result.status === 'FAILED' ? result.resultXdr.toXDR('base64') : ''}`);
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    throw new Error(`${label}: confirmation timeout; hash=${sent.hash}`);
  }
  async deploy(label: string, wasm: Uint8Array): Promise<{ contractId: string; wasmHash: string; uploadHash: string; deploymentHash: string }> {
    const wasmHash = createHash('sha256').update(wasm).digest();
    const upload = await this.submit(`upload-${label}`, Operation.uploadContractWasm({ wasm }));
    const deployment = await this.submit(`deploy-${label}`, Operation.createCustomContract({ address: new Address(this.key.publicKey()), wasmHash }));
    assert(deployment.returnValueXdr, 'Deployment has no return value');
    const { xdr } = await import('@stellar/stellar-sdk');
    const contractId = scValToNative(xdr.ScVal.fromXDR(deployment.returnValueXdr, 'base64'));
    assert(typeof contractId === 'string' && contractId.startsWith('C'), 'Deployment did not return a contract address');
    return { contractId, wasmHash: wasmHash.toString('hex'), uploadHash: upload.hash, deploymentHash: deployment.hash };
  }
}
