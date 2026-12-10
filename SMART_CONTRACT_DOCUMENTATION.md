# Smart contracts — local development only

Solidity 0.8.28, Hardhat 3, OpenZeppelin 5.4 and Ethers v6. The contracts have local automated tests, **have not been independently audited, and are not deployed**. Do not use with real assets. Sepolia test tokens have no fiat backing or INR redemption.

| Contract | Implemented behavior | Roles / caveats |
|---|---|---|
| `PaymentProcessor` | Atomically forwards native ETH or approved standard ERC-20, records a globally unique reference and emits `PaymentProcessed`. No admin withdrawal function. | Admin grants token-manager/pauser roles; new payments can be paused. ERC-20 transfers check exact sender and recipient balance changes. The current API supports native ETH only. |
| `PaymentToken` | Fixed supply demonstration ERC-20 minted to the supplied constructor recipient. | Optional; no mint after construction, no fiat peg or redemption. |
| `EscrowManager` | Buyer creates/funds; buyer releases to seller; seller can accept buyer refund; buyer can refund after expiry; parties can dispute; arbitrator allocates between the original parties. | Admin controls pause/token allowlist; pause blocks new create/fund but does not block exits. Disputes may remain locked indefinitely if the arbitrator is unavailable; seller must dispute before expiry to contest the buyer's expiry refund. |
| `PaymentSplitter` | Creates pull-based credits across 1–32 unique recipients whose basis-point shares total 10,000. Final recipient gets integer rounding remainder. | Admin controls ERC-20 allowlist. Each recipient withdraws its own credit; one rejecting recipient does not block the others. |
| `RefundManager` | Buyer requests up to the original payment amount, merchant authorizes/rejects and voluntarily funds execution. Reservations prevent aggregate over-refunds through that manager. | Direct transfers are irreversible; refunds are not automatic. A different refund manager or off-contract transfer is not included in the reservation total. |
| `MerchantRegistry` | Self-register/update an opaque business reference; authorized verifier records verification/rejection/suspension. | No sensitive business or identity documents on chain. Reference changes reset status to pending. |

### References and replay limits

`PaymentProcessor`, `EscrowManager` and `PaymentSplitter` require the first 20 bytes of a reference/ID to equal the calling payer/buyer; the remainder is an application-provided 12-byte suffix. The API currently derives its suffix from the payment or request ID. This prevents another sender from directly consuming an identical payer-bound reference, and each contract rejects reuse of an exact reference. It does **not** prove a payment request is unique across different senders, different contracts, or direct external transactions. Database request locks and future independent reconciliation are still necessary.

### Token assumptions

Only explicitly approved contracts can enter the processor, escrow or splitter token paths. Transfers compare exact balance changes and revert on observed transfer fees; a token that changes behavior, rebases, lies about balances, blacklists a participant or rejects transfers can still freeze assets or defeat assumptions. Delisting stops new deposits, not exit attempts. Do not approve unreviewed token implementations.

### Tests and deployment

`npm run contracts:test` executes on an in-memory EVM. With the Auth and Firestore emulators running it also exercises an API draft, a real local contract transaction, three confirmations, code-hash rejection and a simulated reorg. It is not a Sepolia transaction and does not test thirdweb signing.

`contracts/scripts/deploy.ts` is an explicit Sepolia-only script requiring an acknowledgement, a funded authorized signer, and operator-supplied admin/arbitrator/verifier addresses. It prints public deployment metadata and a runtime-code hash; it does not verify source on an explorer, audit the contract, or enable the API. Deploying can incur gas, and partial deployment is possible if a later transaction fails. Follow [DEPLOYMENT.md](DEPLOYMENT.md) only after review and authorization.
