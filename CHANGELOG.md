# Changelog

## 0.1.0 — work in progress (2026-12-08)

- Audited an empty starting workspace; created the npm-workspace foundation, supplied Firebase browser configuration, responsive personal UI and deny-by-default Firebase rules.
- Added Firebase authentication interfaces, server token verification, one-time wallet ownership challenges, advisory device activity and session revocation.
- Added payment requests/QR, idempotent native-ETH drafts, risk rules, gas estimates, explicit signing-attempt locks, public-hash recovery, runtime-code pinning and server-only receipt confirmation.
- Added a default-off experimental event scanner with Firestore checkpoints, fenced leases, exact-match lost-hash recovery and bounded reorg handling; it is not production-ready.
- Added locally tested payment processor, fixed-supply test token, escrow, splitter, refund and merchant-registry contracts, plus an explicitly gated Sepolia deployment script.
- Added local unit, Firebase emulator, contract and browser tests, including a local EVM payment and simulated reorg. No live deployment, live wallet payment or independent audit has taken place.
- Added a role-restricted, audited reconciliation report and non-financial investigation markers with recent-auth, idempotency, a per-case cap and atomic audit entries. No approval, resolution, notification or unlock action is available.
- Made the scanner retry without rollback when a required historical anchor cannot be read or has a malformed hash, and made final-receipt verification fail closed on missing RPC data unless a different canonical block is observed. Added local RPC-fault and legacy-height regressions. Stored statuses can still be stale, and block journals grow without retention.
- Clarified that progress-marker retry keys are held only while the case component stays mounted; after navigation or reload, inspect the bounded activity before recording again.
- Upgraded React Router and pinned several patched transitive dependency lines; unresolved high-severity audit findings remain and block release.
- Added operational documentation and a production block on new signing. Merchant workflows, advanced-payment integration, risk decisions, comprehensive reconciliation, AI and notifications remain unfinished.
