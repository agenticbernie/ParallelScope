import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { rpc } from '@stellar/stellar-sdk';
import { NETWORK, RPC_URL, assert } from '../src/model.js';
import { assertSameReceipt } from './receipt-consistency.js';
import type { Receipt } from './testnet.js';

const directory = resolve(process.argv[2] ?? 'evidence/testnet-2027-01-01');
const receipts: Receipt[] = JSON.parse(await readFile(`${directory}/transactions.json`, 'utf8'));
assert(receipts.length === 20, 'Expected 20 live-demo receipts');
const server = new rpc.Server(RPC_URL, { timeout: 30_000 });
assert((await server.getNetwork()).passphrase === NETWORK, 'Refusing non-testnet RPC');
const results = [];
for (const receipt of receipts) {
  const live = await server._getTransaction(receipt.hash);
  const hostTimingVaried = assertSameReceipt(receipt.raw, live);
  results.push({ label: receipt.label, hash: receipt.hash, ledger: live.ledger, status: live.status, hostTimingVaried });
}
const completedAt = new Date().toISOString();
await mkdir('docs/verification', { recursive: true });
const path = `docs/verification/live-recheck-${completedAt.replace(/[:.]/g, '-')}.json`;
await writeFile(path, JSON.stringify({ completedAt, rpcUrl: RPC_URL, results, comparison: 'Exact ledger/hash/envelope/result and metadata comparison, normalizing only host diagnostic core_metrics/invoke_time_nsecs u64 values. All saved raw evidence is unchanged.' }, null, 2) + '\n', { flag: 'wx' });
console.log(`PASS: all 20 testnet receipts freshly re-queried and matched; ${results.filter(r => r.hostTimingVaried).length} had varying host wall-clock diagnostics only. Log: ${path}`);
