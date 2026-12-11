import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// Workspace scripts run with apps/api as cwd. Resolve the project-root .env for both src and dist.
const currentModuleUrl = typeof __filename === 'string' ? pathToFileURL(__filename).href : import.meta.url;
const rootDir = fileURLToPath(new URL('../../../..', currentModuleUrl));
loadDotenv({ path: resolve(rootDir, '.env') });

// Resolve relative GOOGLE_APPLICATION_CREDENTIALS against the repository root when running from a workspace directory.
const configuredCreds = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
if (configuredCreds && !isAbsolute(configuredCreds) && !existsSync(configuredCreds)) {
  const fromRoot = resolve(rootDir, configuredCreds);
  if (existsSync(fromRoot)) process.env.GOOGLE_APPLICATION_CREDENTIALS = fromRoot;
}

const bool = (v: string | undefined) => v === 'true';
export const experimentalPaymentsAllowed = (nodeEnv: string, flag: string | undefined) => bool(flag) && nodeEnv !== 'production';
export const hostedTestnetPaymentsAllowed = (nodeEnv: string, flag: string | undefined, hostedOverride: string | undefined) =>
  experimentalPaymentsAllowed(nodeEnv, flag) || (bool(flag) && bool(hostedOverride));
export function isLocalRpcUrl(value: string): boolean {
  if (!value) return false;
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}
const positiveDecimal = (v: string | undefined, fallback: string) => (v && /^\d+(?:\.\d{1,18})?$/.test(v) && Number(v) > 0 ? v : fallback);
const nonnegativeIntOrNull = (v: string | undefined) => { if (!v || !/^\d+$/.test(v)) return null; const n = Number(v); return Number.isSafeInteger(n) && n >= 0 ? n : null; };
const positiveInt = (v: string | undefined, fallback: number) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : fallback; };
const nodeEnv = process.env.NODE_ENV ?? 'development';
const sepoliaRpcUrl = process.env.SEPOLIA_RPC_URL || '';
const localFaucetUrl = process.env.LOCAL_FAUCET_URL || (isLocalRpcUrl(sepoliaRpcUrl) ? sepoliaRpcUrl : '');
const localProcessor = process.env.LOCAL_PAYMENT_PROCESSOR || (localFaucetUrl ? process.env.SEPOLIA_PAYMENT_PROCESSOR || '' : '');
const localProcessorCodeHash = process.env.LOCAL_PROCESSOR_RUNTIME_CODE_HASH || (localFaucetUrl ? process.env.SEPOLIA_PROCESSOR_RUNTIME_CODE_HASH || '' : '');

export type NetworkMode = 'local' | 'sepolia';

export const env = {
  nodeEnv,
  port: positiveInt(process.env.PORT, 4000),
  projectId: process.env.FIREBASE_PROJECT_ID || 'easystart-pay',
  firebaseEnabled: bool(process.env.FIREBASE_ADMIN_ENABLED) || Boolean(process.env.FIRESTORE_EMULATOR_HOST),
  requireAppCheck: bool(process.env.REQUIRE_APP_CHECK),
  sepoliaRpcUrl,
  localFaucetUrl,
  paymentProcessor: process.env.SEPOLIA_PAYMENT_PROCESSOR || '',
  processorCodeHash: process.env.SEPOLIA_PROCESSOR_RUNTIME_CODE_HASH || '',
  localProcessor,
  localProcessorCodeHash,
  // Opt-in for local/testnet experimentation only. Production requires explicit ALLOW_HOSTED_TESTNET_PAYMENTS=true.
  experimentalPayments: hostedTestnetPaymentsAllowed(nodeEnv, process.env.ENABLE_EXPERIMENTAL_TESTNET_PAYMENTS, process.env.ALLOW_HOSTED_TESTNET_PAYMENTS),
  localTestnet: isLocalRpcUrl(localFaucetUrl),
  localFaucetEnabled: bool(process.env.ENABLE_LOCAL_FAUCET) && nodeEnv !== 'production' && isLocalRpcUrl(localFaucetUrl),
  localFaucetAmountEth: positiveDecimal(process.env.LOCAL_FAUCET_AMOUNT_ETH, '20'),
  localFaucetPrivateKey: process.env.LOCAL_FAUCET_PRIVATE_KEY || '',
  confirmations: positiveInt(process.env.SEPOLIA_CONFIRMATIONS, 3),
  chainWorkerEnabled: bool(process.env.ENABLE_CHAIN_WORKER),
  // The recovery scanner is opt-in, experimental, and blocked in production.
  eventIndexerEnabled: experimentalPaymentsAllowed(nodeEnv, process.env.ENABLE_EXPERIMENTAL_EVENT_INDEXER),
  eventIndexerStartBlock: nonnegativeIntOrNull(process.env.SEPOLIA_INDEXER_START_BLOCK),
};

export function rpcUrlForMode(mode: NetworkMode): string {
  if (mode === 'sepolia') return env.sepoliaRpcUrl;
  return env.localFaucetUrl || env.sepoliaRpcUrl;
}

export function processorConfigForMode(mode: NetworkMode): { rpcUrl: string; address: string; codeHash: string } {
  if (mode === 'sepolia') {
    return { rpcUrl: env.sepoliaRpcUrl, address: env.paymentProcessor, codeHash: env.processorCodeHash };
  }
  return {
    rpcUrl: env.localFaucetUrl || env.sepoliaRpcUrl,
    address: env.localProcessor || env.paymentProcessor,
    codeHash: env.localProcessorCodeHash || env.processorCodeHash,
  };
}

if (env.nodeEnv === 'production' && (!env.firebaseEnabled || !env.requireAppCheck)) {
  throw new Error('Production requires FIREBASE_ADMIN_ENABLED=true and REQUIRE_APP_CHECK=true.');
}
