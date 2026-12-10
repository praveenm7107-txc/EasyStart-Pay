import { Router } from 'express';
import { z } from 'zod';
import { firestore } from '../config/firebase.js';
import { authenticate, principal } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import { requestNetworkMode } from '../services/chain.js';
import { toTransaction } from './dashboard.js';

export const transactionsRouter = Router();
transactionsRouter.use(authenticate);
transactionsRouter.get('/', async (req, res) => {
  const { cursor, limit } = z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(25) }).parse(req.query);
  const filterByMode = Boolean(req.header('X-Network-Mode') || req.query.mode);
  const mode = requestNetworkMode(req);
  const uid = principal(req).uid, collection = firestore().collection('transactions');
  const fetchLimit = filterByMode ? Math.min(200, Math.max(limit * 3, 50)) : limit + 1;
  let query: FirebaseFirestore.Query = collection.where('participantUids', 'array-contains', uid).orderBy('createdAt', 'desc').orderBy('__name__', 'desc').limit(fetchLimit);
  if (cursor) {
    const doc = await collection.doc(cursor).get();
    if (!doc.exists || !Array.isArray(doc.data()?.participantUids) || !doc.data()?.participantUids.includes(uid)) throw new ApiError(400, 'INVALID_CURSOR', 'This page is no longer available.');
    query = query.startAfter(doc);
  }
  const snapshot = await query.get();
  const matched = filterByMode ? snapshot.docs.filter((d) => (d.data().networkMode ?? 'local') === mode) : snapshot.docs;
  const docs = matched.slice(0, limit);
  res.json({ success: true, data: { items: docs.map((d) => toTransaction(d.id, d.data(), uid)), nextCursor: matched.length > limit ? docs.at(-1)?.id ?? null : null } });
});
transactionsRouter.get('/:id', async (req, res) => {
  const uid = principal(req).uid, doc = await firestore().collection('transactions').doc(req.params.id).get(), data = doc.data();
  if (!data || !Array.isArray(data.participantUids) || !data.participantUids.includes(uid)) throw new ApiError(404, 'TRANSACTION_NOT_FOUND', 'Transaction not found.');
  res.json({ success: true, data: toTransaction(doc.id, data, uid) });
});
