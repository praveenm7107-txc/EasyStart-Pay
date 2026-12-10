import { createServer, type Server } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { expect } from 'chai';
import request from 'supertest';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { network } from 'hardhat';
import type { PaymentProcessor } from '../types/ethers-contracts/PaymentProcessor.js';

// This suite is deliberately opt-in: it requires both Firebase emulators, and all
// transactions occur on a fresh in-memory Hardhat network, NEVER on Sepolia.
const enabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST);
const { ethers, provider } = await network.connect('hardhatMainnet');
const [adminSigner] = await ethers.getSigners();
// Fresh, ephemeral accounts avoid ownership collisions on repeated emulator runs.
const buyerSigner = ethers.Wallet.createRandom().connect(ethers.provider);
const merchantSigner = ethers.Wallet.createRandom().connect(ethers.provider);
type User = { localId: string; idToken: string; email: string };
const auth = (u: User) => `Bearer ${u.idToken}`;

(enabled ? describe : describe.skip)('API and actual local EVM receipt verification', function () {
  this.timeout(180_000);
  let server: Server, app: Express, buyer: User, merchant: User, processor: PaymentProcessor;
  let codeHash: string, buyerWalletId: string;
  // Faults are applied only by the local in-process RPC bridge for the anchor tests.
  const unavailableBlockNumbers = new Set<number>();
  const failedBlockNumbers = new Set<number>();
  const unavailableReceipts = new Set<string>();
  const unavailableTransactions = new Set<string>();
  const alternateBlockHashes = new Map<number, string>();
  const password = 'local-only-password';

  async function createUser(label: string): Promise<User> {
    const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${label}-${randomUUID()}@example.test`, password, returnSecureToken: true }),
    });
    if (!response.ok) throw new Error(`Auth emulator signup failed: ${response.status}`);
    return response.json() as Promise<User>;
  }
  async function verifyWallet(user: User, signer: typeof buyerSigner): Promise<string> {
    const challenge = await request(app).post('/api/v1/wallets/challenge').set('Authorization', auth(user)).send({ address: signer.address, chainId: 11155111 }).expect(201);
    const signature = await signer.signMessage(challenge.body.data.message);
    const verified = await request(app).post('/api/v1/wallets/verify').set('Authorization', auth(user)).send({ challengeId: challenge.body.data.challengeId, signature }).expect(200);
    return verified.body.data.id as string;
  }
  before(async () => {
    expect((await ethers.provider.getNetwork()).chainId).to.equal(11155111n);
    await (await adminSigner.sendTransaction({ to: buyerSigner.address, value: ethers.parseEther('1') })).wait();
    processor = await ethers.deployContract('PaymentProcessor', [adminSigner.address]);
    const processorAddress = await processor.getAddress();
    const originalCode = await ethers.provider.getCode(processorAddress);
    codeHash = ethers.keccak256(originalCode);

    // Bridge the in-process EDR provider to the API's ordinary HTTP JSON-RPC client.
    // It binds to localhost on a random port and is closed after the suite.
    server = createServer(async (req, res) => {
      try {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const input = JSON.parse(raw) as { id: number; method: string; params?: unknown[] } | Array<{ id: number; method: string; params?: unknown[] }>;
        const handle = async (call: { id: number; method: string; params?: unknown[] }) => {
          try {
            const tag = call.params?.[0];
            const hash = typeof tag === 'string' ? tag.toLowerCase() : '';
            if (call.method === 'eth_getTransactionReceipt' && unavailableReceipts.has(hash) || call.method === 'eth_getTransactionByHash' && unavailableTransactions.has(hash)) return { jsonrpc: '2.0', id: call.id, result: null };
            const blockNumber = call.method === 'eth_getBlockByNumber' && typeof tag === 'string' && /^0x[0-9a-f]+$/i.test(tag) ? Number(BigInt(tag)) : null;
            if (blockNumber !== null && unavailableBlockNumbers.has(blockNumber)) return { jsonrpc: '2.0', id: call.id, result: null };
            if (blockNumber !== null && failedBlockNumbers.has(blockNumber)) return { jsonrpc: '2.0', id: call.id, error: { code: -32000, message: 'Simulated local RPC failure' } };
            const result = await provider.request({ method: call.method, params: call.params ?? [] });
            const replacement = blockNumber === null ? undefined : alternateBlockHashes.get(blockNumber);
            return { jsonrpc: '2.0', id: call.id, result: replacement && result && typeof result === 'object' ? { ...result, hash: replacement } : result };
          } catch (error) { return { jsonrpc: '2.0', id: call.id, error: { code: (error as { code?: number }).code ?? -32000, message: error instanceof Error ? error.message : 'Local RPC error' } }; }
        };
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(Array.isArray(input) ? await Promise.all(input.map(handle)) : await handle(input)));
      } catch { res.statusCode = 400; res.end('{}'); }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    process.env.NODE_ENV = 'test';
    process.env.FIREBASE_PROJECT_ID = 'demo-easystart';
    process.env.SEPOLIA_RPC_URL = `http://127.0.0.1:${port}`;
    process.env.SEPOLIA_PAYMENT_PROCESSOR = processorAddress;
    process.env.SEPOLIA_PROCESSOR_RUNTIME_CODE_HASH = codeHash;
    process.env.SEPOLIA_CONFIRMATIONS = '3';
    process.env.ENABLE_EXPERIMENTAL_TESTNET_PAYMENTS = 'true';
    ({ createApp: appFactory } = await import('../../apps/api/src/app.js'));
    app = appFactory();
    [buyer, merchant] = await Promise.all([createUser('chain-buyer'), createUser('chain-merchant')]);
    await request(app).get('/api/v1/auth/me').set('Authorization', auth(buyer)).expect(200); // initialize emulator-backed Admin SDK
    await getAuth().updateUser(buyer.localId, { emailVerified: true });
    const login = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=emulator`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: buyer.email, password, returnSecureToken: true }),
    });
    buyer = await login.json() as User;
    buyerWalletId = await verifyWallet(buyer, buyerSigner);
    await verifyWallet(merchant, merchantSigner);
  });
  after(async () => { if (server) await new Promise<void>((resolve) => server.close(() => resolve())); });

  it('uses a real local contract for signing locks, bytecode checks, receipt confirmation and reorg rollback', async () => {
    const link = await request(app).post('/api/v1/payment-links').set('Authorization', auth(merchant)).set('Idempotency-Key', randomUUID())
      .send({ amountBaseUnits: '1000000000000', description: 'Local integration only', expiresInHours: 1 }).expect(201);
    const body = { senderWalletId: buyerWalletId, recipient: merchantSigner.address, paymentRequestId: link.body.data.id, amountBaseUnits: '1000000000000', chainId: 11155111, tokenAddress: null, description: 'Local integration only' };
    const idem = randomUUID();
    const draft = (await request(app).post('/api/v1/payments/drafts').set('Authorization', auth(buyer)).set('Idempotency-Key', idem).send(body).expect(201)).body.data;
    expect(draft.status).to.equal('awaiting_signature');
    expect(draft.reference.slice(0, 42).toLowerCase()).to.equal(buyerSigner.address.toLowerCase());
    const repeated = await request(app).post('/api/v1/payments/drafts').set('Authorization', auth(buyer)).set('Idempotency-Key', idem).send(body).expect(201);
    expect(repeated.body.data.id).to.equal(draft.id);
    await request(app).get(`/api/v1/qr/${link.body.data.id}`).expect(409);
    await request(app).post(`/api/v1/payments/${draft.id}/begin-signing`).set('Authorization', auth(merchant)).send({}).expect(404);

    // A look-alike contract is not acceptable, even when an address is configured.
    const address = await processor.getAddress(), code = await ethers.provider.getCode(address);
    await provider.request({ method: 'hardhat_setCode', params: [address, '0x60006000fd'] });
    const rejected = await request(app).get(`/api/v1/payments/${draft.id}/quote`).set('Authorization', auth(buyer)).expect(503);
    expect(rejected.body.error.code).to.equal('CONTRACT_CODE_MISMATCH');
    await provider.request({ method: 'hardhat_setCode', params: [address, code] });
    const quote = await request(app).get(`/api/v1/payments/${draft.id}/quote`).set('Authorization', auth(buyer)).expect(200);
    expect(BigInt(quote.body.data.gasLimit)).to.be.greaterThan(0n);

    const attempts = await Promise.all([1, 2].map(() => request(app).post(`/api/v1/payments/${draft.id}/begin-signing`).set('Authorization', auth(buyer)).send({})));
    expect(attempts.map((r) => r.status).sort()).to.deep.equal([200, 409]);
    await request(app).post(`/api/v1/payments/${draft.id}/cancel`).set('Authorization', auth(buyer)).send({}).expect(409);
    await request(app).post(`/api/v1/payments/${draft.id}/submit`).set('Authorization', auth(buyer)).send({ status: 'confirmed', transactionHash: `0x${'1'.repeat(64)}` }).expect(400);
    const unrelated = await buyerSigner.sendTransaction({ to: merchantSigner.address, value: 1n }); await unrelated.wait();
    await request(app).post(`/api/v1/payments/${draft.id}/submit`).set('Authorization', auth(buyer)).send({ transactionHash: unrelated.hash }).expect(400);

    const beforeBalance = BigInt(await provider.request({ method: 'eth_getBalance', params: [merchantSigner.address, 'latest'] }) as string);
    const snapshotId = await provider.request({ method: 'evm_snapshot', params: [] });
    const sent = await processor.connect(buyerSigner).payNative(draft.recipient, draft.reference, draft.deadline, { value: BigInt(draft.amountBaseUnits) });
    const receipt = await sent.wait(); expect(receipt?.status).to.equal(1);
    const submitted = await request(app).post(`/api/v1/payments/${draft.id}/submit`).set('Authorization', auth(buyer)).send({ transactionHash: sent.hash }).expect(200);
    expect(submitted.body.data.status).to.equal('submitted');
    const replayHash = `0x${sent.hash.slice(2).toUpperCase()}`;
    await request(app).post(`/api/v1/payments/${draft.id}/submit`).set('Authorization', auth(buyer)).send({ transactionHash: replayHash }).expect(200);
    const firstVerification = await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(200);
    expect(firstVerification.body.data.status).to.equal('confirming');
    expect(firstVerification.body.data.confirmationCount).to.equal(1);
    await provider.request({ method: 'evm_mine', params: [] }); await provider.request({ method: 'evm_mine', params: [] });

    // A wrong recorded runtime fingerprint must never produce confirmation.
    const paymentDoc = getFirestore().collection('transactions').doc(draft.id);
    await paymentDoc.update({ processorCodeHash: `0x${'a'.repeat(64)}` });
    const wrongCode = await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(200);
    expect(wrongCode.body.data.status).to.equal('confirming');
    expect(wrongCode.body.data.failureReason).to.match(/contract code/i);
    await paymentDoc.update({ processorCodeHash: codeHash });
    const verified = await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(200);
    expect(verified.body.data.status).to.equal('confirmed'); expect(verified.body.data.confirmationCount).to.be.greaterThanOrEqual(3);
    const confirmedRequestRef = getFirestore().collection('paymentRequests').doc(link.body.data.id);
    expect((await confirmedRequestRef.get()).data()?.status).to.equal('paid');
    expect((await paymentDoc.get()).data()?.receiptBlockNumber).to.equal(receipt!.blockNumber);
    expect(BigInt(await provider.request({ method: 'eth_getBalance', params: [merchantSigner.address, 'latest'] }) as string)).to.equal(beforeBalance + BigInt(draft.amountBaseUnits));

    // RPC absence alone must not be recorded as a reorg or reopen a paid request.
    const verifiedEvents = await getFirestore().collection('chainEvents').where('paymentId', '==', draft.id).get();
    expect(verifiedEvents.size).to.equal(1);
    const assertStillConfirmed = async () => {
      expect((await paymentDoc.get()).data()?.status).to.equal('confirmed');
      expect((await confirmedRequestRef.get()).data()?.status).to.equal('paid');
      expect((await confirmedRequestRef.get()).data()?.paidPaymentId).to.equal(draft.id);
      expect((await verifiedEvents.docs[0].ref.get()).data()?.state).to.equal('canonical');
    };
    try {
      unavailableReceipts.add(sent.hash.toLowerCase());
      const missingReceipt = await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(503);
      expect(missingReceipt.body.error.code).to.equal('RECEIPT_UNAVAILABLE'); await assertStillConfirmed();
      unavailableBlockNumbers.add(receipt!.blockNumber);
      const missingPriorBlock = await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(503);
      expect(missingPriorBlock.body.error.code).to.equal('RECEIPT_UNAVAILABLE'); await assertStillConfirmed();
      unavailableBlockNumbers.clear(); failedBlockNumbers.add(receipt!.blockNumber);
      const priorBlockFailure = await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(503);
      expect(priorBlockFailure.body.error.code).to.equal('RPC_UNAVAILABLE'); await assertStillConfirmed();
      failedBlockNumbers.clear(); unavailableReceipts.clear(); unavailableTransactions.add(sent.hash.toLowerCase());
      const missingTransaction = await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(503);
      expect(missingTransaction.body.error.code).to.equal('RECEIPT_UNAVAILABLE'); await assertStillConfirmed();
      unavailableTransactions.clear(); unavailableBlockNumbers.add(receipt!.blockNumber);
      const missingBlock = await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(503);
      expect(missingBlock.body.error.code).to.equal('RPC_UNAVAILABLE'); await assertStillConfirmed();
      unavailableBlockNumbers.clear();
      // Legacy confirmations without a stored height fail closed until a complete receipt is available again.
      await paymentDoc.update({ receiptBlockNumber: FieldValue.delete() });
      unavailableReceipts.add(sent.hash.toLowerCase());
      const legacy = await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(503);
      expect(legacy.body.error.code).to.equal('PRIOR_BLOCK_UNKNOWN'); await assertStillConfirmed();
    } finally { unavailableReceipts.clear(); unavailableTransactions.clear(); unavailableBlockNumbers.clear(); failedBlockNumbers.clear(); }
    await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(200);
    expect((await paymentDoc.get()).data()?.receiptBlockNumber).to.equal(receipt!.blockNumber);
    await request(app).post('/api/v1/payments/drafts').set('Authorization', auth(buyer)).set('Idempotency-Key', randomUUID()).send(body).expect(410);

    // A conflicting request record must never be overwritten by this verifier.
    const requestRef = getFirestore().collection('paymentRequests').doc(link.body.data.id);
    await requestRef.update({ paidPaymentId: 'different-payment' });
    await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(200);
    expect((await requestRef.get()).data()?.paidPaymentId).to.equal('different-payment');
    expect((await paymentDoc.get()).data()?.reconciliationRequired).to.equal(true);
    expect((await getFirestore().collection('reconciliationAlerts').doc(`request_${draft.id}`).get()).data()?.status).to.equal('needs_review');
    await requestRef.update({ status: 'open', paidPaymentId: null, activePaymentId: null });
    await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(200);
    expect((await requestRef.get()).data()?.status).to.equal('open');
    expect((await requestRef.get()).data()?.activePaymentId).to.equal(draft.id); // fail closed when the lock was unexpectedly absent
    await requestRef.update({ status: 'paid', paidPaymentId: draft.id, activePaymentId: null }); // restore deliberately altered test data

    // Revert the EVM to before the transfer: recorded confirmation and the request
    // must roll back, and the orphaned event must remain auditable, not stay canonical.
    await provider.request({ method: 'evm_revert', params: [snapshotId] });
    await provider.request({ method: 'evm_mine', params: [] });
    const rolledBack = await request(app).post(`/api/v1/payments/${draft.id}/verify`).set('Authorization', auth(buyer)).send({}).expect(200);
    expect(rolledBack.body.data.status).to.equal('confirming');
    const restoredLink = (await getFirestore().collection('paymentRequests').doc(link.body.data.id).get()).data();
    expect(restoredLink?.status).to.equal('open'); expect(restoredLink?.activePaymentId).to.equal(draft.id);
    const events = await getFirestore().collection('chainEvents').where('paymentId', '==', draft.id).get();
    expect(events.docs).to.have.length(1); expect(events.docs[0].data().state).to.equal('orphaned');
    expect(BigInt(await provider.request({ method: 'eth_getBalance', params: [merchantSigner.address, 'latest'] }) as string)).to.equal(beforeBalance);
    await request(app).post('/api/v1/payments/drafts').set('Authorization', auth(buyer)).set('Idempotency-Key', randomUUID()).send(body).expect(409);
  });

  it('recovers a lost hash from indexed events, handles competing leases and rewinds a shallow reorganization', async () => {
    const { runEventIndexerOnce, eventIndexerStreamId } = await import('../../apps/api/src/services/eventIndexer.js');
    const db = getFirestore(), address = await processor.getAddress(), streamId = eventIndexerStreamId(address);
    // Tests may be repeated against one emulator; clear this local stream's previous journal only.
    for (const collection of ['chainIndexerBlocks', 'chainObservations']) {
      const old = await db.collection(collection).get(), batch = db.batch();
      old.docs.filter((doc) => doc.id.startsWith(`${streamId}_`)).forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
    await db.collection('chainIndexerStates').doc(streamId).delete();
    const link = (await request(app).post('/api/v1/payment-links').set('Authorization', auth(merchant)).set('Idempotency-Key', randomUUID())
      .send({ amountBaseUnits: '2300000000000', description: 'Indexer recovery', expiresInHours: 1 }).expect(201)).body.data;
    const body = { senderWalletId: buyerWalletId, recipient: merchantSigner.address, paymentRequestId: link.id, amountBaseUnits: '2300000000000', chainId: 11155111, tokenAddress: null, description: 'Indexer recovery' };
    const draft = (await request(app).post('/api/v1/payments/drafts').set('Authorization', auth(buyer)).set('Idempotency-Key', randomUUID()).send(body).expect(201)).body.data;
    await request(app).post(`/api/v1/payments/${draft.id}/begin-signing`).set('Authorization', auth(buyer)).send({}).expect(200);
    const snapshot = await provider.request({ method: 'evm_snapshot', params: [] });
    const sent = await processor.connect(buyerSigner).payNative(draft.recipient, draft.reference, draft.deadline, { value: BigInt(draft.amountBaseUnits) });
    const receipt = await sent.wait(); expect(receipt?.status).to.equal(1);
    await provider.request({ method: 'evm_mine', params: [] }); await provider.request({ method: 'evm_mine', params: [] });
    const startBlock = receipt!.blockNumber, stateRef = db.collection('chainIndexerStates').doc(eventIndexerStreamId(address));
    // Simulate a different live worker: this pass must not steal its lease.
    await stateRef.set({ chainId: 11155111, processorAddress: address, processorCodeHash: codeHash.toLowerCase(), startBlock, nextBlock: startBlock, anchors: [], leaseOwner: 'other-worker', leaseEpoch: 1, leaseUntilMs: Date.now() + 120_000, halted: false });
    expect((await runEventIndexerOnce({ startBlock })).status).to.equal('locked');
    await stateRef.update({ leaseUntilMs: 0 });
    const recovered = await runEventIndexerOnce({ startBlock });
    expect(recovered.status).to.equal('processed'); expect(recovered.recovered).to.equal(1);
    const paymentRef = db.collection('transactions').doc(draft.id);
    expect((await paymentRef.get()).data()?.transactionHash).to.equal(sent.hash.toLowerCase());
    expect((await paymentRef.get()).data()?.status).to.equal('confirmed');
    expect((await db.collection('paymentRequests').doc(link.id).get()).data()?.status).to.equal('paid');
    // A changed runtime must prevent new scanning without moving the checkpoint.
    const savedCode = await ethers.provider.getCode(address), savedNext = (await stateRef.get()).data()!.nextBlock;
    await provider.request({ method: 'hardhat_setCode', params: [address, '0x60006000fd'] });
    let codeError: unknown;
    try { await runEventIndexerOnce({ startBlock }); } catch (error) { codeError = error; }
    expect((codeError as { code?: string })?.code).to.equal('CONTRACT_CODE_MISMATCH');
    expect((await stateRef.get()).data()!.nextBlock).to.equal(savedNext);
    await provider.request({ method: 'hardhat_setCode', params: [address, savedCode] });
    expect((await runEventIndexerOnce({ startBlock })).status).to.equal('idle');
    // Simulate a crash after recording an event but before checkpointing the block.
    const savedState = (await stateRef.get()).data()!;
    const workRef = db.collection('chainIndexerBlocks').doc(`${streamId}_${startBlock}`);
    await workRef.update({ state: 'processing' });
    await stateRef.update({ nextBlock: startBlock, anchors: savedState.anchors.slice(0, -1) });
    const guardRef = db.collection('transactionHashes').doc(`11155111_${sent.hash.toLowerCase()}`);
    await guardRef.delete(); // simulate an older record missing its uniqueness guard
    const replay = await runEventIndexerOnce({ startBlock });
    expect(replay.status).to.equal('processed'); expect(replay.recovered).to.equal(0);
    expect((await guardRef.get()).data()?.paymentId).to.equal(draft.id);
    expect((await paymentRef.get()).data()?.status).to.equal('confirmed');
    const observations = await db.collection('chainObservations').where('transactionHash', '==', sent.hash.toLowerCase()).get();
    expect(observations.size).to.equal(1); expect(observations.docs[0].data().outcome).to.equal('matched');
    expect(observations.docs[0].data().canonical).to.equal(true);

    // A legacy record may lack the receipt height. The fenced block journal can
    // provide that height only when its hash matches the saved receipt hash.
    await paymentRef.update({ receiptBlockNumber: FieldValue.delete() });
    // Orphan the payment block. The scanner must reverify, downgrade and re-lock it.
    await provider.request({ method: 'evm_revert', params: [snapshot] });
    await provider.request({ method: 'evm_mine', params: [] }); await provider.request({ method: 'evm_mine', params: [] }); await provider.request({ method: 'evm_mine', params: [] });
    expect((await runEventIndexerOnce({ startBlock })).status).to.equal('reorganized');
    expect((await paymentRef.get()).data()?.status).to.equal('confirming');
    const requestAfter = (await db.collection('paymentRequests').doc(link.id).get()).data();
    expect(requestAfter?.status).to.equal('open'); expect(requestAfter?.activePaymentId).to.equal(draft.id);
    expect((await observations.docs[0].ref.get()).data()?.canonical).to.equal(false);
    const chainEvents = await db.collection('chainEvents').where('paymentId', '==', draft.id).get();
    expect(chainEvents.size).to.equal(1); expect(chainEvents.docs[0].data().state).to.equal('orphaned');
    await runEventIndexerOnce({ startBlock }); // rescan the new canonical block
    const { verifyPayment } = await import('../../apps/api/src/services/verifyPayment.js');
    let staleLeaseError: unknown;
    try { await verifyPayment(draft.id, undefined, { ref: stateRef, owner: 'stale-worker', epoch: -1 }); } catch (error) { staleLeaseError = error; }
    expect((staleLeaseError as { code?: string })?.code).to.equal('INDEXER_LEASE_LOST');

    // A second hash for the same reference is never silently substituted after a reorg.
    const resent = await processor.connect(buyerSigner).payNative(draft.recipient, draft.reference, draft.deadline, { value: BigInt(draft.amountBaseUnits), gasLimit: 300000n });
    await resent.wait(); expect(resent.hash.toLowerCase()).not.to.equal(sent.hash.toLowerCase());
    await provider.request({ method: 'evm_mine', params: [] }); await provider.request({ method: 'evm_mine', params: [] });
    await runEventIndexerOnce({ startBlock });
    const conflict = await db.collection('chainObservations').where('transactionHash', '==', resent.hash.toLowerCase()).get();
    expect(conflict.size).to.equal(1); expect(conflict.docs[0].data().outcome).to.equal('hash_conflict');
    expect((await paymentRef.get()).data()?.transactionHash).to.equal(sent.hash.toLowerCase());
    expect((await db.collection('paymentRequests').doc(link.id).get()).data()?.activePaymentId).to.equal(draft.id);

    // An unrelated direct contract payment is retained for review, not assigned to a draft.
    const unrelatedReference = `${buyerSigner.address.toLowerCase()}${randomBytes(12).toString('hex')}`;
    const latest = await ethers.provider.getBlock('latest');
    const unrelated = await processor.connect(buyerSigner).payNative(merchantSigner.address, unrelatedReference, (latest?.timestamp ?? 0) + 3600, { value: 5n });
    await unrelated.wait(); await provider.request({ method: 'evm_mine', params: [] }); await provider.request({ method: 'evm_mine', params: [] });
    await runEventIndexerOnce({ startBlock });
    const unrelatedObs = await db.collection('chainObservations').where('transactionHash', '==', unrelated.hash.toLowerCase()).get();
    expect(unrelatedObs.size).to.equal(1); expect(unrelatedObs.docs[0].data().outcome).to.equal('unmatched');
    expect(unrelatedObs.docs[0].data().paymentId).to.equal(null);
    await request(app).post('/api/v1/payments/drafts').set('Authorization', auth(buyer)).set('Idempotency-Key', randomUUID()).send(body).expect(409);
  });

  it('does not rewind or halt when an anchor is unavailable, throws or has a malformed hash', async () => {
    const { runEventIndexerOnce, eventIndexerStreamId } = await import('../../apps/api/src/services/eventIndexer.js');
    const db = getFirestore(), address = await processor.getAddress(), streamId = eventIndexerStreamId(address);
    const stateRef = db.collection('chainIndexerStates').doc(streamId);
    const link = (await request(app).post('/api/v1/payment-links').set('Authorization', auth(merchant)).set('Idempotency-Key', randomUUID())
      .send({ amountBaseUnits: '5200000000000', description: 'Unavailable anchor test', expiresInHours: 1 }).expect(201)).body.data;
    const body = { senderWalletId: buyerWalletId, recipient: merchantSigner.address, paymentRequestId: link.id, amountBaseUnits: '5200000000000', chainId: 11155111, tokenAddress: null, description: 'Unavailable anchor test' };
    const draft = (await request(app).post('/api/v1/payments/drafts').set('Authorization', auth(buyer)).set('Idempotency-Key', randomUUID()).send(body).expect(201)).body.data;
    await request(app).post(`/api/v1/payments/${draft.id}/begin-signing`).set('Authorization', auth(buyer)).send({}).expect(200);
    const sent = await processor.connect(buyerSigner).payNative(draft.recipient, draft.reference, draft.deadline, { value: BigInt(draft.amountBaseUnits) });
    const receipt = await sent.wait();
    await provider.request({ method: 'evm_mine', params: [] }); await provider.request({ method: 'evm_mine', params: [] });
    const startBlock = (await stateRef.get()).data()?.startBlock ?? receipt!.blockNumber;
    for (let i = 0; i < 4 && ((await stateRef.get()).data()?.nextBlock ?? startBlock) <= receipt!.blockNumber; i++) await runEventIndexerOnce({ startBlock });
    const before = (await stateRef.get()).data()!;
    expect(before.nextBlock).to.be.greaterThan(receipt!.blockNumber);
    expect(before.anchors.length).to.be.greaterThanOrEqual(2);
    const last = before.anchors.at(-1) as { number: number; hash: string };
    const previous = before.anchors.at(-2) as { number: number; hash: string };
    const paymentRef = db.collection('transactions').doc(draft.id), linkRef = db.collection('paymentRequests').doc(link.id);
    const workRef = db.collection('chainIndexerBlocks').doc(`${streamId}_${receipt!.blockNumber}`);
    const observation = (await db.collection('chainObservations').where('transactionHash', '==', sent.hash.toLowerCase()).get()).docs[0];
    expect(observation).not.to.equal(undefined);
    const assertUnchanged = async () => {
      const current = (await stateRef.get()).data()!;
      expect(current.nextBlock).to.equal(before.nextBlock); expect(current.anchors).to.deep.equal(before.anchors);
      expect(current.halted).to.equal(false); expect(current.leaseOwner).to.equal(null);
      expect((await paymentRef.get()).data()?.status).to.equal('confirmed');
      const requestData = (await linkRef.get()).data()!;
      expect(requestData.status).to.equal('paid'); expect(requestData.paidPaymentId).to.equal(draft.id);
      expect((await workRef.get()).data()?.state).to.equal('complete');
      expect((await observation!.ref.get()).data()?.canonical).to.equal(true);
    };
    await assertUnchanged();
    try {
      unavailableBlockNumbers.add(last.number);
      let missingTip: unknown;
      try { await runEventIndexerOnce({ startBlock }); } catch (error) { missingTip = error; }
      expect((missingTip as Error)?.message).to.equal('INDEXER_ANCHOR_UNAVAILABLE');
      await assertUnchanged();
      unavailableBlockNumbers.clear();
      failedBlockNumbers.add(last.number);
      let failedTip: unknown;
      try { await runEventIndexerOnce({ startBlock }); } catch (error) { failedTip = error; }
      expect((failedTip as Error)?.message).to.equal('INDEXER_ANCHOR_UNAVAILABLE');
      await assertUnchanged();
      failedBlockNumbers.clear();
      alternateBlockHashes.set(last.number, '0x1234');
      let malformedTip: unknown;
      try { await runEventIndexerOnce({ startBlock }); } catch (error) { malformedTip = error; }
      expect((malformedTip as Error)?.message).to.equal('INDEXER_ANCHOR_UNAVAILABLE');
      await assertUnchanged();
      // A different tip followed by an unavailable ancestor is still inconclusive.
      alternateBlockHashes.set(last.number, last.hash === `0x${'f'.repeat(64)}` ? `0x${'e'.repeat(64)}` : `0x${'f'.repeat(64)}`);
      unavailableBlockNumbers.add(previous.number);
      let missingAncestor: unknown;
      try { await runEventIndexerOnce({ startBlock }); } catch (error) { missingAncestor = error; }
      expect((missingAncestor as Error)?.message).to.equal('INDEXER_ANCHOR_UNAVAILABLE');
      await assertUnchanged();
    } finally { unavailableBlockNumbers.clear(); failedBlockNumbers.clear(); alternateBlockHashes.clear(); }
    expect((await runEventIndexerOnce({ startBlock })).status).to.equal('idle');
    await assertUnchanged();
  });

  it('quarantines mismatched, risk-held and ambiguous events instead of attaching their hashes', async () => {
    const { runEventIndexerOnce, eventIndexerStreamId } = await import('../../apps/api/src/services/eventIndexer.js');
    const db = getFirestore(), address = await processor.getAddress(), stateRef = db.collection('chainIndexerStates').doc(eventIndexerStreamId(address));
    async function createDraft(amountBaseUnits: string) {
      const body = { senderWalletId: buyerWalletId, recipient: merchantSigner.address, amountBaseUnits, chainId: 11155111, tokenAddress: null, description: 'Indexer safety case' };
      return (await request(app).post('/api/v1/payments/drafts').set('Authorization', auth(buyer)).set('Idempotency-Key', randomUUID()).send(body).expect(201)).body.data;
    }
    const mismatch = await createDraft('7300000000000');
    const riskHeld = await createDraft('8300000000000');
    await db.collection('transactions').doc(riskHeld.id).update({ status: 'risk_check' }); // simulate an unresolved review
    const ambiguous = await createDraft('9300000000000');
    const duplicate = (await db.collection('transactions').doc(ambiguous.id).get()).data()!;
    await db.collection('transactions').doc(randomUUID()).set(duplicate); // simulate inconsistent legacy data
    const mismatchedTx = await processor.connect(buyerSigner).payNative(mismatch.recipient, mismatch.reference, mismatch.deadline, { value: BigInt(mismatch.amountBaseUnits) + 1n });
    const firstReceipt = await mismatchedTx.wait();
    const riskTx = await processor.connect(buyerSigner).payNative(riskHeld.recipient, riskHeld.reference, riskHeld.deadline, { value: BigInt(riskHeld.amountBaseUnits) }); await riskTx.wait();
    const ambiguousTx = await processor.connect(buyerSigner).payNative(ambiguous.recipient, ambiguous.reference, ambiguous.deadline, { value: BigInt(ambiguous.amountBaseUnits) }); await ambiguousTx.wait();
    await provider.request({ method: 'evm_mine', params: [] }); await provider.request({ method: 'evm_mine', params: [] });
    const priorState = (await stateRef.get()).data();
    const startBlock = priorState?.startBlock ?? firstReceipt!.blockNumber;
    await runEventIndexerOnce({ startBlock });
    for (const [hash, outcome, id] of [[mismatchedTx.hash, 'event_mismatch', mismatch.id], [riskTx.hash, 'risk_review_required', riskHeld.id], [ambiguousTx.hash, 'ambiguous', ambiguous.id]]) {
      const observed = await db.collection('chainObservations').where('transactionHash', '==', hash.toLowerCase()).get();
      expect(observed.size).to.equal(1); expect(observed.docs[0].data().outcome).to.equal(outcome);
      expect((await db.collection('transactions').doc(id).get()).data()?.transactionHash).to.equal(null);
    }
    expect((await db.collection('transactions').doc(riskHeld.id).get()).data()?.status).to.equal('risk_check');
  });

  it('halts on a reorganization beyond its retained window and rechecks recent indexed payments', async () => {
    const { runEventIndexerOnce, eventIndexerStreamId } = await import('../../apps/api/src/services/eventIndexer.js');
    const db = getFirestore(), address = await processor.getAddress(), stateRef = db.collection('chainIndexerStates').doc(eventIndexerStreamId(address));
    const link = (await request(app).post('/api/v1/payment-links').set('Authorization', auth(merchant)).set('Idempotency-Key', randomUUID())
      .send({ amountBaseUnits: '12300000000000', description: 'Deep reorg test', expiresInHours: 1 }).expect(201)).body.data;
    const body = { senderWalletId: buyerWalletId, recipient: merchantSigner.address, paymentRequestId: link.id, amountBaseUnits: '12300000000000', chainId: 11155111, tokenAddress: null, description: 'Deep reorg test' };
    const draft = (await request(app).post('/api/v1/payments/drafts').set('Authorization', auth(buyer)).set('Idempotency-Key', randomUUID()).send(body).expect(201)).body.data;
    expect(draft.status).to.equal('awaiting_signature');
    const base = await provider.request({ method: 'eth_blockNumber', params: [] }) as string;
    const snapshot = await provider.request({ method: 'evm_snapshot', params: [] });
    // Mine individually: hardhat_mine intentionally creates intermediate headers with invalid parents.
    for (let i = 0; i < 68; i++) await provider.request({ method: 'evm_mine', params: [] });
    const sent = await processor.connect(buyerSigner).payNative(draft.recipient, draft.reference, draft.deadline, { value: BigInt(draft.amountBaseUnits) });
    const receipt = await sent.wait();
    await provider.request({ method: 'evm_mine', params: [] }); await provider.request({ method: 'evm_mine', params: [] });
    const startBlock = (await stateRef.get()).data()?.startBlock ?? Number(BigInt(base)) + 1;
    for (let i = 0; i < 8; i++) {
      await runEventIndexerOnce({ startBlock });
      if ((await stateRef.get()).data()!.nextBlock > receipt!.blockNumber) break;
    }
    const before = (await stateRef.get()).data()!;
    expect(before.anchors).to.have.length(65);
    expect(before.nextBlock).to.be.greaterThan(receipt!.blockNumber);
    expect((await db.collection('transactions').doc(draft.id).get()).data()?.status).to.equal('confirmed');
    expect((await db.collection('paymentRequests').doc(link.id).get()).data()?.status).to.equal('paid');

    await provider.request({ method: 'evm_revert', params: [snapshot] });
    await (await buyerSigner.sendTransaction({ to: merchantSigner.address, value: 1n })).wait(); // make a different fork
    for (let i = 0; i < 70; i++) await provider.request({ method: 'evm_mine', params: [] });
    const savedCode = await ethers.provider.getCode(address);
    await provider.request({ method: 'hardhat_setCode', params: [address, '0x'] }); // deployment also disappeared
    const result = await runEventIndexerOnce({ startBlock });
    expect(result.status).to.equal('halted'); expect(result.reason).to.equal('REORG_BEYOND_RETAINED_WINDOW');
    expect((await stateRef.get()).data()?.halted).to.equal(true);
    expect((await db.collection('transactions').doc(draft.id).get()).data()?.status).to.equal('confirming');
    const locked = (await db.collection('paymentRequests').doc(link.id).get()).data();
    expect(locked?.status).to.equal('open'); expect(locked?.activePaymentId).to.equal(draft.id);
    expect((await runEventIndexerOnce({ startBlock })).status).to.equal('halted');
    await provider.request({ method: 'hardhat_setCode', params: [address, savedCode] });
  });
});

let appFactory: () => Express;
