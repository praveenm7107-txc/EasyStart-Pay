import { createApp } from './app.js';
import { env } from './config/env.js';
import { firebaseCredentialStatus, verifyDatabaseConnection } from './config/firebase.js';
import { logger } from './services/logger.js';
import { startVerificationWorker } from './services/verificationWorker.js';
import { startEventIndexer } from './services/eventIndexer.js';
import { ensureLocalChainReady } from './services/localChain.js';

const app = createApp();

if (!process.env.VERCEL) {
  app.listen(env.port, '0.0.0.0', async () => {
    const cred = firebaseCredentialStatus();
    const db = cred.ready ? await verifyDatabaseConnection() : { connected: false, reason: cred.reason };
    logger.info({ port: env.port, firebaseEnabled: env.firebaseEnabled, credentialsReady: cred.ready, databaseConnected: db.connected, reason: db.reason ?? null }, 'EasyStart-Pay API listening');
    if (!db.connected) {
      logger.warn({ reason: db.reason ?? 'UNKNOWN' }, 'Firebase Admin / Firestore is not connected; protected routes will return 503 until configured');
    }
    void ensureLocalChainReady();
    startVerificationWorker();
    startEventIndexer();
  });
}

export default app;
