import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { applicationDefault, cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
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

function normalizeServiceAccountObject(parsed: Record<string, unknown>): ServiceAccount | null {
  const type = typeof parsed.type === 'string' ? parsed.type : '';
  const projectId = typeof parsed.project_id === 'string'
    ? parsed.project_id
    : typeof parsed.projectId === 'string'
      ? parsed.projectId
      : '';
  const clientEmail = typeof parsed.client_email === 'string'
    ? parsed.client_email
    : typeof parsed.clientEmail === 'string'
      ? parsed.clientEmail
      : '';
  const rawPrivateKey = typeof parsed.private_key === 'string'
    ? parsed.private_key
    : typeof parsed.privateKey === 'string'
      ? parsed.privateKey
      : '';
  if (!projectId || !clientEmail || !rawPrivateKey) return null;
  if (type && type !== 'service_account') return null;
  const privateKey = rawPrivateKey.replace(/\\n/g, '\n');
  return {
    ...parsed,
    type: type || 'service_account',
    project_id: projectId,
    client_email: clientEmail,
    private_key: privateKey,
    projectId,
    clientEmail,
    privateKey,
  } as ServiceAccount;
}

function escapeNewlinesInsideStrings(jsonText: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < jsonText.length; i++) {
    const ch = jsonText[i]!;
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString && ch === '\n') {
      out += '\\n';
      continue;
    }
    if (inString && ch === '\r') {
      continue;
    }
    out += ch;
  }
  return out;
}

export function parseInlineServiceAccount(raw: string): ServiceAccount | null {
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return null;
  const inputs = [trimmed];
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner) inputs.push(inner);
  }
  const candidates: string[] = [];
  for (const input of inputs) {
    candidates.push(input, escapeNewlinesInsideStrings(input));
    if (!input.startsWith('{')) {
      try {
        const normalizedB64 = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
        const decoded = Buffer.from(normalizedB64, 'base64').toString('utf8').replace(/^\uFEFF/, '').trim();
        if (decoded) candidates.push(decoded, escapeNewlinesInsideStrings(decoded));
      } catch {
        // Ignore invalid base64 and check raw JSON candidates only.
      }
    }
  }
  for (const candidate of candidates) {
    try {
      let parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === 'string') parsed = JSON.parse(parsed);
      if (typeof parsed === 'object' && parsed !== null) {
        const account = normalizeServiceAccountObject(parsed as Record<string, unknown>);
        if (account) return account;
      }
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

function splitEnvServiceAccount(): ServiceAccount | null {
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.trim();
  if (!clientEmail || !privateKey) return null;
  return normalizeServiceAccountObject({
    type: 'service_account',
    project_id: env.projectId,
    client_email: clientEmail,
    private_key: privateKey,
  });
}

export function firebaseCredentialStatus(): FirebaseCredentialStatus {
  if (!env.firebaseEnabled) return { ready: false, reason: 'FIREBASE_ADMIN_DISABLED' };
  if (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    return { ready: true, mode: 'emulator' };
  }
  const inlineCreds = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (inlineCreds) {
    if (!parseInlineServiceAccount(inlineCreds)) return { ready: false, reason: 'CREDENTIALS_INVALID' };
    return { ready: true, mode: 'service_account' };
  }
  if (splitEnvServiceAccount()) {
    return { ready: true, mode: 'service_account' };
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
      CREDENTIALS_MISSING: 'Firebase Admin credentials are missing. Set FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS, or configure Application Default Credentials.',
      CREDENTIALS_FILE_NOT_FOUND: 'The GOOGLE_APPLICATION_CREDENTIALS file could not be found.',
      CREDENTIALS_INVALID: 'The Firebase Admin credentials value is not valid service account JSON.',
    };
    throw new ApiError(503, 'FIREBASE_NOT_CONFIGURED', messages[status.reason]);
  }
  const inlineAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
    ? parseInlineServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
    : splitEnvServiceAccount();
  return getApps()[0] ?? initializeApp({
    credential: inlineAccount ? cert(inlineAccount) : applicationDefault(),
    projectId: env.projectId,
  });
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
