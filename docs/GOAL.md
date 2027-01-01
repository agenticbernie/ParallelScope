GOAL: Ship ParallelScope v0.1.0 for Stellar Hacks: Full Orbit today. Complete a reproducible, testnet-verified CLI that detects storage-contention regressions between smart-contract versions. No web UI, desktop app, SaaS, AI agents, or unnecessary features.

PRODUCT
Target: Soroban developers reviewing contract changes. Input: a workload manifest with baseline/candidate contract IDs, testnet, identical corresponding calls and arguments, and explicit regression thresholds. Output: terminal heatmap, conflict metrics, shared ledger keys, resource/fee estimates when available, PASS/BLOCKED/UNKNOWN, and machine-readable evidence with documented CI exit codes.

IMPLEMENT
1. Create two original small Rust/Soroban testnet contracts with identical public counter-by-user semantics. Baseline stores one shared map; candidate stores separate persistent entries. Verify equivalent behavior from equivalent initial state. Include same-user contention and distinct-user cases.
2. Build a TypeScript/Node CLI using official Stellar JS SDK. Capture live RPC simulateTransaction results, preserve raw XDR and provenance (network, ledger, contract ID, method, args). Decode read-only/read-write ledger footprints; a pair conflicts iff they share a key and at least one writes. Read/read never conflicts. Compare corresponding workload calls, not raw contract IDs across deployments.
3. Report exact conflict pairs, count, ratio, hot keys, baseline/candidate deltas, and only resource/fee metrics actually returned. Add concise terminal matrix and JSON report. No invented TPS, performance, or unsupported metrics. This estimates declared contract-footprint contention, not actual validator scheduling.
4. Implement deterministic regression policy and exit codes. Missing, inconsistent or failed simulations => UNKNOWN, never PASS. Exceeding configured thresholds => BLOCKED. Include offline replay of captured evidence and live testnet demo.
5. Verify with unit tests for read/read, read/write, write/write, disjoint, duplicate keys, same-user, malformed evidence, RPC failure, and regression thresholds. Verify contract parity and a fresh clone/run workflow. Record real testnet deployment IDs and transaction hashes. README must explain setup, one-command demo, assumptions, limitations, evidence, licenses and AI contribution.

EXECUTION
Use the smallest viable implementation, official SDK/docs, minimal deps. Keep a concise TODO/VERIFIED/BLOCKED checklist. Solve blockers before optional polish. Do not stop at scaffolding, planning, or partial success. Run targeted checks as work progresses, then full final checks. Do not repeatedly run entire CI.

QUALITY LAWS
- Remove unnecessary complexity aggressively (target 50% where feasible), preserving required behavior and tests.
- Seek substantial speedups on measured bottlenecks; 100x is an aspiration, never fabricate metrics or sacrifice correctness.
- Convert every discovered bug into a regression test.
- Identify implicit invariants and prove them with tests or find counterexamples.
- Repeatedly challenge the best verified version: weakness → root cause → experiment → fix → verify. Stop only at acceptance, real external blocker, or deadline. Do not silently weaken assertions.

TIMEBOX (ICT, UTC+7)
16:15: live testnet proof-of-concept or report concrete blocker immediately.
19:00: core analyzer and policy working.
21:00: feature freeze; focus tests, evidence, documentation.
22:15: final reproducible candidate ready for review; target submission before 23:00. Official deadline 00:00 on Jan 2.

AUTHORITY & SAFETY
Use only fresh, isolated Stellar testnet identities and minimal faucet funds; no mainnet, real funds, spending, secrets in repo/logs, third-party changes, destructive resets, or unsolicited publishing. Build all entry-specific code now. Preserve original work and license attribution. Prepare the public-repo-ready deliverable but do not push or submit without my instruction.

DONE only when functional CLI, genuine testnet evidence, equivalent contract behavior, verified conflict rules, fail-closed CI verdicts, and reproducible README are complete. Report exact passed/failed checks, remaining limitations, contract IDs and tx hashes. Keep logs and commentary concise. Begin implementation immediately.
