import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { experimentalPaymentsAllowed, isLocalRpcUrl } from '../apps/api/src/config/env.js';
import { parseInlineServiceAccount } from '../apps/api/src/config/firebase.js';
import { safeRequestPath } from '../apps/api/src/services/logPaths.js';
import { createApp } from '../apps/api/src/app.js';
import { requireRecentAuth, type Principal } from '../apps/api/src/middleware/auth.js';
import { baseUnitSchema, canTransition, paymentDraftSchema, SEPOLIA_CHAIN_ID } from '@easystart/shared';

describe('foundation and security boundaries', () => {
  it('health and public config expose configuration status without secrets', async () => {
    const app = createApp();
    const [health, config] = await Promise.all([
      request(app).get('/api/v1/health').expect(200),
      request(app).get('/api/v1/config').expect(200),
    ]);
    expect(config.body.data.chain.id).toBe(SEPOLIA_CHAIN_ID);
    expect(config.body.data.contracts).toBeDefined();
    expect(config.body.data.services.appCheckRequired).toBe(false);
    expect(health.body.data.firebase).toBeDefined();
    expect(JSON.stringify(config.body)).not.toContain('privateKey');
    expect(JSON.stringify(config.body)).not.toContain('rpcUrl');
  });
  it('requires an authenticated identity for protected endpoints', async () => {
    const app = createApp();
    const response = await request(app).get('/api/v1/auth/me').expect(401);
    expect(response.body.error.code).toBe('AUTH_REQUIRED');
    if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIRESTORE_EMULATOR_HOST) {
      const missingCreds = await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer dummy-token').expect(503);
      expect(missingCreds.body.error.code).toBe('FIREBASE_NOT_CONFIGURED');
    }
  });
  it('only permits explicit lifecycle transitions', () => {
    expect(canTransition('submitted', 'confirmed')).toBe(true); // only a server-verified, sufficiently deep receipt may trigger it
    expect(canTransition('confirming', 'confirmed')).toBe(true);
    expect(canTransition('confirmed', 'confirming')).toBe(true);
    expect(canTransition('failed', 'confirmed')).toBe(true); // a reorg can change receipt outcome
    expect(canTransition('signing', 'cancelled')).toBe(false);
    expect(canTransition('cancelled', 'submitted')).toBe(true); // recover a previously broadcast hash
  });
  it('cannot enable experimental sending in production', () => {
    expect(experimentalPaymentsAllowed('production', 'true')).toBe(false);
    expect(experimentalPaymentsAllowed('development', undefined)).toBe(false);
    expect(experimentalPaymentsAllowed('test', 'true')).toBe(true);
  });
  it('only treats loopback URLs as local testnet RPCs', () => {
    expect(isLocalRpcUrl('http://127.0.0.1:8545')).toBe(true);
    expect(isLocalRpcUrl('http://localhost:8545')).toBe(true);
    expect(isLocalRpcUrl('https://eth-sepolia.g.alchemy.com/v2/key')).toBe(false);
    expect(isLocalRpcUrl('')).toBe(false);
  });
  it('redacts bearer-like request IDs and identifiers from HTTP logs', () => {
    expect(safeRequestPath('/api/v1/qr/ABCDEFGHIJKLMNOPQRSTUVWX?token=hidden')).toBe('/api/v1/qr/:id');
    expect(safeRequestPath('/api/v1/payments/abc/submit')).toBe('/api/v1/payments/:id/submit');
    expect(safeRequestPath('/api/v1/admin/reconciliation/observation/secret-case/events?token=hidden')).toBe('/api/v1/admin/reconciliation/:case');
    expect(safeRequestPath('/api/v1/admin/reconciliation/malformed-secret')).toBe('/api/v1/admin/reconciliation/:case');
    expect(safeRequestPath('/api/v1/wallets/challenge')).toBe('/api/v1/wallets/challenge');
  });
  it('requires a genuine, recent and non-future authentication time for sensitive actions', () => {
    const now = Math.floor(Date.now() / 1000);
    const operator: Principal = { uid: 'local-test', email: null, emailVerified: true, authTime: now, roles: ['finance'] };
    expect(() => requireRecentAuth(operator)).not.toThrow();
    expect(() => requireRecentAuth({ ...operator, authTime: now - 301 })).toThrow('reauthenticate');
    expect(() => requireRecentAuth({ ...operator, authTime: now + 65 })).toThrow('reauthenticate');
    expect(() => requireRecentAuth({ ...operator, authTime: Number.NaN })).toThrow('reauthenticate');
  });
  it('validates integer base units and disallows status injection', () => {
    expect(baseUnitSchema.safeParse('0').success).toBe(false);
    expect(baseUnitSchema.safeParse('1.2').success).toBe(false);
    expect(baseUnitSchema.safeParse('1000000000000000000').success).toBe(true);
    expect(paymentDraftSchema.safeParse({ senderWalletId: 'wallet-id', recipient: `0x${'1'.repeat(40)}`, amountBaseUnits: '1', chainId: SEPOLIA_CHAIN_ID, tokenAddress: null, description: '', status: 'confirmed' }).success).toBe(false);
  });
  it('scopes localTestnet and localFaucetEnabled flags away from sepolia mode and protects invoices and account deletion', async () => {
    const app = createApp();
    const [sepoliaConfig, invoicesUnauth, deleteUnauth] = await Promise.all([
      request(app).get('/api/v1/config').set('X-Network-Mode', 'sepolia').expect(200),
      request(app).get('/api/v1/invoices').expect(401),
      request(app).delete('/api/v1/auth/account').expect(401),
    ]);
    expect(sepoliaConfig.body.data.services.localTestnet).toBe(false);
    expect(sepoliaConfig.body.data.services.localFaucetEnabled).toBe(false);
    expect(invoicesUnauth.body.error.code).toBe('AUTH_REQUIRED');
    expect(deleteUnauth.body.error.code).toBe('AUTH_REQUIRED');
  });
  it('parses inline Firebase service account credentials from raw, multiline, double-encoded, and base64 inputs', () => {
    const sample = { type: 'service_account', project_id: 'easystart-pay', client_email: 'svc@easystart-pay.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n' };
    const json = JSON.stringify(sample);
    const multilineJson = `{"type":"service_account","project_id":"easystart-pay","client_email":"svc@easystart-pay.iam.gserviceaccount.com","private_key":"-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----\n"}`;
    const base64 = Buffer.from(json, 'utf8').toString('base64');
    expect(parseInlineServiceAccount(json)?.privateKey).toContain('\nABC\n');
    expect(parseInlineServiceAccount(multilineJson)?.projectId).toBe('easystart-pay');
    expect(parseInlineServiceAccount(JSON.stringify(json))?.clientEmail).toBe(sample.client_email);
    expect(parseInlineServiceAccount(`  ${base64.slice(0, 12)}\n${base64.slice(12)}  `)?.projectId).toBe('easystart-pay');
    expect(parseInlineServiceAccount('not-json-at-all')).toBeNull();
  });
});
