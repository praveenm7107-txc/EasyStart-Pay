import { Router } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { firestore, firebaseAuth } from '../config/firebase.js';
import { authenticate, principal, requireRecentAuth } from '../middleware/auth.js';
import { LOCAL_BALANCES_COLLECTION } from '../services/localBalanceStore.js';
import { logger } from '../services/logger.js';

async function deleteDocRefsInBatches(refs: FirebaseFirestore.DocumentReference[]) {
  const db = firestore();
  for (let i = 0; i < refs.length; i += 400) {
    const batch = db.batch();
    for (const ref of refs.slice(i, i + 400)) {
      batch.delete(ref);
    }
    await batch.commit();
  }
}

export const authRouter = Router();
authRouter.use(authenticate);
authRouter.get('/me', (req, res) => { const { authTime: _authTime, ...current } = principal(req); res.json({ success: true, data: current }); });
// Device IDs are non-secret browser identifiers for a user-visible activity list, never authentication factors.
authRouter.post('/sessions', async (req, res) => {
  const { deviceId } = z.object({ deviceId: z.string().uuid() }).strict().parse(req.body);
  const uid = principal(req).uid;
  const id = createHash('sha256').update(`${uid}:${deviceId}`).digest('hex');
  const now = new Date().toISOString();
  await firestore().collection('deviceSessions').doc(id).set({ uid, deviceId, userAgent: (req.get('user-agent') || 'Unknown browser').slice(0, 160), lastSeenAt: now }, { merge: true });
  res.json({ success: true, data: { registered: true } });
});
authRouter.get('/sessions', async (req, res) => {
  const snapshot = await firestore().collection('deviceSessions').where('uid', '==', principal(req).uid).limit(50).get();
  const sessions = snapshot.docs.map((d) => ({ id: d.id, deviceId: d.data().deviceId, userAgent: d.data().userAgent, lastSeenAt: d.data().lastSeenAt })).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  res.json({ success: true, data: sessions });
});
authRouter.post('/revoke-sessions', async (req, res) => {
  const current = principal(req);
  requireRecentAuth(current, 'Please reauthenticate before signing out all devices.');
  const audit = await firestore().collection('auditLogs').add({ actorUid: current.uid, action: 'auth.sessions.revoke_all', targetUid: current.uid, state: 'requested', createdAt: new Date().toISOString() });
  await firebaseAuth().revokeRefreshTokens(current.uid);
  await audit.update({ state: 'completed', completedAt: new Date().toISOString() });
  res.json({ success: true, data: { revoked: true } });
});
authRouter.delete('/account', async (req, res) => {
  const current = principal(req);
  requireRecentAuth(current, 'Please reauthenticate before permanently deleting your account.');
  const db = firestore();
  const uid = current.uid;

  const [
    walletsSnap,
    challengesSnap,
    sessionsSnap,
    requestsSnap,
    invoicesSnap,
    txSnap,
    fraudSnap,
    faucetSnap,
    localBalancesSnap,
  ] = await Promise.all([
    db.collection('wallets').where('uid', '==', uid).get(),
    db.collection('walletChallenges').where('uid', '==', uid).get(),
    db.collection('deviceSessions').where('uid', '==', uid).get(),
    db.collection('paymentRequests').where('ownerUid', '==', uid).get(),
    db.collection('invoices').where('ownerUid', '==', uid).get(),
    db.collection('transactions').where('ownerUid', '==', uid).get(),
    db.collection('fraudAlerts').where('ownerUid', '==', uid).get(),
    db.collection('faucetClaims').where('uid', '==', uid).get(),
    db.collection(LOCAL_BALANCES_COLLECTION).where('uid', '==', uid).get(),
  ]);

  const refs = new Map<string, FirebaseFirestore.DocumentReference>();
  const addRef = (ref: FirebaseFirestore.DocumentReference) => refs.set(ref.path, ref);

  addRef(db.collection('users').doc(uid));
  addRef(db.collection('faucetClaims').doc(uid));

  for (const doc of walletsSnap.docs) {
    addRef(doc.ref);
    const data = doc.data();
    if (data.chainId && typeof data.address === 'string') {
      addRef(db.collection('walletOwners').doc(`${data.chainId}_${data.address.toLowerCase()}`));
      addRef(db.collection(LOCAL_BALANCES_COLLECTION).doc(data.address.toLowerCase()));
    }
  }
  for (const doc of challengesSnap.docs) addRef(doc.ref);
  for (const doc of sessionsSnap.docs) addRef(doc.ref);
  for (const doc of requestsSnap.docs) addRef(doc.ref);
  for (const doc of invoicesSnap.docs) addRef(doc.ref);
  for (const doc of fraudSnap.docs) addRef(doc.ref);
  for (const doc of faucetSnap.docs) addRef(doc.ref);
  for (const doc of localBalancesSnap.docs) addRef(doc.ref);
  for (const doc of txSnap.docs) {
    addRef(doc.ref);
    const data = doc.data();
    if (data.chainId && typeof data.transactionHash === 'string' && data.transactionHash) {
      addRef(db.collection('transactionHashes').doc(`${data.chainId}_${data.transactionHash.toLowerCase()}`));
    }
  }

  await deleteDocRefsInBatches([...refs.values()]);
  await firebaseAuth().deleteUser(uid);
  logger.info({ action: 'auth.account.deleted' }, 'Permanently deleted user account and Firestore records');
  res.json({ success: true, data: { deleted: true } });
});
