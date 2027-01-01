import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { xdr } from '@stellar/stellar-sdk';
import { assertSameReceipt } from '../scripts/receipt-consistency.js';
import type { Receipt } from '../scripts/testnet.js';

const saved: Receipt = JSON.parse(readFileSync(new URL('../evidence/testnet-2027-01-01/transactions.json', import.meta.url), 'utf8'))[0];
const original = xdr.TransactionMeta.fromXDR(saved.raw.resultMetaXdr!, 'base64');
assert.ok(original.type === 'v4');
const clockIndex = original.v4.diagnosticEvents.findIndex(d => d.event.body.v0.topics.some(t => t.type === 'scvSymbol' && t.value === 'invoke_time_nsecs'));
assert.ok(clockIndex >= 0);
type MetaWire = ReturnType<xdr.TransactionMeta['toXdrObject']>;
function altered(change: (wire: MetaWire) => void, raw = saved.raw) {
  const copy = structuredClone(raw);
  const wire = xdr.TransactionMeta.fromXDR(copy.resultMetaXdr!, 'base64').toXdrObject();
  change(wire);
  copy.resultMetaXdr = xdr.TransactionMeta.fromXdrObject(wire).toXDR('base64');
  return copy;
}

test('a mutated copy varying only host wall-clock timing matches the same receipt non-timing data', () => {
  assert.equal(assertSameReceipt(saved.raw, structuredClone(saved.raw)), false);
  const timed = altered(wire => {
    assert.ok(wire.v === 4);
    wire.v4.diagnosticEvents[clockIndex]!.event.body.v0.data = xdr.ScVal.scvU64(999999999n).toXdrObject();
  });
  assert.equal(assertSameReceipt(saved.raw, timed), true);
});
test('receipt comparison still rejects changed hashes, envelopes, results, state changes and return values', () => {
  for (const field of ['txHash', 'envelopeXdr', 'resultXdr'] as const) {
    const changed = structuredClone(saved.raw); changed[field] = 'changed';
    assert.throws(() => assertSameReceipt(saved.raw, changed), /differs/);
  }
  assert.throws(() => assertSameReceipt(saved.raw, altered(wire => {
    assert.ok(wire.v === 4 && wire.v4.sorobanMeta);
    wire.v4.sorobanMeta.returnValue = xdr.ScVal.scvU64(999n).toXdrObject();
  })), /metadata differs/);
  assert.throws(() => assertSameReceipt(saved.raw, altered(wire => {
    assert.ok(wire.v === 4 && wire.v4.operations.length > 0); wire.v4.operations = [];
  })), /metadata differs/);
  const failed = structuredClone(saved.raw); failed.status = 'FAILED' as typeof failed.status;
  assert.throws(() => assertSameReceipt(saved.raw, failed), /not successful/);
});
test('the timing exception cannot hide other diagnostic values or malformed metadata', () => {
  const custom = altered(wire => {
    assert.ok(wire.v === 4);
    wire.v4.diagnosticEvents[clockIndex]!.event.body.v0.topics[1] = xdr.ScVal.scvSymbol('other_metric').toXdrObject();
  });
  const changed = altered(wire => {
    assert.ok(wire.v === 4);
    wire.v4.diagnosticEvents[clockIndex]!.event.body.v0.data = xdr.ScVal.scvU64(999999999n).toXdrObject();
  }, custom);
  assert.throws(() => assertSameReceipt(custom, changed), /metadata differs/);
  const contractEvent = altered(wire => {
    assert.ok(wire.v === 4);
    wire.v4.diagnosticEvents[clockIndex]!.event.contractId = new xdr.ContractId(Buffer.alloc(32, 1)).toXdrObject();
  });
  const contractChanged = altered(wire => {
    assert.ok(wire.v === 4);
    wire.v4.diagnosticEvents[clockIndex]!.event.body.v0.data = xdr.ScVal.scvU64(999999999n).toXdrObject();
  }, contractEvent);
  assert.throws(() => assertSameReceipt(contractEvent, contractChanged), /metadata differs/);
  const malformed = structuredClone(saved.raw); malformed.resultMetaXdr = 'not-xdr';
  assert.throws(() => assertSameReceipt(saved.raw, malformed));
});
