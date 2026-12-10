import { getToken } from 'firebase/app-check';
import { auth, appCheck } from './firebase';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
const MODE_STORAGE_KEY = 'easystart-network-mode';
let activeWalletAddress: string | null = null;
const modeListeners = new Set<() => void>();

export function getStoredNetworkMode(): 'ethereum' | 'sepolia' {
  if (typeof window === 'undefined') return 'ethereum';
  return localStorage.getItem(MODE_STORAGE_KEY) === 'sepolia' ? 'sepolia' : 'ethereum';
}

export function setStoredNetworkMode(mode: 'ethereum' | 'sepolia') {
  if (typeof window !== 'undefined') localStorage.setItem(MODE_STORAGE_KEY, mode);
  modeListeners.forEach((listener) => listener());
}

export function subscribeNetworkMode(listener: () => void) {
  modeListeners.add(listener);
  return () => { modeListeners.delete(listener); };
}

export function setActiveApiWallet(address: string | null) {
  activeWalletAddress = address;
}

export class ApiError extends Error {
  constructor(message: string, public code: string, public status: number) { super(message); }
}
type ApiEnvelope<T> = { success: true; data: T } | { success: false; error: { message: string; code: string } };
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  headers.set('X-Network-Mode', getStoredNetworkMode() === 'sepolia' ? 'sepolia' : 'local');
  if (activeWalletAddress) headers.set('X-Wallet-Address', activeWalletAddress);
  if (auth.currentUser) headers.set('Authorization', `Bearer ${await auth.currentUser.getIdToken()}`);
  if (appCheck) {
    try {
      const token = await getToken(appCheck);
      headers.set('X-Firebase-AppCheck', token.token);
    } catch {
      // Allow public endpoints to proceed; protected endpoints enforce App Check server-side when enabled.
    }
  }
  let response: Response;
  try { response = await fetch(`${API_BASE_URL}/api/v1${path}`, { ...init, headers }); }
  catch { throw new ApiError('Cannot reach the server. Please try again.', 'NETWORK_ERROR', 0); }
  const body = await response.json().catch(() => null) as ApiEnvelope<T> | null;
  if (!response.ok || !body?.success) {
    const error = body && 'error' in body ? body.error : { message: 'The server could not complete your request.', code: 'REQUEST_FAILED' };
    throw new ApiError(error.message, error.code, response.status);
  }
  return body.data;
}
