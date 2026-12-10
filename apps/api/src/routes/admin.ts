import { createHash } from 'node:crypto';
import { Router } from 'express';
import type { DocumentData, DocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';
import { firestore } from '../config/firebase.js';
import { authenticate, principal, requireRecentAuth, requireRole } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';

/** Operational visibility and non-financial investigation progress only. */
export const adminRouter = Router();
adminRouter.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
adminRouter.use(authenticate, requireRole('finance', 'security', 'super_admin'));
const pageSize = 50;
const progressPageSize = 20;
const maxProgressEvents = 100;
const exceptionOutcomes = ['unmatched', 'ambiguous', 'event_mismatch', 'transaction_mismatch', 'hash_conflict', 'state_conflict', 'risk_review_required', 'malformed'];
const text = (value: unknown, max = 200): string | null => typeof value === 'string' ? value.slice(0, max) : null;

adminRouter.get('/reconciliation', async (req, res) => {
  const db = firestore();
  const [risk, observations, conflicts, streams] = await Promise.all([
    db.collection('fraudAlerts').where('status', '==', 'needs_review').orderBy('createdAt', 'desc').limit(pageSize + 1).get(),
    db.collection('chainObservations').where('outcome', 'in', exceptionOutcomes).orderBy('observedAt', 'desc').limit(pageSize + 1).get(),
    db.collection('reconciliationAlerts').where('status', '==', 'needs_review').orderBy('lastObservedAt', 'desc').limit(pageSize + 1).get(),
    db.collection('chainIndexerStates').limit(11).get(),
  ]);
  const data = {
    riskAlerts: risk.docs.slice(0, pageSize).map((doc) => { const d = doc.data(); return { id: doc.id, paymentId: text(d.paymentId), score: typeof d.score === 'number' ? d.score : null, category: text(d.category, 30), reasons: Array.isArray(d.reasons) ? d.reasons.filter((v: unknown): v is string => typeof v === 'string').slice(0, 10).map((v: string) => v.slice(0, 300)) : [], createdAt: text(d.createdAt, 40) }; }),
    observations: observations.docs.slice(0, pageSize).map((doc) => { const d = doc.data(); return { id: doc.id, paymentId: text(d.paymentId), transactionHash: text(d.transactionHash, 66), blockNumber: typeof d.blockNumber === 'number' ? d.blockNumber : null, outcome: text(d.outcome, 50), canonical: d.canonical === true, observedAt: text(d.observedAt, 40) }; }),
    conflicts: conflicts.docs.slice(0, pageSize).map((doc) => { const d = doc.data(); return { id: doc.id, paymentId: text(d.paymentId), reason: text(d.reason, 100), lastObservedAt: text(d.lastObservedAt, 40) }; }),
    indexers: streams.docs.slice(0, 10).map((doc) => { const d = doc.data(); return { id: doc.id, processorAddress: text(d.processorAddress, 42), chainId: typeof d.chainId === 'number' ? d.chainId : null, startBlock: typeof d.startBlock === 'number' ? d.startBlock : null, nextBlock: typeof d.nextBlock === 'number' ? d.nextBlock : null, halted: d.halted === true, haltReason: text(d.haltReason, 100), lastCompletedAt: text(d.lastCompletedAt, 40), lastReorgAt: text(d.lastReorgAt, 40) }; }),
    limited: { riskAlerts: risk.size > pageSize, observations: observations.size > pageSize, conflicts: conflicts.size > pageSize, indexers: streams.size > 10 },
  };
  // Fail closed if the audit entry cannot be stored; never include tokens, URLs or request bodies.
  await db.collection('auditLogs').add({ actorUid: principal(req).uid, action: 'admin.reconciliation.read', state: 'completed', createdAt: new Date().toISOString() });
  res.json({ success: true, data });
});

const caseParams = z.object({ kind: z.enum(['risk', 'observation', 'conflict']), id: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/) }).strict();
const progressBody = z.object({ action: z.enum(['investigation_started', 'evidence_requested', 'escalated', 'waiting_for_chain']) }).strict();
type CaseKind = z.infer<typeof caseParams>['kind'];
const caseCollection: Record<CaseKind, string> = { risk: 'fraudAlerts', observation: 'chainObservations', conflict: 'reconciliationAlerts' };
const digest = (input: string) => createHash('sha256').update(input).digest('hex');
const caseKey = (kind: CaseKind, id: string) => digest(`${kind}\0${id}`);
function versionOf(snapshot: DocumentSnapshot<DocumentData>): string | null {
  const time = snapshot.updateTime;
  return time ? `${time.seconds}:${time.nanoseconds}` : null;
}
function actionable(kind: CaseKind, data: DocumentData | undefined): boolean {
  return !!data && (kind === 'observation' ? exceptionOutcomes.includes(data.outcome) : data.status === 'needs_review');
}
function progressEvent(snapshot: DocumentSnapshot<DocumentData>) {
  const data = snapshot.data() ?? {};
  return { id: snapshot.id, action: text(data.action, 40), actorUid: text(data.actorUid, 128), createdAt: text(data.createdAt, 40), targetVersion: text(data.targetVersion, 50) };
}

