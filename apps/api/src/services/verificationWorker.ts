import { FieldPath, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { firebaseCredentialStatus, firestore } from '../config/firebase.js';
import { env } from '../config/env.js';
import { logger } from './logger.js';
import { verifyPayment } from './verifyPayment.js';

type Cursors = { pending: QueryDocumentSnapshot | null; confirmed: QueryDocumentSnapshot | null };

/** Bound each poll but rotate through all pages instead of starving records after the first 100. */
export async function selectVerificationBatch(db: Firestore, cursors: Cursors, now = Date.now()) {
  let pendingQuery = db.collection('transactions').where('status', 'in', ['submitted', 'confirming']).orderBy(FieldPath.documentId()).limit(100);
  let confirmedQuery = db.collection('transactions').where('status', '==', 'confirmed').where('confirmedAt', '>=', new Date(now - 24 * 60 * 60_000).toISOString()).orderBy('confirmedAt').orderBy(FieldPath.documentId()).limit(100);
  if (cursors.pending) pendingQuery = pendingQuery.startAfter(cursors.pending);
  if (cursors.confirmed) confirmedQuery = confirmedQuery.startAfter(cursors.confirmed);
  const [pending, confirmed] = await Promise.all([pendingQuery.get(), confirmedQuery.get()]);
  return {
    pending: pending.docs,
    confirmed: confirmed.docs,
    cursors: { pending: pending.size === 100 ? pending.docs.at(-1) ?? null : null, confirmed: confirmed.size === 100 ? confirmed.docs.at(-1) ?? null : null },
  };
}

/** Polls recorded submissions; the separate experimental scanner handles some lost hashes. */
export function startVerificationWorker() {
  if (!env.chainWorkerEnabled) return;
  if (!env.firebaseEnabled || !firebaseCredentialStatus().ready || (!env.sepoliaRpcUrl && !env.localFaucetUrl) || (!env.paymentProcessor && !env.localProcessor)) { logger.warn('Chain verification worker disabled because required configuration is missing'); return; }
  let running = false;
  let cursors: Cursors = { pending: null, confirmed: null };
  const poll = async () => {
    if (running) return; running = true;
    try {
      const batch = await selectVerificationBatch(firestore(), cursors);
      const ids = [...new Set([...batch.pending, ...batch.confirmed].map((doc) => doc.id))];
      for (const id of ids) {
        try { await verifyPayment(id); }
        catch (error) { logger.warn({ paymentId: id, code: (error as { code?: string }).code ?? 'VERIFY_FAILED' }, 'Payment verification will be retried'); }
      }
      cursors = batch.cursors;
    } catch (error) { logger.error({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Chain verification worker failed'); }
    finally { running = false; }
  };
  void poll(); const timer = setInterval(() => void poll(), 30_000); timer.unref();
  logger.info('Chain verification worker started');
}
