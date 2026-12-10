import { test, expect } from '@playwright/test';

for (const vp of [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 430, height: 900 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
  { width: 1628, height: 668 },
  { width: 1920, height: 1080 },
]) {
  test(`overview stays within ${vp.width}x${vp.height} and renders honest empty state`, async ({ page }) => {
    await page.setViewportSize(vp);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/overview');
    await expect(page.locator('.liquid-backdrop')).toBeAttached();
    await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)/ })).toBeVisible();
    await expect(page.getByText('Connect a wallet to see your balance')).toBeVisible();
    await expect(page.getByText('Your activity will appear here')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}
test('compact pending metric keeps its label, value, and icon separate', async ({ page }) => {
  for (const width of [320, 360, 390, 420]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/overview');
    const card = page.locator('.summary-grid .metric-card').last();
    const icon = await card.locator('.metric-head').boundingBox();
    const label = await card.locator('.metric-name').boundingBox();
    const value = await card.locator('strong').boundingBox();
    const caption = await card.locator('.metric-caption').boundingBox();
    expect(icon && label && value && caption).toBeTruthy();
    if (!icon || !label || !value || !caption) throw new Error('Pending metric is not visible');
    expect(icon.x + icon.width).toBeLessThanOrEqual(label.x);
    expect(label.y + label.height).toBeLessThanOrEqual(value.y);
    expect(label.x + label.width).toBeLessThanOrEqual(caption.x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});
test('authentication dialog, profile dropdown, theme toggle and navigation work', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/overview');
  await page.locator('.recent-empty button').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  await page.locator('.top-profile').click();
  const profileMenu = page.locator('.profile-menu');
  await expect(profileMenu).toBeVisible();
  await expect(profileMenu).toHaveAttribute('role', 'menu');
  await expect(profileMenu.getByRole('menuitem', { name: 'Sign in' })).toBeVisible();
  await expect(profileMenu.getByRole('menuitem', { name: 'Create account' })).toBeVisible();
  await expect(profileMenu.getByRole('menuitem', { name: 'Settings' })).toBeVisible();
  await expect(page).toHaveURL(/\/overview$/);
  await page.keyboard.press('Escape');
  await expect(profileMenu).not.toBeVisible();
  await page.getByRole('link', { name: 'My wallet', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My wallet' })).toBeVisible();
  await expect(page.getByText('Your wallet starts here')).toBeVisible();
});
test('mobile drawer and quick navigation are usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/overview');
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.locator('.mobile-sidebar')).toBeVisible();
  await page.locator('.mobile-sidebar').getByRole('link', { name: 'Transactions' }).click();
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await expect(page.locator('.mobile-sidebar')).not.toBeVisible();
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)/ })).toBeVisible();
});
test('payment tabs and QR validation use the server before showing details', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requestId = 'ABCDEFGHIJKLMNOPQRSTUVWX';
  await page.route(`**/api/v1/qr/${requestId}`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { id: requestId, walletAddress: `0x${'1'.repeat(40)}`, amountBaseUnits: '10000000000000000', description: 'Emulator test request', expiresAt: '2030-01-01T00:00:00.000Z', chainId: 11155111, status: 'open' } }) }));
  await page.goto('/payments?tab=scan');
  const origin = await page.evaluate(() => window.location.origin);
  await page.getByLabel('Payment link or request ID').fill(`${origin}/pay/${requestId}`);
  await page.getByRole('button', { name: 'Validate request' }).click();
  await expect(page).toHaveURL(new RegExp(`/pay/${requestId}$`));
  await expect(page.getByRole('heading', { name: 'Payment request validated' })).toBeVisible();
  await expect(page.getByText('0.01 ETH')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('brand formatting, password reset and payment-link sign-in affordances are reachable', async ({ page }) => {
  await page.goto('/links');
  await expect(page.locator('.logo-text')).toContainText('EasyStart-Pay');
  await expect(page.locator('.drawer-close')).toHaveCount(0);
  await expect(page.getByText('A simpler way to get paid')).toBeVisible();
  await page.getByRole('button', { name: /Sign in to continue/ }).click();
  await expect(page.getByRole('button', { name: 'Continue with phone instead' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
});

test('admin portal is removed and redirects to overview without privileged calls', async ({ page }) => {
  let privilegedRequests = 0;
  page.on('request', (req) => { if (new URL(req.url()).pathname === '/api/v1/admin/reconciliation') privilegedRequests++; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)/ })).toBeVisible();
  expect(privilegedRequests).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('all pages render cleanly in light and dark Liquid Glass themes, breadcrumbs & admin & preferences removed, and mode toggle works', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/overview');

  // Workspace > Overview breadcrumb, Admin portal switcher menu, and duplicate support/buttons removed
  await expect(page.locator('.breadcrumbs')).toHaveCount(0);
  await expect(page.locator('.workspace-menu')).toHaveCount(0);
  await expect(page.locator('.balance-mode-btn')).toHaveCount(0);
  await expect(page.locator('.bottom-strip')).toBeVisible();

  // Topbar mode toggle switches cleanly between Ethereum and Sepolia Wallet without overlapping theme toggle
  const modeToggle = page.locator('.network-toggle');
  const themeToggle = page.getByRole('button', { name: /Switch to (dark|light) theme/i });
  await expect(modeToggle).toContainText('Ethereum');
  const netBoxEth = await modeToggle.boundingBox();
  const themeBoxEth = await themeToggle.boundingBox();
  expect(netBoxEth && themeBoxEth && netBoxEth.x + netBoxEth.width <= themeBoxEth.x).toBe(true);
  await expect(page.locator('.balance-mode-badge')).toContainText('Ethereum');
  await modeToggle.click();
  await expect(modeToggle).toContainText('Sepolia Wallet');
  const netBoxSep = await modeToggle.boundingBox();
  const themeBoxSep = await themeToggle.boundingBox();
  expect(netBoxSep && themeBoxSep && netBoxSep.x + netBoxSep.width <= themeBoxSep.x).toBe(true);
  await expect(page.locator('.balance-mode-badge')).toContainText('Sepolia Wallet');

  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Preferences', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Security', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Security & control' })).toBeVisible();
  await expect(page.getByText('Settlement confirmation rule')).toBeVisible();
  await expect(page.getByText('App Check enforcement')).toBeVisible();
  await expect(page.getByText('Embedded wallet')).toBeVisible();
  await expect(page.getByText('Sepolia RPC')).toBeVisible();
  await expect(page.getByText('Payment contract')).toBeVisible();
  await expect(page.getByText('Testnet sending')).toBeVisible();
  await modeToggle.click();
  await expect(modeToggle).toContainText('Ethereum');
  await expect(page.getByText('Embedded wallet')).toHaveCount(0);

  const palette = await page.evaluate(() => {
    const s = getComputedStyle(document.documentElement);
    return {
      amber: s.getPropertyValue('--amber-glow').trim().toUpperCase(),
      honey: s.getPropertyValue('--honey-bronze').trim().toUpperCase(),
      white: s.getPropertyValue('--white').trim().toUpperCase(),
      frozen: s.getPropertyValue('--frozen-water').trim().toUpperCase(),
      seaGreen: s.getPropertyValue('--sea-green').trim().toUpperCase(),
    };
  });
  expect(palette.amber).toBe('#FF9F1C');
  expect(palette.honey).toBe('#FFBF69');
  expect(palette.white).toBe('#FFFFFF');
  expect(palette.frozen).toBe('#CBF3F0');
  expect(palette.seaGreen).toBe('#2EC4B6');

  const routes = ['/overview', '/wallet', '/payments', '/activity', '/links', '/invoices', '/analytics', '/assistant', '/settings'];
  for (const theme of ['light', 'dark'] as const) {
    if (theme === 'dark') {
      await page.getByRole('button', { name: 'Switch to dark theme' }).click();
      await expect(page.locator('html')).toHaveClass(/dark/);
    }
    const bg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim().toUpperCase());
    expect(bg).toBe(theme === 'light' ? '#DCEFED' : '#07141E');
    for (const route of routes) {
      await page.goto(route);
      await expect(page.locator('h1')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
  expect(errors).toEqual([]);
});
