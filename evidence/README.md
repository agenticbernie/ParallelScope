# Testnet evidence

Every `live-*` directory is a separate run using a fresh in-memory testnet identity.
The live demo records public transaction receipts, deployment IDs, parity checks,
raw RPC simulations and forward/reversed reports. It never saves a secret seed.

`SHA256SUMS` detects accidental file changes; it is not a signature or a proof
that an untrusted RPC response is authentic. Simulation responses are not
network-attested. Published transaction hashes can independently be queried on
testnet while the network and its retention history remain available.

A live re-check found differences in historical transaction metadata limited to
the host diagnostic `core_metrics/invoke_time_nsecs`. No saved raw receipt was
rewritten. `npm run verify:live` requires exact matching ledger/hash/envelope/
result and all metadata except that specific host-only clock value; regression
tests ensure the exception cannot hide state, return-value or other diagnostic
changes. These clock values are not ParallelScope performance measurements.
