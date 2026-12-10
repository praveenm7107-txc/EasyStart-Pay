# Testing

Use Node 22.18+ and `npm install` first. Tests must not target real accounts, real assets or production databases. The current tests are useful regression checks, **not** a security audit or proof of live service readiness.

## Static checks and build

```sh
npm run typecheck       # includes contract TypeScript and compiles Solidity/type bindings
npm run lint
npm run build           # web/API build; no contract deployment
```

The production build currently warns about a large thirdweb-related JavaScript chunk and upstream Rollup annotations. On memory-constrained machines, stop emulators and other build servers before running it. In the 2 GB test sandbox, a 768 MB Node heap was insufficient; a 1024 MB heap succeeded when run separately (`NODE_OPTIONS=--max-old-space-size=1024 npm run build`). Actual requirements depend on the environment.

## Unit and Firebase emulator tests

In one terminal, start local Auth and Firestore emulators (Java 21 recommended):

```sh
npx firebase emulators:start --only auth,firestore --project demo-easystart
```

In a second terminal, run:

```sh
export FIREBASE_PROJECT_ID=demo-easystart
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
export FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
# The following addresses/hash are deliberately fake fixtures used only with the test's fake RPC.
export SEPOLIA_RPC_URL=http://127.0.0.1:18545
export SEPOLIA_PAYMENT_PROCESSOR=0x1111111111111111111111111111111111111111
export SEPOLIA_PROCESSOR_RUNTIME_CODE_HASH=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
export ENABLE_EXPERIMENTAL_TESTNET_PAYMENTS=true
npm test -- --maxWorkers=1
```

The fake RPC fixture tests draft/locking behavior and rejects code verification; it does not execute payments. Emulator tests exercise reconciliation-report authorization, response redaction, investigation-progress roles and recent authentication, concurrent idempotent retries, case limits, audit records and unchanged payment/request states. Firestore `PERMISSION_DENIED` logs are expected in deny-rule tests. Without emulator variables, Firebase integration tests are skipped rather than silently calling live Firebase.

## Contract and API/EVM integration tests

With both Firebase emulators and the first three emulator variables above set:

```sh
npm run contracts:test
```

The suite deploys contracts to a fresh in-memory local EVM. Its optional API integration creates emulator users, verifies ownership of ephemeral local wallets, starts payments, verifies real local contract receipts, rejects a mismatched code hash, recovers a lost hash from an indexed event, tests lease fencing and crash replay, quarantines mismatched/ambiguous/risk-held events, and exercises shallow and beyond-window reorganizations. It also checks that a conflicting request state is not overwritten, that unavailable/erroring or malformed-hash anchors do not trigger false scanner rollback, and that missing receipt, transaction or block data does not alone reopen a paid request. It covers a legacy receipt-height backfill and a scanner-journal-assisted rollback. These are selected failure cases, not exhaustive RPC/adversarial testing. The suite never connects to or deploys on Sepolia. Without both Firebase emulator variables the API/EVM integration cases are skipped; the contract-only tests still run.

## Browser tests

For the normal production-built preview, start the API on 4000 and Vite preview on 5173 after `npm run build`, then:

```sh
npm run test:e2e -- tests/e2e/workspace.spec.ts --workers=1
```

The suite checks 360, 390, 430, 768, 1024 and 1440 pixel layouts, compact metric layout down to 320 pixels, navigation, theme, auth affordances, guest admin gating and QR validation. The QR response in that test is mocked. The authenticated recovery/admin UI test uses a separate **test-only build**, the Auth emulator and mocked API responses (including mocked roles and queue data); it exercises the recent-auth and uncertain-response retry interface but does not prove a real wallet payment or live admin authorization. To run it, start only the Auth emulator for `demo-easystart`, then in `apps/web` build and serve:

```sh
# From apps/web. Never serve this test-mode build as a production application.
VITE_AUTH_EMULATOR_PROXY=true VITE_FIREBASE_PROJECT_ID=demo-easystart \
  VITE_FIREBASE_AUTH_DOMAIN=demo-easystart.firebaseapp.com \
  npx vite build --mode e2e --outDir ../../.cache/e2e-min --emptyOutDir
WEB_TEST_AUTH_PROXY=true npx vite preview --mode e2e --outDir ../../.cache/e2e-min --port 5174 --strictPort --host 127.0.0.1
```

With that preview and the Auth emulator already running, from the root:

```sh
E2E_EMULATOR_TESTS=true PLAYWRIGHT_BASE_URL=http://127.0.0.1:5174 \
  npx playwright test tests/e2e/authenticated.spec.ts --workers=1 --timeout=120000
```

The Auth SDK uses the same-origin test proxy, not a browser-facing localhost API. The test-specific build branch is excluded from the normal production build. The mocked retry test covers reusing a key while the case component stays mounted; it does not persist that key across navigation or reload. Inspect activity after an uncertain outcome and escalate if its limited history is insufficient. Browser tests may need additional time or sequential execution on constrained machines.

### Full local staff-workflow browser test

First run `npm run build` to compile the API. Start **both** Auth and Firestore emulators for the `demo-easystart` project, and serve the e2e-only bundle on 5174 as above. Ensure nothing else is listening on port 4000: the test starts and stops its own API in the test process, with experimental sending and workers disabled. From the root, run:

```sh
E2E_FULL_EMULATOR_TESTS=true FIREBASE_PROJECT_ID=demo-easystart \
  FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 \
  PLAYWRIGHT_BASE_URL=http://127.0.0.1:5174 \
  npx playwright test tests/e2e/admin-emulator.spec.ts --workers=1 --timeout=240000
```

The test enforces these exact local hosts/project, creates and removes synthetic emulator data, signs in through the real browser/Auth emulator, exercises the actual API/Firestore progress transaction and checks that payment/request state is unchanged. It performs no signing, broadcasting or live service calls. The emulator does not establish production composite-index sufficiency.

## Still required before release

Live Firebase provider/permission and App Check tests, live thirdweb JWT/wallet signing, authorized Sepolia end-to-end transactions, production Firestore index verification, hardened event indexing and lost-hash reconciliation, broader reorg/concurrency/load tests, risk review and admin RBAC tests, accessibility testing, independent smart-contract/security audit and disaster recovery drills are outstanding.
