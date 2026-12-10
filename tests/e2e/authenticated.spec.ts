import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

// Explicit opt-in, isolated Firebase Auth emulator and mocked API responses.
// No production data is used, and no transaction is signed or broadcast.
test.skip(process.env.E2E_EMULATOR_TESTS !== 'true', 'Requires the isolated Firebase Auth emulator browser-test environment');

test('signed-in mobile user can safely recover an uncertain signing attempt', async ({ page }) => {
  test.setTimeout(120_000);
  const password = 'local-only-password', email = `browser-${randomUUID()}@example.test`;
  const signup = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  expect(signup.ok).toBe(true);
  const id = randomUUID(), now = new Date().toISOString();
  const transaction = { id, sender: `0x${'1'.repeat(40)}`, recipient: `0x${'2'.repeat(40)}`, amountBaseUnits: '10000000000000000', chainId: 11155111, tokenAddress: null, status: 'signing', description: 'Local recovery fixture', transactionHash: null, createdAt: now, direction: 'out' };
  let roles = ['user'], adminRequests = 0, progressPosts = 0, progressKey = '';
  const progress: Array<{ id: string; action: string; actorUid: string; targetVersion: string; createdAt: string }> = [];
  const intent = { ...transaction, senderWalletId: 'local-test-wallet', paymentRequestId: null, reference: `0x${'1'.repeat(64)}`, deadline: Math.floor(Date.now() / 1000) + 900, processorAddress: `0x${'3'.repeat(40)}`, confirmationCount: 0, risk: { score: 15, category: 'low', reasons: ['New test recipient.'], reviewRequired: false } };
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown;
    if (path.endsWith('/config')) data = { chain: { id: 11155111, name: 'Ethereum Sepolia', symbol: 'ETH', explorer: 'https://sepolia.etherscan.io', confirmations: 3 }, services: { api: true, firebaseAdmin: true, rpcConfigured: false, paymentProcessorConfigured: false, experimentalPaymentsEnabled: false, appCheckRequired: false } };
    else if (path.endsWith('/auth/me')) data = { uid: 'browser-fixture', roles };
    else if (path.endsWith('/admin/reconciliation')) {
      adminRequests++;
      data = { riskAlerts: [{ id: 'risk-test', paymentId: id, score: 80, category: 'high', reasons: ['Repeated attempts'], createdAt: now }], observations: [{ id: 'observation-test', paymentId: id, transactionHash: `0x${'4'.repeat(64)}`, blockNumber: 42, outcome: 'hash_conflict', canonical: true, observedAt: now }], conflicts: [], indexers: [{ id: 'indexer-test', processorAddress: `0x${'3'.repeat(40)}`, chainId: 11155111, startBlock: 1, nextBlock: 43, halted: false, haltReason: null, lastCompletedAt: now, lastReorgAt: null }], limited: { riskAlerts: false, observations: false, conflicts: false, indexers: false } };
    }
    else if (path.endsWith('/admin/reconciliation/risk/risk-test/events')) {
      if (route.request().method() === 'POST') {
        progressPosts++;
        const supplied = route.request().headers()['idempotency-key'];
        if (!progressKey) progressKey = supplied;
        expect(supplied).toBe(progressKey);
        if (progressPosts === 1) { await route.fulfill({ status: 403, json: { success: false, error: { code: 'RECENT_AUTH_REQUIRED', message: 'Please reauthenticate.' } } }); return; }
        if (progressPosts === 2) {
          progress.push({ id: 'fixture-event', action: route.request().postDataJSON().action, actorUid: 'staff-test', targetVersion: 'v1', createdAt: now });
          await route.abort('failed'); return; // server committed, response was lost
        }
        data = { event: progress[0], replayed: true };
      } else data = { events: progress, limited: false, targetOpen: true, currentTargetVersion: 'v1', count: progress.length, maxEvents: 100 };
    }
    else if (path.endsWith('/wallets')) data = [];
    else if (path.endsWith('/dashboard')) data = { wallet: null, balanceBaseUnits: null, incomingBaseUnits: '0', outgoingBaseUnits: '0', pendingCount: 1, transactions: [transaction], monthly: [] };
    else if (path.endsWith('/transactions')) data = { items: [transaction], nextCursor: null };
    else if (path.endsWith(`/transactions/${id}`)) data = transaction;
    else if (path.endsWith(`/payments/${id}`)) data = intent;
    else if (path.endsWith(`/payments/${id}/submit`)) { await route.fulfill({ status: 503, json: { success: false, error: { code: 'RPC_NOT_CONFIGURED', message: 'The Sepolia RPC connection is not configured.' } } }); return; }
    else data = { registered: true };
    await route.fulfill({ status: 200, json: { success: true, data } });
  });
  await page.setViewportSize({ width: 360, height: 844 });
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/overview');
  await page.locator('.recent-empty button').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email address').fill(email);
  await dialog.getByLabel('Password', { exact: true }).fill(password);
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('.top-profile .avatar')).toHaveText('B', { timeout: 30_000 });
  await page.getByRole('link', { name: 'Activity', exact: true }).click();
  await expect(page.getByText('Local recovery fixture')).toBeVisible({ timeout: 30_000 });
  await page.getByText('Local recovery fixture').click();
  await expect(page.getByText('Outcome unknown')).toBeVisible();
  await page.getByRole('link', { name: /Recover payment/ }).click();
  await expect(page.getByText(/A signing attempt was started/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm & sign payment' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel draft' })).toHaveCount(0);
  await page.getByLabel('Transaction hash from your wallet').fill('not-a-hash');
  await page.getByRole('button', { name: 'Record transaction hash' }).click();
  await expect(page.getByText('Enter a valid transaction hash.')).toBeVisible();
  await page.getByLabel('Transaction hash from your wallet').fill(`0x${'4'.repeat(64)}`);
  await page.getByRole('button', { name: 'Record transaction hash' }).click();
  await expect(page.getByText(/Sepolia RPC connection is not configured/)).toBeVisible();
  await expect(page.getByText('confirmed', { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.top-profile .avatar')).toHaveText('B', { timeout: 30_000 });
  await expect(page.getByText(/A signing attempt was started/)).toBeVisible({ timeout: 30_000 });
  await page.goto('/admin');
  await expect(page.getByText('Access restricted')).toBeVisible({ timeout: 30_000 });
  expect(adminRequests).toBe(0);
  roles = ['user', 'finance']; // client-side fixture; real role authorization is separately emulator-tested
  await page.reload();
  await expect(page.getByText('Experimental investigation view.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('hash conflict', { exact: true })).toBeVisible();
  await expect(page.getByText('high risk · 80/100')).toBeVisible();
  const risk = page.locator('article').filter({ hasText: 'high risk · 80/100' });
  await risk.getByRole('button', { name: /Investigation activity/ }).click();
  await expect(risk.getByText('No investigation updates recorded.')).toBeVisible();
  await risk.getByLabel('Investigation update').selectOption('evidence_requested');
  await risk.getByRole('button', { name: 'Record update' }).click();
  await expect(risk.getByText('Reauthenticate, then record the update again.')).toBeVisible();
  await risk.getByLabel('Current password').fill(password);
  await risk.getByRole('button', { name: 'Confirm identity' }).click();
  await expect(risk.getByText('Identity confirmed. Record the update when ready.')).toBeVisible();
  await risk.getByRole('button', { name: 'Record update' }).click();
  await expect(risk.getByText(/recording outcome is uncertain/i)).toBeVisible();
  await expect(risk.getByText(/If you navigate away or reload, check activity before recording again/i)).toBeVisible();
  await risk.getByRole('button', { name: 'Refresh activity' }).click();
  await expect(risk.locator('.review-history').getByText('Evidence requested')).toBeVisible();
  await risk.getByRole('button', { name: 'Record update' }).click();
  await expect(risk.getByText('Investigation update recorded. No payment, alert or request lock was changed.')).toBeVisible();
  expect(progressPosts).toBe(3); expect(progress).toHaveLength(1);
  await expect(page.getByRole('button', { name: /approve|unlock|resolve/i })).toHaveCount(0);
  expect(adminRequests).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
