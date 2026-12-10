import { Router } from 'express';
import { firestore } from '../config/firebase.js';
import { authenticate, principal } from '../middleware/auth.js';

export const usersRouter = Router();
usersRouter.use(authenticate);
usersRouter.get('/me', async (req, res) => {
  const current = principal(req);
  const ref = firestore().collection('users').doc(current.uid);
  const snapshot = await ref.get();
  const existing = snapshot.data();
  const now = new Date().toISOString();
  const nextProfile = {
    uid: current.uid,
    email: current.email,
    emailVerified: current.emailVerified,
    phoneNumber: current.phoneNumber ?? null,
    displayName: current.displayName ?? null,
  };
  if (!snapshot.exists) {
    await ref.set({ ...nextProfile, createdAt: now, updatedAt: now }, { merge: true });
  } else if (
    existing?.email !== nextProfile.email ||
    existing?.emailVerified !== nextProfile.emailVerified ||
    (existing?.phoneNumber ?? null) !== nextProfile.phoneNumber ||
    (existing?.displayName ?? null) !== nextProfile.displayName
  ) {
    await ref.set({ ...nextProfile, updatedAt: now }, { merge: true });
  }
  res.json({
    success: true,
    data: {
      ...nextProfile,
      roles: current.roles,
      createdAt: existing?.createdAt ?? now,
    },
  });
});
