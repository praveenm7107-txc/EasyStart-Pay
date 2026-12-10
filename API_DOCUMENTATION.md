# API documentation

Base path: `/api/v1`. Responses use `{ success: true, data: ... }` or `{ success: false, error: { code, message, details? } }`. JSON request bodies are limited to 32 KB. Protected routes require `Authorization: Bearer <Firebase ID token>`; if enabled, they also require `X-Firebase-AppCheck`. The server verifies the token and revocation, determines roles from claims and checks ownership. Public config indicates configuration only, not availability or health of an external dependency.

| Method and path | Authentication | Current behavior |
|---|---|---|
| `GET /health`, `GET /config` | Public | Limited service/configuration status; no secret values. |
| `GET /admin/reconciliation` | Required + `finance`, `security` or `super_admin` claim | Audited, `no-store`, read-only latest risk alerts, unresolved chain observations, request conflicts and indexer checkpoints; bounded to 50 per queue and 10 streams with limit indicators. |
| `GET /admin/reconciliation/:kind/:id/events` | Same staff roles | Audited, `no-store` latest 20 investigation markers for a risk, observation or conflict case, with target version, open flag, count and truncation indicator. |
| `POST /admin/reconciliation/:kind/:id/events` | Same staff roles, authentication within five minutes + `Idempotency-Key` UUID | Atomically append one fixed progress marker and its audit entry. A case has at most 100 markers. Returns 201 for a new marker, 200 for an identical replay, 409 for reuse with different details or a changed/full case. Does not alter a payment, alert or request. |
| `GET /auth/me`, `GET /users/me` | Required | Verified identity/roles; minimal server profile. |
| `POST /auth/sessions`, `GET /auth/sessions` | Required | Record/list advisory browser activity using a UUID device ID. |
| `POST /auth/revoke-sessions` | Required + recent authentication | Revoke all Firebase refresh sessions and record an audit action. |
| `GET /wallets` | Required | List up to 30 owner wallets. |
| `POST /wallets/challenge` | Required | Body: `address`, `chainId`; creates a five-minute one-use message. |
| `POST /wallets/verify` | Required | Body: `challengeId`, `signature`; verifies EVM message ownership and claims the mapping. |
| `POST /wallets/:id/primary`, `GET /wallets/:id/balance` | Required | Owner-only primary selection and RPC balance read. |
| `GET /dashboard`, `GET /transactions`, `GET /transactions/:id` | Required | Owner/participant-scoped real data; transaction list supports `limit` and `cursor`. Dashboard metrics are capped at 1,000 monthly rows. |
| `GET /payment-links` | Required | Owner's latest 100 payment requests. |
| `POST /payment-links` | Required + `Idempotency-Key` UUID | Create request using optional integer `amountBaseUnits`, `description`, `expiresInHours`; requires a verified primary wallet. |
| `POST /payment-links/:id/cancel` | Required | Owner-only; rejects a request with an active payment lock. |
| `GET /qr/:id` | Public bearer-like request ID | Limited request details, `Cache-Control: no-store`; unavailable for expired, closed or locked requests. |
| `POST /payments/drafts` | Required + `Idempotency-Key` UUID | Validated native-ETH draft, verified sender and risk check; experimental feature must be enabled in non-production with required contract configuration. |
| `GET /payments/:id` | Required | Sender-only intent and recovery state. |
| `GET /payments/:id/quote` | Required | Gas/fee estimate after current contract and code-hash checks. |
| `POST /payments/:id/begin-signing` | Required | Atomically claims the one signing attempt before the wallet is invoked. A lost response may require reconciliation; it is not safe to retry the wallet automatically. |
| `POST /payments/:id/submit` | Required | Body: public `transactionHash`; server checks the chain transaction against the draft and associates it once. A submitted hash is not confirmation. Existing hashes may be recovered even while new signing is disabled. |
| `POST /payments/:id/verify` | Required | Rechecks chain transaction, canonical receipt, contract code and event; only the server can mark it confirmed after the configured depth. A missing receipt, transaction or block alone is not treated as proof of a reorg; unavailable prior data can return 503 without changing stored state. |
| `POST /payments/:id/cancel` | Required | Cancels an unsubmitted pre-signing draft; does not release an associated request lock. |

Draft body fields: `senderWalletId`, `recipient`, `amountBaseUnits`, `chainId` (11155111), `tokenAddress` (currently `null`), `description`, and optional `paymentRequestId`. Unknown fields, including a client-supplied status, are rejected. Idempotency keys are UUIDs, scoped to the authenticated owner and operation. Same key and same payload returns the original resource; a different payload returns 409.

For investigation markers, `kind` is `risk`, `observation` or `conflict`; `id` is the identifier in the staff report. The strict JSON body accepts only `action`: `investigation_started`, `evidence_requested`, `escalated` or `waiting_for_chain`. These are records of external work, **not** automated requests, notifications, approvals or resolutions. No free text or financial mutation is accepted. The actor is taken from the verified token; the key is scoped to that actor and an exact replay returns the original marker. The browser retains a retry key only while the case component remains mounted; navigation, reload or removal from the list discards it. If a response was uncertain, inspect activity before recording again and escalate if the bounded history is insufficient; a new key can create a duplicate marker. A marker includes the target document's version when recorded; if it differs from the current version the UI warns that the item changed. A changed/closed target cannot receive a new marker. Successful activity reads are audited; the marker, its per-case counter and its audit entry commit in one Firestore transaction. These records are append-only through this API, not tamper-proof against privileged database administrators.

Typical errors include 400 validation/mismatch, 401 authentication, 403 insufficient verification/permission or `RECENT_AUTH_REQUIRED`, 404 not found or not owned, 409 conflict/locked/full case, 410 closed request, 429 rate limiting and 503 unavailable/unconfigured service. High-risk drafts remain in `risk_check` because there is no review resolution endpoint. A default-off internal event-scanner prototype runs only in non-production and has no public control API; it cannot safely resolve all conflicts. There are no risk-decision, request-unlock, webhook, notification, merchant, advanced-payment or AI APIs.
