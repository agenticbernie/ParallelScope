import { xdr, type rpc } from '@stellar/stellar-sdk';
import { assert } from '../src/model.js';

function normalizedEvents(events: xdr.DiagnosticEvent[]) {
  return events.map(diagnostic => {
    const event = diagnostic.event, body = event.body.v0, topics = body.topics;
    const wire = diagnostic.toXdrObject();
    // Host wall-clock diagnostics can vary across RPC responses without changing ledger results.
    if (event.type.name === 'diagnostic' && event.contractId === null && topics.length === 2 &&
      topics[0]?.type === 'scvSymbol' && topics[0].value === 'core_metrics' &&
      topics[1]?.type === 'scvSymbol' && topics[1].value === 'invoke_time_nsecs' && body.data.type === 'scvU64') {
      wire.event.body.v0.data = xdr.ScVal.scvU64(0n).toXdrObject();
    }
    return wire;
  });
}
export function comparableMetadata(encoded: string): string {
  const meta = xdr.TransactionMeta.fromXDR(encoded, 'base64');
  assert(meta.toXDR('base64') === encoded, 'Noncanonical transaction metadata XDR');
  const wire = meta.toXdrObject();
  if (meta.type === 'v4' && wire.v === 4) wire.v4.diagnosticEvents = normalizedEvents(meta.v4.diagnosticEvents);
  if (meta.type === 'v3' && wire.v === 3 && meta.v3.sorobanMeta && wire.v3.sorobanMeta) {
    wire.v3.sorobanMeta.diagnosticEvents = normalizedEvents(meta.v3.sorobanMeta.diagnosticEvents);
  }
  return xdr.TransactionMeta.fromXdrObject(wire).toXDR('base64');
}
export function assertSameReceipt(saved: rpc.Api.RawGetTransactionResponse, live: rpc.Api.RawGetTransactionResponse): boolean {
  assert(saved.status === 'SUCCESS' && live.status === 'SUCCESS', 'Receipt is not successful');
  for (const field of ['ledger', 'txHash', 'envelopeXdr', 'resultXdr'] as const) {
    assert(saved[field] !== undefined && saved[field] === live[field], `Live receipt differs: ${field}`);
  }
  assert(saved.resultMetaXdr && live.resultMetaXdr, 'Missing receipt metadata');
  assert(comparableMetadata(saved.resultMetaXdr) === comparableMetadata(live.resultMetaXdr), 'Live receipt metadata differs beyond host wall-clock diagnostic');
  return saved.resultMetaXdr !== live.resultMetaXdr;
}
