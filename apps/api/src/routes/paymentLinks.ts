import { Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { paymentRequestSchema, SEPOLIA_CHAIN_ID, type PaymentRequestRecord } from '@easystart/shared';
import { firestore } from '../config/firebase.js';
import { authenticate, principal } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import { requestNetworkMode } from '../services/chain.js';
import { getWallets } from './wallets.js';

export const paymentLinksRouter = Router();
export const qrRouter = Router();
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{24}$/);
function toRequest(id: string, data: FirebaseFirestore.DocumentData): PaymentRequestRecord {
  return { id, ownerUid: data.ownerUid, walletAddress: data.walletAddress, amountBaseUnits: data.amountBaseUnits ?? null, description: data.description ?? '', status: data.status === 'open' && Date.parse(data.expiresAt) <= Date.now() ? 'expired' : data.status, paymentInProgress: Boolean(data.activePaymentId), createdAt: data.createdAt, expiresAt: data.expiresAt };
}
paymentLinksRouter.use(authenticate);
paymentLinksRouter.get('/', async (req, res) => {
  const snap = await firestore().collection('paymentRequests').where('ownerUid', '==', principal(req).uid).orderBy('createdAt', 'desc').limit(100).get();
  res.json({ success: true, data: { items: snap.docs.map((doc) => toRequest(doc.id, doc.data())), limited: snap.size === 100 } });
});
paymentLinksRouter.post('/', async (req, res) => {
  const input = paymentRequestSchema.parse(req.body), uid = principal(req).uid, mode = requestNetworkMode(req);
  const key = z.string().uuid().parse(req.header('Idempotency-Key'));
  const wallets = await getWallets(uid);
  const modeWallets = wallets.filter((w) => (w.mode ?? 'local') === mode && w.chainId === SEPOLIA_CHAIN_ID);
  const wallet = modeWallets.find((w) => w.isPrimary) ?? modeWallets[0];
  if (!wallet) throw new ApiError(409, 'VERIFIED_WALLET_REQUIRED', `Connect and verify a ${mode === 'sepolia' ? 'Sepolia' : 'Ethereum'} wallet before creating a request.`);
  const db = firestore(), id = randomBytes(18).toString('base64url'), createdAt = new Date().toISOString(), expiresAt = new Date(Date.now() + input.expiresInHours * 3600_000).toISOString();
  const data = { ownerUid: uid, walletAddress: wallet.address, chainId: SEPOLIA_CHAIN_ID, amountBaseUnits: input.amountBaseUnits ?? null, description: input.description, status: 'open', createdAt, expiresAt, activePaymentId: null };
  const hash = createHash('sha256').update(JSON.stringify({ ...input, walletAddress: wallet.address })).digest('hex');
  const idem = db.collection('idempotencyKeys').doc(createHash('sha256').update(`${uid}:payment-link:${key}`).digest('hex'));
  const result = await db.runTransaction(async (tx) => {
    const existing = await tx.get(idem);
    if (existing.exists) {
      if (existing.data()?.payloadHash !== hash) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used with different details.');
      const prior = await tx.get(db.collection('paymentRequests').doc(existing.data()!.resourceId));
      if (!prior.exists) throw new ApiError(409, 'IDEMPOTENCY_INCONSISTENT', 'The original request is unavailable.');
      return toRequest(prior.id, prior.data()!);
    }
    tx.create(db.collection('paymentRequests').doc(id), data);
    tx.create(idem, { ownerUid: uid, scope: 'payment-link', payloadHash: hash, resourceId: id, createdAt });
    return toRequest(id, data);
  });
  res.status(201).json({ success: true, data: result });
});
paymentLinksRouter.post('/:id/cancel', async (req, res) => {
  const id = idSchema.parse(req.params.id), uid = principal(req).uid, db = firestore();
  await db.runTransaction(async (tx) => {
    const ref = db.collection('paymentRequests').doc(id), snap = await tx.get(ref), data = snap.data();
    if (!data || data.ownerUid !== uid) throw new ApiError(404, 'REQUEST_NOT_FOUND', 'Payment request not found.');
    if (data.status !== 'open') throw new ApiError(409, 'REQUEST_NOT_OPEN', 'This payment request is no longer open.');
    if (data.activePaymentId) throw new ApiError(409, 'PAYMENT_IN_PROGRESS', 'A payment is in progress. Wait for it to resolve before cancelling.');
    tx.update(ref, { status: 'cancelled', cancelledAt: new Date().toISOString() });
  });
  res.json({ success: true, data: { cancelled: true } });
});
qrRouter.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
// Anyone holding the high-entropy request ID may view its limited payment details.
// No UID or private customer data is returned. This endpoint never trusts a QR payload as a payment.
qrRouter.get('/:id', async (req, res) => {
  const id = idSchema.parse(req.params.id), snap = await firestore().collection('paymentRequests').doc(id).get(), data = snap.data();
  if (!data) throw new ApiError(404, 'REQUEST_NOT_FOUND', 'This payment request does not exist.');
  const request = toRequest(id, data);
  if (request.status !== 'open') throw new ApiError(410, 'REQUEST_NOT_OPEN', 'This payment request has expired or is no longer available.');
  if (data.activePaymentId) throw new ApiError(409, 'PAYMENT_IN_PROGRESS', 'A payment for this request is being reconciled. Please do not pay it again.');
  res.json({ success: true, data: { id, walletAddress: request.walletAddress, amountBaseUnits: request.amountBaseUnits, description: request.description, expiresAt: request.expiresAt, chainId: SEPOLIA_CHAIN_ID, status: request.status } });
});
