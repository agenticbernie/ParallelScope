# Token supply dependency case study

## Why a Soroban reviewer might care

[OpenZeppelin's Total Supply documentation](https://docs.openzeppelin.com/stellar-contracts/tokens/fungible/fungible#total-supply) explains that the optional global supply counter has a storage-contention cost: mint and burn update the same entry. Its documented design puts supply in a separate persistent entry so plain transfers need not depend on it.

This is **an original, deliberately small teaching model**, not OpenZeppelin code, a bug report about its implementation, a SEP-41 implementation, an audited token, or evidence of external adoption. It uses unauthenticated `u32` user IDs and `u64` amounts; do not use it as real currency. OpenZeppelin's actual library has a substantially richer interface and security model. The market-fit evidence here is a concrete code-review use case grounded in a published engineering rationale—not customer interviews or product-market-fit proof.

Two builds share `contracts/token-model.rs`. Both keep per-user persistent balances and a separate persistent supply key. The baseline enables one extra `read_supply` in `transfer`; the candidate removes **only that read**. Mint, burn, transfer, balance and total-supply logic otherwise share the same source. Mint and burn still update supply in both versions.

## Genuine testnet experiment

Completed on 2027-01-01 using a fresh isolated testnet identity. Existing counter contracts and their evidence were not changed. Six users start with balances `[100, 50, 80, 40, 10, 20]`, totaling 300.

The same five calls were independently simulated on both deployments from corresponding state:

| ID | Call |
| --- | --- |
| T1 | `transfer(1, 2, 5)` |
| T2 | `transfer(3, 4, 7)` |
| M | `mint(5, 11)` |
| B | `burn(6, 3)` |
| S | `total_supply()` |

Both forward **and reverse** comparisons were freshly captured through the existing compiled CLI, not manufactured simulation responses. The independent simulation window is not a sequentially executed batch: `total_supply()` returns 300 in this capture. The subsequent committed sequence ends at 308.

### Measured declared-footprint matrix

`X` means a shared key with at least one writer; `.` means no conflict; `-` is self. No color is required.

```text
       Baseline            Candidate
       T1 T2 M B S         T1 T2 M B S
  T1    -  . X X .          -  . . . .
  T2    .  - X X .          .  - . . .
   M    X  X - X X          .  . - X X
   B    X  X X - X          .  . X - X
   S    .  . X X -          .  . X X -
```

| Measured result | Baseline | Candidate |
| --- | ---: | ---: |
| Conflicting unordered pairs | 7/10 | 3/10 |
| Conflict ratio | 70% | 30% |
| Pairs involving the hot supply key | 7 | 3 |
| Sum of RPC instruction-budget estimates | 2,704,567 | 2,591,244 |
| Sum of RPC minimum resource-fee estimates (stroops) | 44,160 | 43,794 |

Four specific edges disappear: T1–M, T1–B, T2–M and T2–B. The supply key is read-only in baseline transfers and absent from candidate transfer footprints; local balance write sets remain identical. T1 and T2 never conflict merely because both read supply. Mint/burn and supply-reader conflicts remain.

With both regression-increase thresholds set to zero, forward is **PASS / exit 0**; reverse is **BLOCKED / exit 1**, with four additional pairs. A shared-account control (`transfer(1,2,5)` with `mint(1,11)`) remains **1/1 conflicting pairs in both versions**: removing supply access cannot remove genuine balance conflicts. Insufficient transfer/burn inputs produced four genuine RPC host errors and **UNKNOWN / exit 2**, not PASS.

These are declared-footprint estimates, **not measured validator throughput, scheduling, transaction latency or a token-performance benchmark**. Fee figures are minimum resource estimates, not final charged fees. Five-call resource sums are independent simulations, not concurrent batch costs. The analysis keeps complete ledger keys per deployment; logical storage labels are used only in a separate assertion that the intended read is the sole local transfer-footprint difference.

## Equivalent state and conservation

The run committed **30 successful transactions**: four uploads/deployments, twelve seed mints, and fourteen subsequent calls. That is **13 equivalent committed calls per version**, including mint, burn, transfer, total-supply reads, self-transfer and zero transfer. Eight recorded state snapshots compare all six balances and supply on both deployments.

- Ordinary transfers preserve supply at 300.
- Mint adds 11; burn removes 3; supply becomes 308.
- Final balances on both: `[95, 55, 73, 47, 21, 17]`; their sum is 308.
- Self and zero transfers leave those values unchanged.
- Getters have no read-write footprint entries.

Rust tests additionally cover insufficient funds, underfunded self-transfer, checked overflow and unchanged state after rejected operations. Parity is for valid modeled state within resource/archival limits, not a claim of identical failures under every possible ledger condition.

## Verification checkpoint

The final full check passed: TypeScript build and strict typecheck, **38 Node tests**, **14 Rust tests**, the locked release Wasm workspace build, both original/token evidence verifiers, and `npm audit` with zero vulnerabilities. All four rebuilt Wasm hashes match their recorded deployments, including the unchanged original counter contracts. A deliverable scan found no valid Stellar secret seeds.

New token Rust sources pass `rustfmt --check`; pre-existing formatting differences in the original counter sources were left untouched. The case study is committed and public in [`40dac6a`](https://github.com/agenticbernie/ParallelScope/commit/40dac6a2074e2c91909e8e281de25931486a80fc). On 2027-01-01, a fresh `git clone` from the public GitHub repository at that commit passed `npm ci`, `npm run check` (build, strict typecheck and **38/38 tests**), `npm run verify:evidence` and `npm run verify:token`.

## Reproduce and inspect

After the main README setup:

```sh
npm run demo:token                   # offline replay of genuine capture
npm run verify:token                 # all checksums, receipts, calls and invariants
node dist/cli.js replay evidence/token-supply-2027-01-01/reversed.json
# Expected exit 1: BLOCKED, not a broken command.
npm run demo:token:live              # fresh identity, builds, deployments and raw captures
```

A fresh live run writes a new timestamped directory; an explicit output directory must not already exist:

```sh
npm run demo:token:live -- evidence/my-fresh-token-run
npm run verify:token -- evidence/my-fresh-token-run
```

Recorded evidence is separate at `evidence/token-supply-2027-01-01/`: 27 checksummed artifacts include raw receipts, both manifests/captures/reports, shared-account and invalid-input controls, eight raw state snapshots, parity records, final state and measured local timings. `verify:token` checks transaction hashes, successful result XDR, metadata-backed returns, invocation method/arguments/deployment bindings, conservation and exact footprint access changes. As with the original CLI, checksums and internal consistency are not signed RPC attestations. Testnet reset, TTL and RPC retention can make historical IDs unavailable; fresh runs deploy new instances.

Recorded local tool timings were 11.427 s forward capture and 9.561 s reverse capture, including CLI startup and RPC calls. Offline `analyzeEvidence` elapsed-time median was 50.915 ms over 20 samples after three warm-ups; that measurement excludes CLI startup and file reads. These describe this machine/run and are **not an optimization speedup comparison**. Raw timings are in `timings.json`; no TPS or adoption figures are claimed.

### Deployment IDs and hashes

Baseline: `CDG3HST2P2B35ZKWJ6FOYY3JXP2PKKOBRJWQAY7GNXSGNXBG6TB3VS5T`

Deploy transaction: `8ac7175ff2cd7d058b04baaa109a964a2700dea46da3d9d5c4db09be1596bf7e`

Candidate: `CB6DG475AM4VQB5J7QQB3E5NIMP5YRJMSC7GBQAKPC4HCOLHGF3L72D2`

Deploy transaction: `8bb436b6ac22dedc0625636cdee61f64e6770fd9473dcc9440fcf41d4ab90645`

All 30 transaction hashes and raw responses are in `transactions.json`; Wasm hashes and upload transaction hashes are in `deployments.json`. Original code is MIT licensed; the design rationale is attributed to OpenZeppelin rather than presented as their measured implementation. AI assistance follows the main README disclosure.

For narration and commands, see [the 90-second demo script](TOKEN_DEMO_90S.md).
