# EasyStart Pay

EasyStart Pay is an **in-progress, testnet-only** payment workspace. The repository contains a responsive React application, a Node/Express API, Firebase integration boundaries, and separately tested Solidity contracts. It is **not production-ready** and must not be used for real money.

## What works locally

- Responsive personal dashboard, wallet and transaction views; light/dark theme; sign-in and account-management interfaces.
- Firebase identity integration and server-side ID-token verification; cryptographic wallet-ownership challenges.
- Payment requests and QR validation, native-ETH drafts, idempotency, explicit signing-attempt locking and transaction-hash recovery.
- Server receipt, event, confirmation-depth, canonical-block and pinned-runtime-bytecode checks. An opt-in experimental event scanner can recover some lost hashes; local EVM + Firebase-emulator tests exercise recovery and reorganizations.
- A bounded reconciliation report and non-financial investigation markers, restricted by server-verified finance/security/super-admin claims and audited on access and recording.
- Six Solidity contracts with local tests for payments, escrow, splitting, refunds, a demonstration token and merchant registration. The advanced contracts are **not connected to the application**.

**Important:** the live Firebase Admin service, thirdweb wallet setup, RPC and deployed contracts have not been configured or verified. No contract has been deployed. Sending is disabled by default and is blocked whenever `NODE_ENV=production`; the opt-in is for controlled non-production tests only. The event scanner is incomplete, disabled by default and blocked in production. The staff view can record investigation progress, but cannot approve or resolve alerts, unlock requests, notify anyone or change a payment. Comprehensive reconciliation, merchant workflows, advanced payments, AI, notifications and an independent security audit remain unfinished. A dependency audit also reports unresolved high-severity findings; see [SECURITY.md](SECURITY.md) and [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

## Requirements

- Node.js **22.18 or newer** (Hardhat 3 requires Node 22); npm 10 or newer.
- Java 21 and the Firebase CLI packages in the lockfile for local Firebase emulators.
- A modern browser. Camera QR scanning depends on browser `BarcodeDetector` and camera permission; link pasting is the fallback.

## Run the local workspace

```sh
npm install
cp .env.example .env
npm run dev
```

Open the Vite URL printed by the command (normally port 5173). The web server proxies `/api` to port 4000; the browser never calls a localhost API directly. The supplied Firebase web app configuration is included as public defaults. A blank server configuration intentionally gives a limited preview: protected account data is unavailable, balances are not fabricated, and payment sending is off.

Both the API and Vite load the root `.env`. Environment variables already supplied by the process take precedence. The `VITE_` variables are public and are embedded in the browser bundle; **never put secrets in them**. Keep Firebase Admin credentials, signing keys, RPC secrets and provider keys outside the repository. A functioning live account/wallet needs the authorized Firebase and thirdweb setup described in [DEPLOYMENT.md](DEPLOYMENT.md).

## Common commands

```sh
npm run typecheck             # shared, API, web and contract TypeScript
npm run lint
npm test                      # emulator tests are skipped if emulator variables are absent
npm run contracts:test        # local EVM tests; API/EVM integration requires Firebase emulators
npm run build                 # production web/API build, not deployment
npm run test:e2e -- --workers=1
```

See [TESTING.md](TESTING.md) for reproducible emulator and browser-test commands, what is mocked, and the limits of the tests. For a built preview run the API and Vite preview together, or use `npm run dev`. This repository does not contain usable deployment keys or addresses.

## Project layout

| Path | Purpose |
|---|---|
| `apps/web` | React, TypeScript, Tailwind, Router, Query, forms and thirdweb client |
| `apps/api` | Express API, Firebase Admin boundaries, risk rules and receipt verification |
| `shared` | Shared validation, types and status model |
| `contracts` | Solidity, OpenZeppelin, Hardhat 3, deploy script and local tests |
| `firebase` | Deny-by-default Firestore/Storage rules and indexes |
| `tests` | Unit, emulator, permission and browser tests |
| `docs` | Reserved for additional feature and operations guides |

Read [docs/EVENT_RECOVERY.md](docs/EVENT_RECOVERY.md), [ARCHITECTURE.md](ARCHITECTURE.md), [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), [API_DOCUMENTATION.md](API_DOCUMENTATION.md), [SMART_CONTRACT_DOCUMENTATION.md](SMART_CONTRACT_DOCUMENTATION.md), [SECURITY.md](SECURITY.md), and [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) before changing financial functionality.
