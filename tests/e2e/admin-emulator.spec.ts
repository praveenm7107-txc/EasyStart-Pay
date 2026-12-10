import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { test, expect } from '@playwright/test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

// Opt-in only. A real Express API, Auth emulator and Firestore emulator are used;
// all records/accounts are synthetic and no wallet signs or broadcasts anything.
test.skip(process.env.E2E_FULL_EMULATOR_TESTS !== 'true', 'Requires the isolated full Firebase-emulator browser environment');

test('authorized staff can record investigation progress through the real local API', async ({ page }) => {
  test.setTimeout(240_000);
  if (process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8080' || process.env.FIREBASE_AUTH_EMULATOR_HOST !== '127.0.0.1:9099' || process.env.FIREBASE_PROJECT_ID !== 'demo-easystart' || process.env.PLAYWRIGHT_BASE_URL !== 'http://127.0.0.1:5174') {
    throw new Error('This test is restricted to the documented local demo emulators and preview.');
  }
  // Start the API in this guarded test process rather than trusting an unrelated
  // server on port 4000. Refuse to start if that port is occupied.
  Object.assign(process.env, { NODE_ENV: 'test', FIREBASE_ADMIN_ENABLED: 'false', REQUIRE_APP_CHECK: 'false', ENABLE_EXPERIMENTAL_TESTNET_PAYMENTS: 'false', ENABLE_EXPERIMENTAL_EVENT_INDEXER: 'false', ENABLE_CHAIN_WORKER: 'false', SEPOLIA_RPC_URL: '', SEPOLIA_PAYMENT_PROCESSOR: '', SEPOLIA_PROCESSOR_RUNTIME_CODE_HASH: '' });
  const local = initializeApp({ projectId: 'demo-easystart' }, `e2e-${randomUUID()}`);
  const auth = getAuth(local), db = getFirestore(local);
  const id = randomUUID(), password = 'local-only-password', email = `operator-${id}@example.test`;
  const riskRef = db.collection('fraudAlerts').doc(id), paymentRef = db.collection('transactions').doc(`payment-${id}`), linkRef = db.collection('paymentRequests').doc(`request-${id}`);
  let uid = '', server: Server | undefined;
  try {
    const { createApp } = await import('../../apps/api/dist/app.js'); // compiled by npm run build
    await new Promise<void>((resolve, reject) => { server = createApp().listen(4000, '127.0.0.1', resolve); server.once('error', reject); });
    const configResponse = await fetch('http://127.0.0.1:5174/api/v1/config');
    const config = await configResponse.json() as { data: { services: { firebaseAdmin: boolean; experimentalPaymentsEnabled: boolean } } };
    expect(config.data.services.firebaseAdmin).toBe(true);
    expect(config.data.services.experimentalPaymentsEnabled).toBe(false);
    const account = await auth.createUser({ email, password, emailVerified: true }); uid = account.uid;
    await auth.setCustomUserClaims(uid, { roles: ['finance'] });
    const seed = db.batch();
    seed.set(riskRef, { status: 'needs_review', paymentId: paymentRef.id, ownerUid: 'secret-fixture-owner', score: 84, category: 'high', reasons: ['Independent evidence requested'], createdAt: new Date().toISOString() });
    seed.set(paymentRef, { status: 'risk_check', paymentRequestId: linkRef.id, transactionHash: null });
    seed.set(linkRef, { status: 'open', activePaymentId: paymentRef.id });
    await seed.commit();
    await page.setViewportSize({ width: 360, height: 844 });
    const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Sign in to continue' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Email address').fill(email);
    await dialog.getByLabel('Password', { exact: true }).fill(password);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByText('Experimental investigation view.')).toBeVisible({ timeout: 30_000 });
    const risk = page.locator('article').filter({ hasText: 'high risk · 84/100' });
    await expect(risk.getByText('Independent evidence requested')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('secret-fixture-owner');
    await risk.getByRole('button', { name: /Investigation activity/ }).click();
    await expect(risk.getByText('No investigation updates recorded.')).toBeVisible();
    await risk.getByLabel('Investigation update').selectOption('evidence_requested');
    await risk.getByRole('button', { name: 'Record update' }).click();
    await expect(risk.getByText('Investigation update recorded. No payment, alert or request lock was changed.')).toBeVisible();
    await expect(risk.locator('.review-history').getByText('Evidence requested')).toBeVisible();
    const events = await db.collection('reconciliationReviewEvents').where('actorUid', '==', uid).get();
    expect(events.size).toBe(1); expect(events.docs[0]!.data().action).toBe('evidence_requested');
    const audit = await db.collection('auditLogs').where('actorUid', '==', uid).get();
    expect(audit.docs.some((doc) => doc.data().action === 'admin.reconciliation.progress.record' && doc.data().eventId === events.docs[0]!.id)).toBe(true);
    expect((await paymentRef.get()).data()).toEqual({ status: 'risk_check', paymentRequestId: linkRef.id, transactionHash: null });
    expect((await linkRef.get()).data()).toEqual({ status: 'open', activePaymentId: paymentRef.id });
    expect((await riskRef.get()).data()?.status).toBe('needs_review');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    if (uid) {
      const events = await db.collection('reconciliationReviewEvents').where('actorUid', '==', uid).get();
      const audits = await db.collection('auditLogs').where('actorUid', '==', uid).get();
      const sessions = await db.collection('deviceSessions').where('uid', '==', uid).get();
      const cleanup = db.batch();
      for (const event of events.docs) { cleanup.delete(db.collection('reconciliationReviewCases').doc(event.data().caseKey)); cleanup.delete(event.ref); }
      for (const audit of audits.docs) cleanup.delete(audit.ref);
      for (const session of sessions.docs) cleanup.delete(session.ref);
      [riskRef, paymentRef, linkRef].forEach((ref) => cleanup.delete(ref));
      await cleanup.commit(); await auth.deleteUser(uid);
    }
    if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await deleteApp(local);
  }
});
