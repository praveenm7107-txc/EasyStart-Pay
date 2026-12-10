import { Router } from 'express';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { invoiceCreateSchema, SEPOLIA_CHAIN_ID, type InvoiceRecord, type InvoiceStatus } from '@easystart/shared';
import { firestore } from '../config/firebase.js';
import { authenticate, principal } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import { requestNetworkMode } from '../services/chain.js';
import { getWallets } from './wallets.js';

export const invoicesRouter = Router();
invoicesRouter.use(authenticate);

function computeStatus(data: FirebaseFirestore.DocumentData, requestStatus?: string): InvoiceStatus {
  if (requestStatus === 'paid' || data.status === 'paid') return 'paid';
  if (data.status === 'cancelled') return 'cancelled';
  if (data.status === 'sent') {
    const dueMs = Date.parse(`${data.dueDate}T23:59:59.999Z`);
    if (Number.isFinite(dueMs) && dueMs < Date.now()) return 'overdue';
    return 'sent';
  }
  return 'draft';
}

function toInvoice(id: string, data: FirebaseFirestore.DocumentData, requestStatus?: string): InvoiceRecord {
  return {
    id,
    invoiceNumber: String(data.invoiceNumber ?? id.slice(0, 8).toUpperCase()),
    ownerUid: String(data.ownerUid),
    clientName: String(data.clientName ?? ''),
    clientEmail: String(data.clientEmail ?? ''),
    amountBaseUnits: String(data.amountBaseUnits),
    description: String(data.description ?? ''),
    dueDate: String(data.dueDate ?? ''),
    status: computeStatus(data, requestStatus),
    paymentRequestId: data.paymentRequestId ?? null,
    createdAt: String(data.createdAt ?? ''),
    updatedAt: String(data.updatedAt ?? data.createdAt ?? ''),
  };
}

function requestExpiryIso(dueDate: string): string {
  const dueEnd = Date.parse(`${dueDate}T23:59:59.999Z`);
  const minExpiry = Date.now() + 24 * 3600_000;
  const maxExpiry = Date.now() + 168 * 3600_000;
  const target = Number.isFinite(dueEnd) ? Math.min(Math.max(dueEnd, minExpiry), maxExpiry) : minExpiry;
  return new Date(target).toISOString();
}

invoicesRouter.get('/', async (req, res) => {
  const uid = principal(req).uid;
  const db = firestore();
  const snap = await db.collection('invoices').where('ownerUid', '==', uid).limit(100).get();
  const docs = [...snap.docs].sort((a, b) => String(b.data().createdAt ?? '').localeCompare(String(a.data().createdAt ?? '')));
  const reqIds = [...new Set(docs.map((d) => d.data().paymentRequestId).filter((v): v is string => typeof v === 'string'))];
  const reqStatuses = new Map<string, string>();
  if (reqIds.length) {
    const reqSnaps = await Promise.all(reqIds.map((id) => db.collection('paymentRequests').doc(id).get()));
    reqSnaps.forEach((s) => { if (s.exists) reqStatuses.set(s.id, String(s.data()?.status ?? '')); });
  }
  res.json({
    success: true,
    data: { items: docs.map((d) => toInvoice(d.id, d.data(), d.data().paymentRequestId ? reqStatuses.get(d.data().paymentRequestId) : undefined)) },
  });
});

