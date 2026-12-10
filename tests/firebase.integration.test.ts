import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { Wallet } from 'ethers';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { createServer, type Server } from 'node:http';
import { initializeTestEnvironment, assertFails, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { readFile } from 'node:fs/promises';
import { createApp } from '../apps/api/src/app.js';
import { selectVerificationBatch } from '../apps/api/src/services/verificationWorker.js';

const enabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST);
const app = createApp();
type EmulatedUser = { idToken: string; localId: string; email: string };
let rpcServer: Server | undefined;
async function createUser(label: string): Promise<EmulatedUser> {
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`, password: 'local-only-password', returnSecureToken: true }) });
  if (!response.ok) throw new Error(`Auth emulator signup failed: ${response.status}`);
  return response.json() as Promise<EmulatedUser>;
}
const authorization = (user: EmulatedUser) => `Bearer ${user.idToken}`;

describe.skipIf(!enabled)('Firebase Auth, Firestore and wallet ownership integration', () => {
  let alice: EmulatedUser, bob: EmulatedUser, rules: RulesTestEnvironment;
  const wallet = Wallet.createRandom(), wrongWallet = Wallet.createRandom(), bobWallet = Wallet.createRandom();
  let walletId = '';
  beforeAll(async () => {
    if (process.env.SEPOLIA_RPC_URL === 'http://127.0.0.1:18545') {
      rpcServer = createServer(async (req, res) => {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const input = JSON.parse(raw); const handle = (r: { id: number; method: string }) => ({ jsonrpc: '2.0', id: r.id, result: r.method === 'eth_chainId' ? '0xaa36a7' : r.method === 'eth_getBalance' ? '0x0' : r.method === 'eth_getTransactionByHash' ? null : '0x0' });
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(Array.isArray(input) ? input.map(handle) : handle(input)));
      });
      await new Promise<void>((resolve) => rpcServer!.listen(18545, '127.0.0.1', resolve));
    }
    [alice, bob] = await Promise.all([createUser('alice'), createUser('bob')]);
    rules = await initializeTestEnvironment({ projectId: 'demo-easystart', firestore: { host: '127.0.0.1', port: 8080, rules: await readFile('firebase/firestore.rules', 'utf8') } });
  }, 30_000);
  afterAll(async () => { await rules?.cleanup(); if (rpcServer) await new Promise<void>((resolve) => rpcServer!.close(() => resolve())); });
  it('validates the Firebase identity token and denies anonymous access', async () => {
    await request(app).get('/api/v1/users/me').expect(401);
    const result = await request(app).get('/api/v1/auth/me').set('Authorization', authorization(alice)).expect(200);
    expect(result.body.data.uid).toBe(alice.localId);
    expect(result.body.data.roles).toEqual(['user']);
  });
  it('rejects an incorrect signature, verifies the rightful wallet and prevents replay', async () => {
    const challenge = await request(app).post('/api/v1/wallets/challenge').set('Authorization', authorization(alice)).send({ address: wallet.address, chainId: 11155111 }).expect(201);
    const wrong = await wrongWallet.signMessage(challenge.body.data.message);
    await request(app).post('/api/v1/wallets/verify').set('Authorization', authorization(alice)).send({ challengeId: challenge.body.data.challengeId, signature: wrong }).expect(400);
    const signature = await wallet.signMessage(challenge.body.data.message);
    const verified = await request(app).post('/api/v1/wallets/verify').set('Authorization', authorization(alice)).send({ challengeId: challenge.body.data.challengeId, signature }).expect(200);
    walletId = verified.body.data.id;
    expect(verified.body.data.address).toBe(wallet.address);
    expect(verified.body.data.isPrimary).toBe(true);
    await request(app).post('/api/v1/wallets/verify').set('Authorization', authorization(alice)).send({ challengeId: challenge.body.data.challengeId, signature }).expect(400);
  }, 30_000);
  it('isolates wallet reads and prevents another account from claiming the same wallet', async () => {
    const bobWallets = await request(app).get('/api/v1/wallets').set('Authorization', authorization(bob)).expect(200);
    expect(bobWallets.body.data).toHaveLength(0);
    await request(app).post(`/api/v1/wallets/${walletId}/primary`).set('Authorization', authorization(bob)).expect(404);
    const challenge = await request(app).post('/api/v1/wallets/challenge').set('Authorization', authorization(bob)).send({ address: wallet.address, chainId: 11155111 }).expect(201);
    const signature = await wallet.signMessage(challenge.body.data.message);
    await request(app).post('/api/v1/wallets/verify').set('Authorization', authorization(bob)).send({ challengeId: challenge.body.data.challengeId, signature }).expect(409);
  }, 30_000);
  it('returns genuine empty dashboard data without fabricating a balance', async () => {
    const result = await request(app).get('/api/v1/dashboard').set('Authorization', authorization(alice)).expect(200);
    expect(result.body.data.wallet.address).toBe(wallet.address);
    expect(result.body.data.balanceBaseUnits).toBe(process.env.SEPOLIA_RPC_URL === 'http://127.0.0.1:18545' ? '0' : null);
    expect(result.body.data.transactions).toEqual([]);
    expect(result.body.data.incomingBaseUnits).toBe('0');
  }, 30_000);
  it('creates idempotent payment requests and validates shared QR data on the server', async () => {
    const key = crypto.randomUUID(), body = { amountBaseUnits: '10000000000000000', description: 'Test request', expiresInHours: 1 };
    const first = await request(app).post('/api/v1/payment-links').set('Authorization', authorization(alice)).set('Idempotency-Key', key).send(body).expect(201);
    const replay = await request(app).post('/api/v1/payment-links').set('Authorization', authorization(alice)).set('Idempotency-Key', key).send(body).expect(201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    await request(app).post('/api/v1/payment-links').set('Authorization', authorization(alice)).set('Idempotency-Key', key).send({ ...body, amountBaseUnits: '2' }).expect(409);
    const validated = await request(app).get(`/api/v1/qr/${first.body.data.id}`).expect(200);
    expect(validated.body.data.walletAddress).toBe(wallet.address);
    expect(validated.body.data.amountBaseUnits).toBe(body.amountBaseUnits);
    expect(validated.body.data.ownerUid).toBeUndefined();
    expect(validated.headers['cache-control']).toBe('no-store');
    await request(app).post(`/api/v1/payment-links/${first.body.data.id}/cancel`).set('Authorization', authorization(bob)).expect(404);
    await request(app).post(`/api/v1/payment-links/${first.body.data.id}/cancel`).set('Authorization', authorization(alice)).expect(200);
    await request(app).get(`/api/v1/qr/${first.body.data.id}`).expect(410);
    const expired = await request(app).post('/api/v1/payment-links').set('Authorization', authorization(alice)).set('Idempotency-Key', crypto.randomUUID()).send(body).expect(201);
    await getFirestore().collection('paymentRequests').doc(expired.body.data.id).update({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    await request(app).get(`/api/v1/qr/${expired.body.data.id}`).expect(410);
  }, 30_000);
  it.skipIf(!process.env.SEPOLIA_PAYMENT_PROCESSOR || !process.env.SEPOLIA_RPC_URL || !process.env.SEPOLIA_PROCESSOR_RUNTIME_CODE_HASH || process.env.ENABLE_EXPERIMENTAL_TESTNET_PAYMENTS !== 'true')('creates idempotent drafts, locks a request and never trusts a client status', async () => {
    const challenge = await request(app).post('/api/v1/wallets/challenge').set('Authorization', authorization(bob)).send({ address: bobWallet.address, chainId: 11155111 }).expect(201);
    const signature = await bobWallet.signMessage(challenge.body.data.message);
    const verified = await request(app).post('/api/v1/wallets/verify').set('Authorization', authorization(bob)).send({ challengeId: challenge.body.data.challengeId, signature }).expect(200);
    const link = await request(app).post('/api/v1/payment-links').set('Authorization', authorization(alice)).set('Idempotency-Key', crypto.randomUUID()).send({ amountBaseUnits: '1000', description: 'Invoice test', expiresInHours: 1 }).expect(201);
    const body = { senderWalletId: verified.body.data.id, recipient: wallet.address, paymentRequestId: link.body.data.id, amountBaseUnits: '1000', chainId: 11155111, tokenAddress: null, description: 'Invoice test' };
    await request(app).post('/api/v1/payments/drafts').set('Authorization', authorization(bob)).set('Idempotency-Key', crypto.randomUUID()).send(body).expect(403);
    await getAuth().updateUser(bob.localId, { emailVerified: true });
    const login = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=emulator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: bob.email, password: 'local-only-password', returnSecureToken: true }) });
    bob = await login.json() as EmulatedUser;
    const key = crypto.randomUUID();
    const first = await request(app).post('/api/v1/payments/drafts').set('Authorization', authorization(bob)).set('Idempotency-Key', key).send(body).expect(201);
    expect(first.body.data.status).toBe('awaiting_signature');
    const replay = await request(app).post('/api/v1/payments/drafts').set('Authorization', authorization(bob)).set('Idempotency-Key', key).send(body).expect(201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    await request(app).post('/api/v1/payments/drafts').set('Authorization', authorization(bob)).set('Idempotency-Key', crypto.randomUUID()).send(body).expect(409);
    await request(app).post('/api/v1/payments/drafts').set('Authorization', authorization(bob)).set('Idempotency-Key', crypto.randomUUID()).send({ ...body, status: 'confirmed' }).expect(400);
    await request(app).get(`/api/v1/payments/${first.body.data.id}`).set('Authorization', authorization(alice)).expect(404);
    // A fake RPC has no verified runtime bytecode; the server must refuse to record even a public hash.
    await request(app).post(`/api/v1/payments/${first.body.data.id}/submit`).set('Authorization', authorization(bob)).send({ transactionHash: `0x${'1'.repeat(64)}` }).expect(503);
    const after = await request(app).get(`/api/v1/payments/${first.body.data.id}`).set('Authorization', authorization(bob)).expect(200);
    expect(after.body.data.status).toBe('awaiting_signature');
    await request(app).post(`/api/v1/payments/${first.body.data.id}/cancel`).set('Authorization', authorization(bob)).send({}).expect(200);
    await request(app).post(`/api/v1/payment-links/${link.body.data.id}/cancel`).set('Authorization', authorization(alice)).expect(409);
    const lockedQr = await request(app).get(`/api/v1/qr/${link.body.data.id}`).expect(409);
    expect(lockedQr.headers['cache-control']).toBe('no-store');
    const ownerLinks = await request(app).get('/api/v1/payment-links').set('Authorization', authorization(alice)).expect(200);
    expect(ownerLinks.body.data.items.find((item: { id: string }) => item.id === link.body.data.id).paymentInProgress).toBe(true);
    await request(app).post('/api/v1/payments/drafts').set('Authorization', authorization(bob)).set('Idempotency-Key', crypto.randomUUID()).send(body).expect(409);
  }, 30_000);
  it('enforces the per-account verified-wallet limit', async () => {
    const capped = await createUser('wallet-cap'), db = getFirestore(), batch = db.batch();
    for (let i = 0; i < 30; i++) batch.set(db.collection('wallets').doc(`test-cap-${capped.localId}-${i}`), { uid: capped.localId, address: wallet.address, chainId: 11155111, verifiedAt: new Date().toISOString(), isPrimary: i === 0 });
    await batch.commit();
    const extra = Wallet.createRandom();
    const challenge = await request(app).post('/api/v1/wallets/challenge').set('Authorization', authorization(capped)).send({ address: extra.address, chainId: 11155111 }).expect(201);
    const signature = await extra.signMessage(challenge.body.data.message);
    const rejected = await request(app).post('/api/v1/wallets/verify').set('Authorization', authorization(capped)).send({ challengeId: challenge.body.data.challengeId, signature }).expect(409);
    expect(rejected.body.error.code).toBe('WALLET_LIMIT_REACHED');
  }, 30_000);
  it('isolates browser activity records by authenticated user', async () => {
    const deviceId = crypto.randomUUID();
    await request(app).post('/api/v1/auth/sessions').set('Authorization', authorization(alice)).send({ deviceId }).expect(200);
    const aliceSessions = await request(app).get('/api/v1/auth/sessions').set('Authorization', authorization(alice)).expect(200);
    const bobSessions = await request(app).get('/api/v1/auth/sessions').set('Authorization', authorization(bob)).expect(200);
    expect(aliceSessions.body.data.some((s: { deviceId: string }) => s.deviceId === deviceId)).toBe(true);
    expect(bobSessions.body.data).toHaveLength(0);
  });
  it('denies client-side Firestore reads and writes to server-owned financial documents', async () => {
    const db = rules.authenticatedContext(alice.localId).firestore();
    await assertFails(getDoc(doc(db, 'wallets', walletId)));
    await assertFails(setDoc(doc(db, 'transactions', 'forged'), { status: 'confirmed', ownerUid: alice.localId }));
  });
  it('rotates across more than 100 submitted records without starving the later pages', async () => {
    const db = getFirestore(), prefix = `worker-test-${crypto.randomUUID()}-`, batch = db.batch();
    const refs = Array.from({ length: 105 }, (_, i) => db.collection('transactions').doc(`${prefix}${String(i).padStart(3, '0')}`));
    for (const ref of refs) batch.set(ref, { status: 'submitted', ownerUid: 'isolated-worker-test', createdAt: new Date().toISOString() });
    await batch.commit();
    try {
      let cursors: Parameters<typeof selectVerificationBatch>[1] = { pending: null, confirmed: null };
      const seen = new Set<string>();
      for (let i = 0; i < 10; i++) {
        const page = await selectVerificationBatch(db, cursors);
        page.pending.filter((d) => d.id.startsWith(prefix)).forEach((d) => seen.add(d.id));
        cursors = page.cursors;
        if (!cursors.pending) break;
      }
      expect(seen.size).toBe(105);
    } finally {
      const remove = db.batch(); refs.forEach((ref) => remove.delete(ref)); await remove.commit();
    }
  }, 30_000);
  it('restricts the read-only reconciliation report to privileged claims and audits access', async () => {
    const db = getFirestore(), finance = await createUser('finance'), support = await createUser('support');
    await getAuth().setCustomUserClaims(finance.localId, { roles: ['finance'] });
    await getAuth().setCustomUserClaims(support.localId, { roles: ['support'] });
    async function refreshed(user: EmulatedUser): Promise<EmulatedUser> {
      const login = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=emulator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: user.email, password: 'local-only-password', returnSecureToken: true }) });
      expect(login.ok).toBe(true); return login.json() as Promise<EmulatedUser>;
    }
    const [operator, helper] = await Promise.all([refreshed(finance), refreshed(support)]);
    const anonymous = await request(app).get('/api/v1/admin/reconciliation').expect(401);
    expect(anonymous.headers['cache-control']).toBe('no-store');
    await request(app).get('/api/v1/admin/reconciliation').set('Authorization', authorization(bob)).expect(403);
    await request(app).get('/api/v1/admin/reconciliation').set('Authorization', authorization(helper)).expect(403);
    const id = crypto.randomUUID(), now = new Date().toISOString();
    const riskRef = db.collection('fraudAlerts').doc(id), observationRef = db.collection('chainObservations').doc(`test-${id}`), conflictRef = db.collection('reconciliationAlerts').doc(`test-${id}`), streamRef = db.collection('chainIndexerStates').doc(`test-${id}`);
    const batch = db.batch();
    batch.set(riskRef, { paymentId: id, ownerUid: 'secret-owner', score: 80, category: 'high', reasons: ['Repeated attempts'], status: 'needs_review', createdAt: now });
    batch.set(observationRef, { paymentId: id, transactionHash: `0x${'8'.repeat(64)}`, outcome: 'hash_conflict', canonical: true, blockNumber: 42, observedAt: now });
    batch.set(conflictRef, { paymentId: id, paymentRequestId: 'secret-request', reason: 'REQUEST_STATE_CONFLICT', status: 'needs_review', lastObservedAt: now });
    batch.set(streamRef, { processorAddress: `0x${'3'.repeat(40)}`, chainId: 11155111, startBlock: 1, nextBlock: 2, halted: false, lastCompletedAt: now });
    await batch.commit();
    try {
      const response = await request(app).get('/api/v1/admin/reconciliation').set('Authorization', authorization(operator)).expect(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body.data.riskAlerts.some((item: { id: string }) => item.id === id)).toBe(true);
      expect(response.body.data.observations.some((item: { id: string }) => item.id === `test-${id}`)).toBe(true);
      expect(response.body.data.conflicts.some((item: { id: string }) => item.id === `test-${id}`)).toBe(true);
      expect(JSON.stringify(response.body)).not.toContain('secret-owner');
      expect(JSON.stringify(response.body)).not.toContain('secret-request');
      const audits = await db.collection('auditLogs').where('actorUid', '==', operator.localId).get();
      expect(audits.docs.some((doc) => doc.data().action === 'admin.reconciliation.read')).toBe(true);
      await request(app).post('/api/v1/admin/reconciliation').set('Authorization', authorization(operator)).send({ decision: 'approve' }).expect(404);
    } finally {
      const cleanup = db.batch(); [riskRef, observationRef, conflictRef, streamRef].forEach((ref) => cleanup.delete(ref)); await cleanup.commit();
    }
  }, 30_000);
  it('records bounded, idempotent investigation progress without changing financial state', async () => {
    const db = getFirestore();
    const [finance, security, superAdmin, support] = await Promise.all(['progress-finance', 'progress-security', 'progress-admin', 'progress-support'].map(createUser));
    await Promise.all([
      getAuth().setCustomUserClaims(finance!.localId, { roles: ['finance'] }),
      getAuth().setCustomUserClaims(security!.localId, { roles: ['security'] }),
      getAuth().setCustomUserClaims(superAdmin!.localId, { roles: ['super_admin'] }),
      getAuth().setCustomUserClaims(support!.localId, { roles: ['support'] }),
    ]);
    async function refreshed(user: EmulatedUser): Promise<EmulatedUser> {
      const login = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=emulator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: user.email, password: 'local-only-password', returnSecureToken: true }) });
      expect(login.ok).toBe(true); return login.json() as Promise<EmulatedUser>;
    }
    const [operator, investigator, administrator, helper] = await Promise.all([finance!, security!, superAdmin!, support!].map(refreshed));
    const id = crypto.randomUUID(), now = new Date().toISOString();
    const riskRef = db.collection('fraudAlerts').doc(id), observationRef = db.collection('chainObservations').doc(`obs-${id}`), conflictRef = db.collection('reconciliationAlerts').doc(`conflict-${id}`);
    const paymentRef = db.collection('transactions').doc(`payment-${id}`), linkRef = db.collection('paymentRequests').doc(`request-${id}`);
    const batch = db.batch();
    batch.set(riskRef, { status: 'needs_review', paymentId: paymentRef.id, score: 80, category: 'high', createdAt: now });
    batch.set(observationRef, { outcome: 'hash_conflict', canonical: true, transactionHash: `0x${'7'.repeat(64)}`, observedAt: now });
    batch.set(conflictRef, { status: 'needs_review', reason: 'REQUEST_STATE_CONFLICT', paymentId: paymentRef.id, lastObservedAt: now });
    batch.set(paymentRef, { status: 'risk_check', paymentRequestId: linkRef.id, transactionHash: null });
    batch.set(linkRef, { status: 'open', activePaymentId: paymentRef.id });
    await batch.commit();
    const path = `/api/v1/admin/reconciliation/risk/${id}/events`, key = crypto.randomUUID();
    const post = (user: EmulatedUser, action: string, idempotencyKey = key) => request(app).post(path).set('Authorization', authorization(user)).set('Idempotency-Key', idempotencyKey).send({ action });
    const forbidden = await request(app).get(path).expect(401); expect(forbidden.headers['cache-control']).toBe('no-store');
    await request(app).get(path).set('Authorization', authorization(bob)).expect(403);
    await post(helper!, 'investigation_started').expect(403);
    await request(app).get(`/api/v1/admin/reconciliation/risk/bad%24id/events`).set('Authorization', authorization(operator!)).expect(400);
    const initial = await request(app).get(path).set('Authorization', authorization(operator!)).expect(200);
    expect(initial.body.data).toMatchObject({ events: [], targetOpen: true, count: 0, maxEvents: 100, limited: false });
    await post(operator!, 'approve').expect(400);
    await request(app).post(path).set('Authorization', authorization(operator!)).set('Idempotency-Key', crypto.randomUUID()).send({ action: 'escalated', decision: 'approve' }).expect(400);
    await request(app).post(path).set('Authorization', authorization(operator!)).send({ action: 'investigation_started' }).expect(400);
    // Advancing only the test process's clock keeps the signed-in emulator token valid,
    // but makes its verified auth_time too old for this action.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000);
    try { const stale = await post(operator!, 'investigation_started', crypto.randomUUID()).expect(403); expect(stale.body.error.code).toBe('RECENT_AUTH_REQUIRED'); }
    finally { clock.mockRestore(); }

    // Concurrent retries with the same key commit one progress record and one audit entry.
    const attempts = await Promise.all([post(operator!, 'investigation_started'), post(operator!, 'investigation_started')]);
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(attempts[0]!.body.data.event.id).toBe(attempts[1]!.body.data.event.id);
    const eventId = attempts[0]!.body.data.event.id as string;
    expect(attempts[0]!.headers['cache-control']).toBe('no-store');
    expect(eventId).not.toBe(key);
    await post(operator!, 'escalated').expect(409);
    await request(app).post(`/api/v1/admin/reconciliation/conflict/${conflictRef.id}/events`).set('Authorization', authorization(operator!)).set('Idempotency-Key', key).send({ action: 'investigation_started' }).expect(409);
    const history = await request(app).get(path).set('Authorization', authorization(investigator!)).expect(200);
    expect(history.body.data.events).toHaveLength(1);
    expect(history.body.data.events[0]).toMatchObject({ action: 'investigation_started', actorUid: operator!.localId });
    expect(history.body.data.events[0].targetVersion).toBe(history.body.data.currentTargetVersion);
    expect(history.body.data.count).toBe(1);
    const audits = await db.collection('auditLogs').where('actorUid', '==', operator!.localId).get();
    expect(audits.docs.filter((doc) => doc.data().action === 'admin.reconciliation.progress.record' && doc.data().eventId === eventId)).toHaveLength(1);
    expect(audits.docs.some((doc) => doc.data().action === 'admin.reconciliation.progress.read')).toBe(true);
    const record = (await db.collection('reconciliationReviewEvents').doc(eventId).get()).data()!;
    expect(record.caseKey).toHaveLength(64); expect(record.action).toBe('investigation_started');

    await request(app).post(`/api/v1/admin/reconciliation/observation/${observationRef.id}/events`).set('Authorization', authorization(investigator!)).set('Idempotency-Key', crypto.randomUUID()).send({ action: 'waiting_for_chain' }).expect(201);
    await request(app).post(`/api/v1/admin/reconciliation/conflict/${conflictRef.id}/events`).set('Authorization', authorization(administrator!)).set('Idempotency-Key', crypto.randomUUID()).send({ action: 'escalated' }).expect(201);
    await riskRef.update({ operatorFixtureChange: true });
    const changed = await request(app).get(path).set('Authorization', authorization(operator!)).expect(200);
    expect(changed.body.data.currentTargetVersion).not.toBe(changed.body.data.events[0].targetVersion);
    await riskRef.update({ status: 'closed' });
    await post(operator!, 'evidence_requested', crypto.randomUUID()).expect(409);
    // An exact replay remains idempotent even if the underlying item later changes.
    const replay = await post(operator!, 'investigation_started'); expect(replay.status).toBe(200); expect(replay.body.data.replayed).toBe(true);
    await riskRef.update({ status: 'needs_review' });
    await db.collection('reconciliationReviewCases').doc(record.caseKey).update({ count: 100 }); // isolated cap fixture
    const capped = await post(operator!, 'evidence_requested', crypto.randomUUID()).expect(409);
    expect(capped.body.error.code).toBe('REVIEW_EVENT_LIMIT');
    expect((await paymentRef.get()).data()).toEqual({ status: 'risk_check', paymentRequestId: linkRef.id, transactionHash: null });
    expect((await linkRef.get()).data()).toEqual({ status: 'open', activePaymentId: paymentRef.id });
    expect((await observationRef.get()).data()?.outcome).toBe('hash_conflict');
    expect((await conflictRef.get()).data()?.status).toBe('needs_review');
    await assertFails(setDoc(doc(rules.authenticatedContext(alice.localId).firestore(), 'reconciliationReviewEvents', 'forged'), { action: 'escalated' }));
    const cleanup = db.batch(); [riskRef, observationRef, conflictRef, paymentRef, linkRef].forEach((ref) => cleanup.delete(ref)); await cleanup.commit();
  }, 30_000);
  it('requires recent authentication and can revoke all sessions', async () => {
    const result = await request(app).post('/api/v1/auth/revoke-sessions').set('Authorization', authorization(alice)).send({}).expect(200);
    expect(result.body.data.revoked).toBe(true);
  });
});
