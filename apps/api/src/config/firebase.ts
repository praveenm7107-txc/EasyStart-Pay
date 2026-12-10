import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getAppCheck } from 'firebase-admin/app-check';
import { getFirestore } from 'firebase-admin/firestore';
import { env } from './env.js';
import { ApiError } from '../middleware/errors.js';

export type FirebaseCredentialStatus =
  | { ready: true; mode: 'emulator' | 'service_account' | 'adc' | 'metadata' }
  | { ready: false; reason: 'FIREBASE_ADMIN_DISABLED' | 'CREDENTIALS_MISSING' | 'CREDENTIALS_FILE_NOT_FOUND' | 'CREDENTIALS_INVALID' };

function isValidJsonFile(filePath: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    return typeof parsed === 'object' && parsed !== null && typeof parsed.type === 'string';
  } catch {
    return false;
  }
}

export function firebaseCredentialStatus(): FirebaseCredentialStatus {
  if (!env.firebaseEnabled) return { ready: false, reason: 'FIREBASE_ADMIN_DISABLED' };
  if (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    return { ready: true, mode: 'emulator' };
  }
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (credentialsPath) {
    if (!existsSync(credentialsPath)) return { ready: false, reason: 'CREDENTIALS_FILE_NOT_FOUND' };
    if (!isValidJsonFile(credentialsPath)) return { ready: false, reason: 'CREDENTIALS_INVALID' };
    return { ready: true, mode: 'service_account' };
  }
  const adcPath = process.env.APPDATA
    ? join(process.env.APPDATA, 'gcloud', 'application_default_credentials.json')
    : join(homedir(), '.config', 'gcloud', 'application_default_credentials.json');
  if (existsSync(adcPath) && isValidJsonFile(adcPath)) {
    return { ready: true, mode: 'adc' };
  }
  if (env.nodeEnv === 'production' || Boolean(process.env.K_SERVICE || process.env.GCE_METADATA_HOST)) {
    return { ready: true, mode: 'metadata' };
  }
  return { ready: false, reason: 'CREDENTIALS_MISSING' };
}

function adminApp() {
  const status = firebaseCredentialStatus();
  if (!status.ready) {
    const messages: Record<typeof status.reason, string> = {
      FIREBASE_ADMIN_DISABLED: 'Secure account storage is not configured on this server yet.',
      CREDENTIALS_MISSING: 'Firebase Admin credentials are missing. Set GOOGLE_APPLICATION_CREDENTIALS in .env or configure Application Default Credentials.',
      CREDENTIALS_FILE_NOT_FOUND: 'The GOOGLE_APPLICATION_CREDENTIALS file could not be found.',
      CREDENTIALS_INVALID: 'The GOOGLE_APPLICATION_CREDENTIALS file is not valid JSON credentials.',
    };
    throw new ApiError(503, 'FIREBASE_NOT_CONFIGURED', messages[status.reason]);
  }
  return getApps()[0] ?? initializeApp({ credential: applicationDefault(), projectId: env.projectId });
}

export async function verifyDatabaseConnection(timeoutMs = 3000): Promise<{ connected: boolean; reason?: string }> {
  const status = firebaseCredentialStatus();
  if (!status.ready) return { connected: false, reason: status.reason };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      firestore().collection('users').limit(1).get(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('FIRESTORE_TIMEOUT')), timeoutMs);
      }),
    ]);
    return { connected: true };
  } catch (error) {
    return { connected: false, reason: error instanceof Error ? error.message : 'FIRESTORE_UNAVAILABLE' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const firebaseAuth = () => getAuth(adminApp());
export const firestore = () => getFirestore(adminApp());
export const appCheck = () => getAppCheck(adminApp());