/** The latest 20 entries, not an exhaustive case history. Every successful read is audited. */
adminRouter.get('/reconciliation/:kind/:id/events', async (req, res) => {
  const { kind, id } = caseParams.parse(req.params), db = firestore(), key = caseKey(kind, id);
  const [target, history, counter] = await Promise.all([
    db.collection(caseCollection[kind]).doc(id).get(),
    db.collection('reconciliationReviewEvents').where('caseKey', '==', key).orderBy('createdAt', 'desc').limit(progressPageSize + 1).get(),
    db.collection('reconciliationReviewCases').doc(key).get(),
  ]);
  if (!target.exists) throw new ApiError(404, 'REVIEW_CASE_NOT_FOUND', 'This review item is no longer available.');
  const rawCount = counter.data()?.count;
  const count = rawCount === undefined ? 0 : Number.isSafeInteger(rawCount) && rawCount >= 0 && rawCount <= maxProgressEvents ? rawCount as number : null;
  await db.collection('auditLogs').add({ actorUid: principal(req).uid, action: 'admin.reconciliation.progress.read', caseKey: key, state: 'completed', createdAt: new Date().toISOString() });
  res.json({ success: true, data: { events: history.docs.slice(0, progressPageSize).map(progressEvent), limited: history.size > progressPageSize, currentTargetVersion: versionOf(target), targetOpen: actionable(kind, target.data()), count, maxEvents: maxProgressEvents } });
});

/**
 * Record a controlled progress marker and its audit entry atomically. No free text,
 * risk decision, alert resolution, transaction mutation, or request unlock is allowed.
 * A key is scoped to the verified actor, not trusted client-supplied identity.
 */
adminRouter.post('/reconciliation/:kind/:id/events', async (req, res) => {
  const { kind, id } = caseParams.parse(req.params), { action } = progressBody.parse(req.body);
  const idempotencyKey = z.string().uuid().parse(req.header('Idempotency-Key'));
  const actor = principal(req); requireRecentAuth(actor, 'Please reauthenticate before recording an investigation update.');
  const db = firestore(), key = caseKey(kind, id);
  const eventRef = db.collection('reconciliationReviewEvents').doc(digest(`${actor.uid}\0review-progress\0${idempotencyKey.toLowerCase()}`));
  const targetRef = db.collection(caseCollection[kind]).doc(id), counterRef = db.collection('reconciliationReviewCases').doc(key);
  const auditRef = db.collection('auditLogs').doc(), now = new Date().toISOString();
  const result = await db.runTransaction(async (tx) => {
    const [existing, target, counter] = await Promise.all([tx.get(eventRef), tx.get(targetRef), tx.get(counterRef)]);
    if (existing.exists) {
      if (existing.data()?.caseKey !== key || existing.data()?.action !== action) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This key was already used for a different investigation update.');
      return { event: progressEvent(existing), replayed: true };
    }
    if (!target.exists) throw new ApiError(404, 'REVIEW_CASE_NOT_FOUND', 'This review item is no longer available.');
    if (!actionable(kind, target.data())) throw new ApiError(409, 'REVIEW_CASE_CHANGED', 'This item is no longer in the exception queue. Refresh the report.');
    const targetVersion = versionOf(target);
    if (!targetVersion) throw new ApiError(503, 'REVIEW_VERSION_UNAVAILABLE', 'The review item version is unavailable. Try again.');
    const rawCount = counter.data()?.count;
    const count = rawCount === undefined ? 0 : rawCount;
    if (!Number.isSafeInteger(count) || count < 0 || count > maxProgressEvents) throw new ApiError(503, 'REVIEW_COUNTER_INVALID', 'Review activity is unavailable. Contact an administrator.');
    if (count >= maxProgressEvents) throw new ApiError(409, 'REVIEW_EVENT_LIMIT', 'This item has reached the investigation update limit. Escalate outside the application.');
    const event = { caseKey: key, kind, action, actorUid: actor.uid, targetVersion, createdAt: now };
    tx.create(eventRef, event);
    tx.set(counterRef, { count: count + 1, updatedAt: now }, { merge: true });
    tx.create(auditRef, { actorUid: actor.uid, action: 'admin.reconciliation.progress.record', eventId: eventRef.id, caseKey: key, progress: action, state: 'completed', createdAt: now });
    return { event: { id: eventRef.id, action, actorUid: actor.uid, targetVersion, createdAt: now }, replayed: false };
  });
  res.status(result.replayed ? 200 : 201).json({ success: true, data: result });
});