invoicesRouter.post('/', async (req, res) => {
  const uid = principal(req).uid;
  const input = invoiceCreateSchema.parse(req.body);
  const key = z.string().uuid().parse(req.header('Idempotency-Key'));
  const db = firestore();
  const id = randomUUID();
  const now = new Date().toISOString();
  const invoiceNumber = `INV-${randomBytes(3).toString('hex').toUpperCase()}`;

  const mode = requestNetworkMode(req);
  const wallets = input.sendImmediately ? await getWallets(uid) : [];
  const modeWallets = wallets.filter((w) => (w.mode ?? 'local') === mode && w.chainId === SEPOLIA_CHAIN_ID);
  const wallet = modeWallets.find((w) => w.isPrimary) ?? modeWallets[0];
  const paymentRequestId = input.sendImmediately && wallet ? randomBytes(18).toString('base64url') : null;
  const status: InvoiceStatus = paymentRequestId ? 'sent' : 'draft';

  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const idemRef = db.collection('idempotencyKeys').doc(createHash('sha256').update(`${uid}:invoice:${key}`).digest('hex'));

  const result = await db.runTransaction(async (tx) => {
    const existing = await tx.get(idemRef);
    if (existing.exists) {
      if (existing.data()?.payloadHash !== hash) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used with different invoice details.');
      const prior = await tx.get(db.collection('invoices').doc(existing.data()!.resourceId));
      if (!prior.exists) throw new ApiError(409, 'IDEMPOTENCY_INCONSISTENT', 'The original invoice is unavailable.');
      return toInvoice(prior.id, prior.data()!);
    }

    if (paymentRequestId && wallet) {
      tx.create(db.collection('paymentRequests').doc(paymentRequestId), {
        ownerUid: uid,
        walletAddress: wallet.address,
        chainId: SEPOLIA_CHAIN_ID,
        amountBaseUnits: input.amountBaseUnits,
        description: `${invoiceNumber}${input.description ? ` · ${input.description}` : ''}`.slice(0, 140),
        status: 'open',
        createdAt: now,
        expiresAt: requestExpiryIso(input.dueDate),
        activePaymentId: null,
      });
    }

    const data = {
      invoiceNumber,
      ownerUid: uid,
      clientName: input.clientName,
      clientEmail: input.clientEmail,
      amountBaseUnits: input.amountBaseUnits,
      description: input.description,
      dueDate: input.dueDate,
      status,
      paymentRequestId,
      createdAt: now,
      updatedAt: now,
    };
    tx.create(db.collection('invoices').doc(id), data);
    tx.create(idemRef, { ownerUid: uid, scope: 'invoice', payloadHash: hash, resourceId: id, createdAt: now });
    return toInvoice(id, data);
  });

  res.status(201).json({ success: true, data: result });
});

invoicesRouter.post('/:id/send', async (req, res) => {
  const uid = principal(req).uid;
  const id = z.string().uuid().parse(req.params.id);
  const mode = requestNetworkMode(req);
  const wallets = await getWallets(uid);
  const modeWallets = wallets.filter((w) => (w.mode ?? 'local') === mode && w.chainId === SEPOLIA_CHAIN_ID);
  const wallet = modeWallets.find((w) => w.isPrimary) ?? modeWallets[0];
  if (!wallet) throw new ApiError(409, 'VERIFIED_WALLET_REQUIRED', `Connect a ${mode === 'sepolia' ? 'Sepolia' : 'Ethereum'} wallet before sending an invoice.`);

  const db = firestore();
  const invRef = db.collection('invoices').doc(id);
  const updated = await db.runTransaction(async (tx) => {
    const snap = await tx.get(invRef);
    const data = snap.data();
    if (!data || data.ownerUid !== uid) throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    if (data.status === 'paid' || data.status === 'cancelled') throw new ApiError(409, 'INVOICE_CLOSED', 'This invoice can no longer be sent.');
    if (data.paymentRequestId) return toInvoice(id, data);

    const now = new Date().toISOString();
    const paymentRequestId = randomBytes(18).toString('base64url');
    tx.create(db.collection('paymentRequests').doc(paymentRequestId), {
      ownerUid: uid,
      walletAddress: wallet.address,
      chainId: SEPOLIA_CHAIN_ID,
      amountBaseUnits: data.amountBaseUnits,
      description: `${data.invoiceNumber}${data.description ? ` · ${data.description}` : ''}`.slice(0, 140),
      status: 'open',
      createdAt: now,
      expiresAt: requestExpiryIso(String(data.dueDate)),
      activePaymentId: null,
    });
    tx.update(invRef, { status: 'sent', paymentRequestId, updatedAt: now });
    return toInvoice(id, { ...data, status: 'sent', paymentRequestId, updatedAt: now });
  });
  res.json({ success: true, data: updated });
});

invoicesRouter.post('/:id/cancel', async (req, res) => {
  const uid = principal(req).uid;
  const id = z.string().uuid().parse(req.params.id);
  const db = firestore();
  const invRef = db.collection('invoices').doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(invRef);
    const data = snap.data();
    if (!data || data.ownerUid !== uid) throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    if (data.status === 'paid') throw new ApiError(409, 'INVOICE_PAID', 'A paid invoice cannot be cancelled.');
    if (data.status === 'cancelled') return;
    if (data.paymentRequestId) {
      const reqRef = db.collection('paymentRequests').doc(String(data.paymentRequestId));
      const reqSnap = await tx.get(reqRef);
      const reqData = reqSnap.data();
      if (reqData?.activePaymentId) throw new ApiError(409, 'PAYMENT_IN_PROGRESS', 'A payment for this invoice is in progress.');
      if (reqData?.status === 'open') tx.update(reqRef, { status: 'cancelled', cancelledAt: new Date().toISOString() });
    }
    tx.update(invRef, { status: 'cancelled', updatedAt: new Date().toISOString() });
  });
  res.json({ success: true, data: { cancelled: true } });
});
