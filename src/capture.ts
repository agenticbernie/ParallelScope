import { Account, Contract, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { NETWORK, argumentToScVal, assert, validateManifest, type Evidence, type Sample } from './model.js';

export type CaptureServer = Pick<rpc.Server, 'getNetwork' | 'getAccount' | '_simulateTransaction'>;
export async function capture(value: unknown, suppliedServer?: CaptureServer): Promise<Evidence> {
  const manifest = validateManifest(value);
  const server = suppliedServer ?? new rpc.Server(manifest.rpcUrl, { timeout: 30_000 });
  const network = await server.getNetwork();
  assert(network.passphrase === NETWORK, 'RPC is not Stellar testnet');
  const account = await server.getAccount(manifest.source);
  const sequence = account.sequenceNumber();
  const samples: Sample[] = [];
  for (const call of manifest.calls) {
    for (const side of ['baseline', 'candidate'] as const) {
      // Each transaction is independently simulated from the same source sequence; none is submitted.
      const tx = new TransactionBuilder(new Account(manifest.source, sequence), { fee: '100', networkPassphrase: NETWORK })
        .addOperation(new Contract(manifest[side]).call(call.method, ...call.args.map(argumentToScVal)))
        .setTimeout(300).build();
      const sample: Sample = { side, callId: call.id, contractId: manifest[side], capturedAt: new Date().toISOString(), requestXdr: tx.toXDR() };
      try { sample.response = await server._simulateTransaction(tx); }
      catch (error) { sample.transportError = error instanceof Error ? error.message : 'RPC transport failure'; }
      samples.push(sample);
    }
  }
  return { schemaVersion: 1, capturedAt: new Date().toISOString(), network: { name: 'testnet', rpcUrl: manifest.rpcUrl, passphrase: network.passphrase, protocolVersion: Number(network.protocolVersion) }, manifest, samples };
}
