# ParallelScope acceptance checklist

Functional v0.1.0 candidate implemented and genuinely testnet-verified. All final checks below pass. The literal fresh-Git-clone acceptance item remains unverified and is explicitly blocked, not silently replaced by source-copy validation.

## VERIFIED
- [x] Two original Rust/Soroban contracts with identical `increment(u32) -> u64` / `get(u32) -> u64` behavior: shared persistent map versus per-user persistent entries.
- [x] Three Rust tests cover parity from empty equivalent state, same/distinct users, missing reads without storage creation, and saturating overflow in both layouts.
- [x] Plain Cargo release builds use official `soroban-sdk` 25.3.2. Actual protocol-30 testnet deployment and execution prove compatibility.
- [x] Official Stellar JS SDK 17.5.0 captures unsigned request XDR, raw simulation responses and network/call provenance. Both library-driven demo and compiled CLI live capture succeeded.
- [x] Exact footprint rules, pairs, ratios, hot keys, resource/fee estimates, deltas, ASCII matrices, JSON reports and offline replay are implemented.
- [x] Strict configured thresholds produce PASS/BLOCKED; missing, failed, malformed or inconsistent evidence produces UNKNOWN. CLI exit codes are tested as 0/1/2.
- [x] Testnet proof completed at approximately 16:03 ICT, before the 16:15 milestone: 20 successful upload/deploy/parity transactions, 8 stateful parity steps, 10 raw simulation responses per capture. Forward: 9/10 → 4/10 pairs, PASS. Reverse of actual captures: +5 pairs, BLOCKED.
- [x] Offline receipt verifier checks 11 file hashes, all 20 envelope transaction hashes and successful result XDR, return values against transaction metadata, uploaded Wasm hashes, deployment addresses, parity method/user/contract bindings, and saved reports against replay.
- [x] A fresh live re-query matched all 20 receipt hashes, ledgers, envelopes, results and metadata apart from the host diagnostic `core_metrics/invoke_time_nsecs` (18 timing values varied). The initial byte-for-byte metadata assumption failed; the cause was isolated, raw evidence was preserved, and three new regression tests permit only that exact host-only timing field to vary. Changed ledger effects, return values, hashes, envelopes and other diagnostics still fail. Re-check log: `docs/verification/live-recheck-2027-01-01T09-24-11-789Z.json`.
- [x] A floating-point ratio-boundary bug, raw-footprint deployment mismatch, terminal-control output, malformed optional RPC XDR, contradictory fee metadata, ambiguous/inconsistent timestamps and unreadable durability labels have regression tests.
- [x] Writer-indexed analysis matches an independent naive oracle on 300 deterministic mixed workloads. Measured read-heavy local microbenchmark improved approximately 20.7×; no network-speed/TPS claim. See `docs/PERFORMANCE.md`.
- [x] README documents setup, one-command offline/live demos, CI codes, assumptions, limitations, licenses and AI contribution. Nothing pushed, published or submitted; no mainnet or persistent secret identities used.

## Final checks — VERIFIED

Final frozen-source clean run completed **2027-01-01 16:30:19 ICT**, before the 22:15 stop time.

| Check | Result |
| --- | --- |
| Fresh isolated source: `npm ci` | PASS; no project configuration or dependency/build directories copied |
| `npm run check` (build, strict typecheck, full tests) | **31 passed, 0 failed** |
| `cargo test --locked --manifest-path contracts/Cargo.toml` | **3 passed, 0 failed**; no ignored tests |
| Release Wasm build from clean source | PASS; both artifact hashes exactly match the actual testnet uploads |
| Offline one-command demo | PASS; baseline 9/10, candidate 4/10 |
| Offline receipt/evidence verification | PASS; 11 checksums, 20 receipt hashes/results/metadata, parity, forward/reverse and compiled-CLI captures |
| Compiled CLI on genuine forward/reverse evidence | PASS exit 0; BLOCKED exit 1; missing-input UNKNOWN exit 2 |
| Fresh live re-query of every recorded transaction | PASS; only explicitly handled host wall-clock diagnostics varied |
| `npm audit` | **0 vulnerabilities** |
| Deliverable Stellar-secret-seed scan | PASS; no saved seed detected |

Reproducibility log: `docs/verification/fresh-2027-01-01T09-30-19-922Z.txt`.
CLI exit proof: `docs/verification/cli-exits.txt`.
Live re-query proof: `docs/verification/live-recheck-2027-01-01T09-24-11-789Z.json`.
Temporary source copies and superseded verification logs were removed after successful checks; the final log and original network evidence remain.

## TODO
- No known implementation item remains. The literal Git-clone proof below is still an acceptance qualification; it is not marked complete.

## BLOCKED / qualifications
- Literal `git clone` verification is not available: the supplied workspace is not a Git repository, and no committed Git source repository (local or remote) was supplied. No commit or push was requested. Fresh isolated source-copy verification is distinct from this requirement and is not represented as an actual clone.
- Downloaded Stellar CLI execution was denied by auto mode. No bypass attempted. SDK 28/30 require CLI spec shaking; setting only a build environment version is not a valid build method. Those preliminary artifacts were rejected. Final pinned SDK 25.3.2 builds with plain Cargo and was genuinely deployed successfully, so CLI installation is no longer a product blocker.

## Testnet deployment evidence

Full records: `evidence/testnet-2027-01-01/`.

**Baseline contract**

`CCNYW3DOENPTF4WRUGAFUKOQ74LZSPUDFYG4XDCNQIECCCPU7SF5DEMN`

- Upload: `b6a150974557831e88166545f21100b1d2353e1d1e24c688152f4e002bd64a5a`
- Deploy: `06749195d2039e52c5de1033836ee4fadb73022f142022aeb69adb7ed059087b`
- Wasm SHA-256: `15cb0cc21b89ec625088b5b805e73d85b8f2ee4169b4e39e512dd944b9aaf2e5`

**Candidate contract**

`CAO37KK6XONY5XJ4EZCOMUG3RNIAR7QFAAX3VYHZGSUUHDLZKJDUBEMP`

- Upload: `f625d68d6ee0511e6c629cf4ac2b23ac4c764b13fea815a2152985a300926005`
- Deploy: `32e3558e5e1d9672e6c71262b760e8e75dca99df8411cf44690a3428212b7e7c`
- Wasm SHA-256: `9874b9835c34fa6a0c0af635364b460e3a59591494e98ad0e0098059d2e61e36`

The initial capture used ledger 6554109 for every simulation. The independently executed compiled CLI capture used ledgers 6554139–6554140 and obtained the same conflict and resource/fee deltas. Raw simulations and transaction receipts are unchanged; derived report durability labels were corrected from serialized enum text to `persistent`, then checksums and independent replay were reverified.

Network reset/retention, arbitrary RPC trust, non-atomic capture snapshots, supported scalar argument types and the distinction between declared footprints and validator scheduling remain documented limitations, not claims of proof beyond the measured workload.
