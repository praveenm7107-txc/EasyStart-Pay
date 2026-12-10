# Setup and deployment guide

## Status and prerequisites

No contracts have been deployed and no production deployment has been performed. Node 22.18+, npm, Java 21 for emulators, an authorized Firebase project, thirdweb client/OIDC setup, an authorized Sepolia RPC and (only if deployment is approved) a funded testnet deployer are needed. Obtain all credentials separately; none are supplied here.

The repository includes the user's public Firebase browser configuration. To run the limited preview, use `npm install`, copy `.env.example` to `.env`, then `npm run dev`. API and Vite both load the root `.env`; process environment variables override it. Only browser-safe values may use a `VITE_` prefix. The preview server is a development convenience, not a hardened production server.

## Firebase / thirdweb setup (not yet verified live)

1. Enable and configure the desired Firebase Auth providers and authorized browser domains in the actual project. Ensure the browser API key is allowed to call the Identity Toolkit API; if Auth App Check enforcement is enabled, configure a matching `VITE_APP_CHECK_SITE_KEY` for the deployed domain. If every sign-in method fails, check these project settings and the browser-reported Firebase error code first. For the Node.js backend, set `FIREBASE_PROJECT_ID`, `FIREBASE_ADMIN_ENABLED=true`, and `GOOGLE_APPLICATION_CREDENTIALS` to the absolute path of a Firebase Admin service-account JSON file stored outside the repository (or configure Google Application Default Credentials). Never commit or share the service-account JSON. Grant only the Firebase Auth/Firestore permissions the server needs.
2. Review and deploy the Firestore and Storage rules and indexes from `firebase/`. Rules intentionally deny all client access today. Verify every actual query/index and permission in staging; emulators do not enforce production composite indexes.
3. Configure Firebase App Check with a suitable site key and backend verification; set `VITE_APP_CHECK_SITE_KEY` and `REQUIRE_APP_CHECK=true`. Protected routes enforce App Check when enabled; public health/config/QR endpoints currently do not.
4. Configure a public thirdweb client ID and Firebase JWT/OIDC authorization in thirdweb, including issuer, audience and JWKS as required by that provider. Set `VITE_THIRDWEB_CLIENT_ID`. Verify actual wallet ownership/signing and logout behavior on staging with test accounts. The client never receives a thirdweb secret.
5. Put the API behind a single trusted reverse proxy and configure HTTPS, network restrictions, distributed rate limits, logging, monitoring and secret management. Adapt Express `trust proxy` if the network topology differs. Never expose the test Auth proxy used by browser tests.

In `NODE_ENV=production`, the API requires Firebase Admin and App Check configuration to start and forcibly disables experimental payment signing and the experimental event scanner. This is intentional until independent reconciliation and security gates are implemented. Do not change that restriction merely to make a demo appear complete. The local built preview is not a production deployment or a production-configured server.

### Staff access and investigation markers

The restricted staff report requires a verified Firebase ID-token custom claim named `roles` containing `finance`, `security` or `super_admin`; there is no in-app role provisioning. Establish an independently governed, least-privilege grant/offboarding process before using staff accounts, and revoke affected refresh sessions when removing access because an issued token can retain its prior claims until refresh or expiry. Recording markers also requires authentication within five minutes.

Markers only document work performed outside the app: they do not send requests or notifications, approve payments, resolve alerts or unlock requests. A browser retry key survives an uncertain response only while the case component remains mounted. After navigation, reload or removal from the list, inspect activity before recording again; if the latest-20 history is insufficient, escalate rather than assume the update did not happen. The report and history are bounded, not an exhaustive audit or evidence of scanner health.

## Optional, authorized Sepolia contract deployment

Do not deploy before independent review. Set `SEPOLIA_RPC_URL` and an authorized `SEPOLIA_PRIVATE_KEY` securely in the process environment (or a suitable external secret mechanism); do not commit them or prefix them with `VITE_`. Set reviewed `DEPLOY_ADMIN_ADDRESS`, `DEPLOY_ARBITRATOR_ADDRESS` and `DEPLOY_VERIFIER_ADDRESS`. Operators should use appropriately secured, governed addresses rather than a personal hot key. Explicitly set `ALLOW_UNAUDITED_TESTNET_DEPLOYMENT=I_ACKNOWLEDGE_TESTNET_ONLY` only after acknowledging the risk. Then, from the root:

```sh
npm run deploy:sepolia -w @easystart/contracts
```

The script refuses other chain IDs, does not run during build/test, and prints public addresses, transaction hashes and the processor runtime hash. Set `DEPLOY_TEST_TOKEN=true` only if a demonstration token is explicitly wanted, along with `DEPLOY_TOKEN_RECIPIENT` and a positive `DEPLOY_TOKEN_SUPPLY_BASE_UNITS`. These tokens have no backing or INR redemption. Deployments can partially succeed; inspect the chain before retrying. Independently verify the source, bytecode, constructor arguments, role grants and hash. No address or runtime hash in this repository represents a deployed contract.

For controlled **non-production** experiments only, an operator can supply `SEPOLIA_PAYMENT_PROCESSOR`, its independently reviewed `SEPOLIA_PROCESSOR_RUNTIME_CODE_HASH`, `SEPOLIA_RPC_URL` and `ENABLE_EXPERIMENTAL_TESTNET_PAYMENTS=true`. Production signing remains disabled regardless. The optional `ENABLE_CHAIN_WORKER=true` worker only rechecks recorded hashes. A separate scanner prototype can be enabled with `ENABLE_EXPERIMENTAL_EVENT_INDEXER=true` and an explicit `SEPOLIA_INDEXER_START_BLOCK` in a controlled non-production environment; it must start at or before deployment and is incomplete. Read [docs/EVENT_RECOVERY.md](docs/EVENT_RECOVERY.md) before enabling it.

## Before a real staging or production release

Harden and independently review event ingestion, lost-hash recovery, reorg and reconciliation procedures, risk review, RBAC/audit logs, security review, disaster recovery, monitoring, load/permission tests, provider configuration, deployment approvals and regulatory/compliance review. Do not handle real assets until an independent audit and the appropriate authorization are complete. See [SECURITY.md](SECURITY.md) and [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).
