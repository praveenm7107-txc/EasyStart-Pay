# Firestore data model — implemented collections

Cloud Firestore is schemaless and does not accept SQL schema files. Collections and documents are created by the API when real records are written. The collection model below documents the application data; deploy the security rules and composite indexes with the Firebase CLI:

```sh
firebase login
firebase deploy --only firestore:rules,firestore:indexes --project YOUR_FIREBASE_PROJECT_ID
```

Create the Firestore database in the Firebase Console first if the project does not have one. The rules are deny-by-default for direct client access; the Node.js API uses the Admin SDK and must enforce authorization itself. Do not seed fake payment, wallet, or transaction records.

All collections below are server-owned. `firebase/firestore.rules` currently denies every direct client read/write, including for authenticated users; the Admin SDK bypasses rules, so API authorization is mandatory. Strings for money are unsigned integer base units, never floating-point numbers. Timestamps currently use UTC ISO-8601 strings unless otherwise noted.

| Collection | Key / important fields | Access and purpose |
|---|---|---|
| `users` | Firebase UID; `uid`, `email`, `createdAt`, `updatedAt` | Minimal profile, created by authenticated `GET /users/me`. |
| `wallets` | UID hash + chain + address; `uid`, `address`, `chainId`, `verifiedAt`, `isPrimary` | Verified wallet association; scoped to owner. Max 30 per account. |
| `walletOwners` | chain ID + lower-case address; `uid`, `address`, `chainId` | Enforces a single account owner per chain/address. |
| `walletChallenges` | UUID; `uid`, `address`, `chainId`, `message`, `issuedAt`, `expiresAt`, `used`, `usedAt` | One-time ownership challenge; a signature is verified but not stored. Expired documents are not yet automatically purged. |
| `paymentRequests` | 24-character random ID; `ownerUid`, `walletAddress`, `chainId`, optional `amountBaseUnits`, `description`, `status`, `expiresAt`, `activePaymentId`, paid/cancel metadata | Owner can list/cancel; a limited public view is available to a holder of the ID. Active requests remain locked for reconciliation. |
| `transactions` | UUID; `ownerUid`, `participantUids`, sender/recipient, `amountBaseUnits`, `chainId`, `tokenAddress`, `status`, `reference`, `deadline`, `processorAddress`, `processorCodeHash`, `risk`, `transactionHash`, receipt/confirmation fields including `receiptBlockNumber` and `receiptBlockHash`, history | Owner manages drafts; participants can read scoped transaction summaries. Drafts are sender-only until hash submission. `signing` means an attempt started, not payment success. A stored confirmation is a last observation, not a real-time finality guarantee. |
| `transactionHashes` | chain ID + lower-case transaction hash; `paymentId`, `chainId`, `transactionHash`, `createdAt` | Uniqueness guard when recording a public hash. |
| `chainEvents` | chain ID + transaction hash + log index; `paymentId`, `blockHash`, `state`, `processedAt`, optional `orphanedAt` | Receipt-verifier idempotency/audit for verified hashes. |
| `chainIndexerStates` | chain + processor address; start/next block, configuration fingerprint, 65 recent anchors, lease owner/epoch/expiry, halted state | Persistent cursor and fenced lease for the default-off experimental scanner. |
| `chainIndexerBlocks` | stream + block; `blockHash`, `state`, payment and observation IDs | Per-block journal for retry and shallow reorg repair; no retention policy implemented. |
| `chainObservations` | stream + block hash + transaction hash + log index; canonical flag, outcome, optional `paymentId` | Indexed public contract events; unmatched/conflicting/risk-held outcomes need manual review. |
| `reconciliationAlerts` | `request_` + payment UUID; request/payment IDs, reason, state, timestamp | Request-state conflict flags visible in the bounded staff report; no resolution workflow exists yet. |
| `reconciliationReviewEvents` | Hash of verified actor + operation + UUID; hashed case key, case kind, fixed progress action, actor UID, target update version, timestamp | Application-append-only, non-financial progress markers; role/fresh-auth checked, idempotent and atomically audited. No free text, decisions or notifications. Latest 20 are returned. |
| `reconciliationReviewCases` | Hash of case kind + ID; `count`, `updatedAt` | Transactionally enforces a maximum of 100 progress markers per case; not an alert or payment status. |
| `idempotencyKeys` | hash of owner/scope/key; `ownerUid`, `scope`, `payloadHash`, `resourceId`, `createdAt` | Ensures replay with the same UUID returns the same draft/request; conflicting payloads fail. No TTL cleanup implemented. |
| `fraudAlerts` | payment UUID; owner/payment IDs, rule score/category/reasons, `needs_review`, `createdAt` | Explainable rule alerts visible in the staff report. No approval or decision workflow is implemented. |
| `deviceSessions` | hash of UID + browser device UUID; `uid`, `deviceId`, `userAgent`, `lastSeenAt` | Advisory browser activity, not authoritative session history or an authentication factor. |
| `auditLogs` | generated ID; `actorUid`, `action`, optional hashed case key/event ID, `state`, timestamps | Records all-session revocation, staff report/activity reads and investigation markers; comprehensive financial/admin audit logging and tamper-resistant storage are not yet implemented. |

Rules are deny-by-default; Storage uploads are disabled. Declared composite indexes are in `firebase/firestore.indexes.json`. The emulator does not prove that production indexes are complete; deploy and verify them against actual query plans before staging. Define retention, TTLs, backups, access controls, data-deletion policy and PII handling before deployment. Never store private keys, seed phrases, Firebase tokens or secret provider credentials in these collections.
