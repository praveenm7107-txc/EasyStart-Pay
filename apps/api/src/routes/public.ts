import { Router } from 'express';
import { SEPOLIA_CHAIN_ID, type PublicConfig } from '@easystart/shared';
import { env, processorConfigForMode } from '../config/env.js';
import { firebaseCredentialStatus, verifyDatabaseConnection } from '../config/firebase.js';
import { requestNetworkMode } from '../services/chain.js';

export const publicRouter = Router();
publicRouter.get('/health', async (_req, res) => {
  const cred = firebaseCredentialStatus();
  const db = cred.ready ? await verifyDatabaseConnection() : { connected: false, reason: cred.reason };
  const status = db.connected ? 'ok' : env.firebaseEnabled ? 'degraded' : 'limited';
  res.json({
    success: true,
    data: {
      status,
      service: 'easystart-api',
      version: '0.1.0',
      firebase: {
        enabled: env.firebaseEnabled,
        credentialsReady: cred.ready,
        mode: cred.ready ? cred.mode : null,
        databaseConnected: db.connected,
        reason: db.reason ?? null,
      },
    },
  });
});
publicRouter.get('/config', (req, res) => {
  const mode = requestNetworkMode(req);
  const firebaseReady = firebaseCredentialStatus().ready;
  const active = processorConfigForMode(mode);
  const hostedLocal = mode === 'local' && !env.localTestnet;
  const processorConfigured = hostedLocal || Boolean(active.address && /^0x[0-9a-fA-F]{64}$/.test(active.codeHash));
  const rpcConfigured = hostedLocal || Boolean(active.rpcUrl);
  const config: PublicConfig = {
    chain: { id: SEPOLIA_CHAIN_ID, name: 'Ethereum Sepolia', symbol: 'ETH', explorer: 'https://sepolia.etherscan.io', confirmations: mode === 'local' && env.localFaucetUrl ? 1 : env.confirmations },
    services: { api: true, firebaseAdmin: firebaseReady, rpcConfigured, paymentProcessorConfigured: processorConfigured, experimentalPaymentsEnabled: env.experimentalPayments, appCheckRequired: env.requireAppCheck, localTestnet: mode === 'local' && env.localTestnet, localFaucetEnabled: mode === 'local' && env.localFaucetEnabled },
    contracts: { paymentProcessor: processorConfigured ? active.address : null },
  };
  res.json({ success: true, data: config });
});
