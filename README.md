![ParallelScope logo](parallelscope-symbol.png)

# ParallelScope v0.1.0

A small, testnet-only CLI for reviewing **declared Soroban storage-footprint contention** between two contract versions. It compares the same methods and arguments on corresponding deployments, prints an ASCII conflict heatmap, and emits machine-readable evidence and a fail-closed CI verdict.

**This is not a throughput benchmark or a prediction of actual validator scheduling.** No TPS, latency speedup or parallel-execution claim is inferred from a footprint.

## Token-storage case study

Inspired by [OpenZeppelin's documented total-supply storage rationale](https://docs.openzeppelin.com/stellar-contracts/tokens/fungible/fungible#total-supply), an **original simplified model** adds an unnecessary supply read to baseline transfers, then removes only that dependency. This is not OpenZeppelin's implementation or a claim about its performance.

Genuine testnet captures measured **7/10 → 3/10 declared conflicting pairs**; the reverse comparison is BLOCKED. Thirty successful transactions and eight state snapshots verified equivalent outcomes and `sum(balances) = supply`, ending at 308. A shared-balance control still conflicts; invalid simulations yield UNKNOWN. This validates a concrete review use case, not external adoption or measured validator throughput.

```sh
npm run demo:token        # offline replay of genuine testnet captures
npm run verify:token      # receipts, exact storage change and conservation
npm run demo:token:live   # fresh isolated testnet deployment and experiment
```

See the [case study and compact matrix](docs/TOKEN_CASE_STUDY.md) and [90-second demo script](docs/TOKEN_DEMO_90S.md). Original counter demos and evidence remain unchanged.

## Setup

- Node.js 22 or later and npm.
- Rust 1.96.1 (the verified build environment), Cargo and the `wasm32v1-none` target for contracts/live deployment.
- Internet access to the Stellar testnet RPC and Friendbot only for live runs. Offline replay needs no Rust, wallet or network.

```sh
npm ci
npm run build
npm test
```

`package-lock.json` and `contracts/Cargo.lock` pin dependencies. The SDKs are official `@stellar/stellar-sdk` 17.5.0 and Rust `soroban-sdk` 25.3.2. The latter supports ordinary Cargo Wasm builds; its contracts have been genuinely deployed and exercised on protocol-30 testnet. SDK 28/30 require Stellar CLI spec-shaking and are not used here. The JavaScript SDK's optional Axios dependency is overridden to a patched version; the CLI uses the JavaScript SDK's default HTTP client, not the Axios export.

## One-command demos

```sh
npm run demo                   # replay the checked-in real testnet evidence, offline
```

For a fresh, independently funded and deployed live demo:

```sh
rustup target add wasm32v1-none
npm run demo:live
```

The live command builds both original contracts, creates **one fresh isolated testnet key in memory**, obtains one Friendbot allocation, uploads and deploys both contracts, submits the same parity sequence on each, captures a workload using live `simulateTransaction`, and verifies forward PASS and reverse BLOCKED. Public receipts and raw evidence are saved in a new `evidence/live-<timestamp>/` directory. An optional output directory must not already exist:

```sh
npm run demo:live -- evidence/my-fresh-run
```

No secret seed is written or printed. The key is discarded when the process exits. The standard testnet faucet allocation is used; there is no mainnet endpoint, real-fund requirement or payment operation. The live demo submits only its own contract uploads, deployments and counter calls. It does not publish a repository or submit a hackathon entry.

## Use on your workload

A manifest provides `schemaVersion: 1`, `network: "testnet"`, an HTTPS `rpcUrl`, a funded public `source` account, different `baseline`/`candidate` contract addresses, at least two calls, explicit thresholds, and a maximum ledger drift. See the checked-in live manifest. Supported typed arguments are `u32` (JSON number), `u64` (decimal string), `address`, `symbol`, `string`, and `bool`. Call IDs are unique and the same calls are used on both sides; no attempt is made to intersect contract IDs across versions.

```sh
node dist/cli.js capture manifest.json --out capture.json --json report.json
node dist/cli.js replay capture.json --json replay-report.json
node dist/cli.js --help
```

Capture only simulates; it never signs or submits. Evidence/report output files must be new, and may not alias the input or each other. Do not replace the checked-in live evidence with synthetic test fixtures. CLI failures are printed as UNKNOWN with a nonzero exit code. JSON reports contain exact pairs and full conflicting key XDR even when terminal output is truncated for readability.

### CI policy

| Exit | Verdict | Meaning |
| --- | --- | --- |
| `0` | PASS | Complete, consistent evidence; neither configured increase is exceeded. |
| `1` | BLOCKED | Conflict-pair increase or conflict-ratio increase strictly exceeds its configured threshold. |
| `2` | UNKNOWN | Missing, malformed, failed or inconsistent simulations, invalid manifest, network mismatch, unequal return values, excessive ledger drift, or an input/output error. |

Both `maxConflictPairIncrease` (nonnegative integer) and `maxConflictRatioIncrease` (number from 0 to 1) are required. A ratio is an unordered conflicting-pair count divided by `n * (n-1) / 2`, not a percentage. Equality with a threshold passes; either strict excess blocks. UNKNOWN takes precedence over any apparent regression. A transport failure is preserved in a sample and can never produce PASS. JSON parsing and command-line failures also exit 2. A report-file write failure exits 2 rather than leaving a successful CI status.

For a no-regression policy use:

```json
{ "thresholds": { "maxConflictPairIncrease": 0, "maxConflictRatioIncrease": 0 }, "maxLedgerDrift": 10 }
```

## Model and evidence

Each call is simulated **independently** against existing state, using the same source sequence, and is not committed by capture. Repeated calls do not advance each other's counters. Samples are interleaved baseline/candidate to reduce drift. RPC does not offer an atomic historical snapshot for these calls; `maxLedgerDrift` bounds ledger spread, not state equivalence. Do not mutate the contracts while capturing, and initialize corresponding state equivalently.

The same source/sequence is intentional for independent simulation only: these envelopes are not a concurrently executable transaction batch. Source-account sequence/fee processing, authorization and other protocol scheduling constraints outside the returned Soroban footprint are not modeled. Actual submissions need valid account sequences (or appropriate independent sources).

The analyzer decodes `SorobanTransactionData` and uses the complete canonical XDR encoding of each `LedgerKey` as its identity, including key type, contract address and durability. Within each deployment:

- read/read sharing never conflicts;
- read/write or write/write sharing conflicts;
- disjoint keys never conflict;
- duplicate keys and multiple shared keys do not double-count a pair;
- a key listed as both read-only and read-write is treated as a write.

A workload of `n` calls has `n(n-1)/2` possible unordered pairs. The matrix uses `X` for conflict, `.` for no conflict and `-` for self; row numbers map to directly printed call IDs. No color is required. Hot keys include exact key XDR and the reader/writer call IDs in JSON. Contract code/instance entries returned by RPC are included, not silently removed.

The report lists only RPC-returned estimates: instructions, disk-read bytes and write bytes decoded from transaction-data XDR, plus the minimum resource fee in stroops. Deltas are candidate minus baseline. Resource and fee deltas sum **independent simulation estimates**, not the cost of executing a concurrent batch. The minimum resource fee is not the final total transaction fee; it excludes the separately configured inclusion bid and is not an actual amount charged.

Evidence preserves unsigned request transaction XDR, raw SDK RPC response fields (including returned XDR), call IDs, contract IDs, timestamps, endpoint, network passphrase/protocol and manifest. Replay validates request invocations against the manifest, source/sequence consistency, return-value parity, complete sample coverage, ledger drift and required simulation fields. Failed simulations or restoration preambles yield UNKNOWN.

**Trust boundary:** RPC simulations are not signed network attestations. Offline replay checks internal consistency; it cannot prove that arbitrary supplied JSON came from a genuine RPC or prove general semantic equivalence of arbitrary contracts. Checksums detect accidental changes, not adversarial forgeries. Live deployment/parity receipts provide independently queryable transaction hashes. Testnet can reset, RPC transaction history expires, persistent entries can archive, and stored captures will eventually be historical rather than freshly reproducible against the same IDs. A fresh live run deploys new contracts instead of assuming old IDs still work.

Historical transaction metadata returned by RPC can differ in the host diagnostic `core_metrics/invoke_time_nsecs` even when envelope, result, ledger changes and return values match. This was observed in a live re-check. `verify:live` normalizes only that exact diagnostic's `u64` data when it has diagnostic event type and no contract ID; every other metadata field remains compared. Tests reject changes to other diagnostics, contract-emitted lookalikes, state changes, return values, envelopes and transaction hashes. Original raw receipts are never rewritten, and host timing diagnostics are not used as performance metrics.

## Original counter contracts

Both expose `increment(user: u32) -> u64` and `get(user: u32) -> u64`. Missing users read as zero without creating storage; counters saturate at `u64::MAX` rather than wrapping. The baseline stores one persistent map; the candidate stores a persistent entry per user. The public counter behavior is identical for the tested equivalent initial states. These unauthenticated demonstration counters are deliberately not a production authorization example. Read-only calls may see a missing entry as a zero without creating it.

Distinct users share the baseline map; same-user calls still contend in the candidate. The layouts also have different resource-growth characteristics; the bounded parity tests do not claim identical failure behavior at storage or resource exhaustion. The live workload contains two writes to user 1, one write to user 2, and a read for each. Expected baseline contention is 9/10 pairs; candidate is 4/10. The read/read pair never conflicts. Reversing the actual evidence demonstrates a 5-pair regression and BLOCKED.

```sh
cargo test --locked --manifest-path contracts/Cargo.toml
cargo build --locked --manifest-path contracts/Cargo.toml --target wasm32v1-none --release
npm run check
npm run verify:evidence         # offline: checksums, receipt hashes/XDR and parity
npm run verify:live             # re-query the 20 receipt hashes on testnet
npm run verify:fresh            # isolated source copy, npm ci, checks, demo, Rust builds
```

## Verification and release evidence

See [docs/STATUS.md](docs/STATUS.md) for the original counter acceptance checkpoint and [the token case study](docs/TOKEN_CASE_STUDY.md#verification-checkpoint) for the latest verification. The original evidence directory contains deployment IDs, upload/deployment/counter transaction hashes, raw receipts, eight live stateful parity steps, raw simulation captures, a reversed comparison and checksums. Synthetic evidence exists only in unit-test helpers and is never represented as live network evidence.

The token case study is committed and public in [`40dac6a`](https://github.com/agenticbernie/ParallelScope/commit/40dac6a2074e2c91909e8e281de25931486a80fc). Fresh-clone verification from the public GitHub repository at that commit passed on 2027-01-01: `npm ci`, `npm run check` (build, strict typecheck and **38/38 tests**), `npm run verify:evidence` and `npm run verify:token`. This was a literal `git clone`, separate from the earlier source-copy validation.

## Author

ParallelScope is authored by **Bernie Nguyen**, Founder & Lead of **HackOn Team**.

![HackOn Team logo](hackonteam-logo.png)

## License and AI contribution

Original source, contracts, tests and documentation are MIT licensed; see [LICENSE](LICENSE). Stellar SDK dependencies retain their upstream licenses (JavaScript SDK Apache-2.0; Rust `soroban-sdk` Apache-2.0 and transitive licenses as recorded by their packages). No third-party contract source is included.

Claude assisted with implementation, tests, evidence collection and documentation under the user's direction. Testnet results are actual recorded network responses, not generated examples. Human review is still required before publishing or using this tool to gate production changes.
