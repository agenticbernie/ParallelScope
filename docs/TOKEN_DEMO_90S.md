# Token case study: 90-second demo

This is a **90-second narrated replay**, not a promise to complete a fresh network deployment in 90 seconds. The recordings replay genuine saved Stellar testnet responses. Before recording, run `npm ci && npm run build` and `npm run verify:token`. A fresh network run is `npm run demo:token:live` and takes longer.

## 0:00–0:15 — The review problem

“Two token versions can return identical balances yet have different storage dependencies. OpenZeppelin documents why the shared total-supply counter matters. This is our original simplified model, not their implementation.”

Show `contracts/token-model.rs`, especially the baseline-only `supply-read` feature in `transfer`.

## 0:15–0:35 — Show the measured matrix

```sh
npm run demo:token
```

“Two disjoint transfers, a mint, a burn and a supply read. The baseline unnecessarily reads supply in transfers: seven conflicting pairs out of ten. Remove just that read: three out of ten. Four transfer-versus-mint/burn edges disappear; read/read sharing never conflicted.”

Point at the hot supply key and the before/after matrices. The compact version is in `docs/TOKEN_CASE_STUDY.md`.

## 0:35–0:55 — Make CI catch the regression

```sh
node dist/cli.js replay evidence/token-supply-2027-01-01/reversed.json
printf 'exit=%s (expected 1: BLOCKED)\n' "$?"
```

“Reverse the comparison, using another genuine live capture: BLOCKED, exit one. Both thresholds allow zero increase. A shared-balance control still conflicts in both versions; this is not a claim that every transfer can run in parallel.”

## 0:55–1:15 — Prove the same outcomes

```sh
npm run verify:token
```

“Thirty successful testnet transactions, thirteen matching committed calls per version, and eight state snapshots. Transfers preserve supply. Mint eleven, burn three: final supply 308, exactly the sum of the six balances. Self and zero transfers do not inflate it. Invalid host simulations yield UNKNOWN, never PASS.”

## 1:15–1:30 — State the boundary

“Full receipts, contract IDs, raw simulation XDR and checksums are separate from our original counter demo. One command repeats the experiment with fresh testnet deployments. This estimates declared footprint contention—not validator throughput, customer adoption or production token security.”

Finish on `evidence/token-supply-2027-01-01/deployments.json` and the cited OpenZeppelin documentation link in the case study.
