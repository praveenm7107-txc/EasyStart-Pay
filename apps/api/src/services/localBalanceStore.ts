import { Wallet, type JsonRpcProvider } from 'ethers';
import { env } from '../config/env.js';
import { firestore } from '../config/firebase.js';
import { withTimeout } from './chain.js';
import { logger } from './logger.js';

export const LOCAL_BALANCES_COLLECTION = 'localWalletBalances';

export type LocalBalanceRecord = {
  uid?: string;
  walletId?: string;
  chainId: number;
  address: string;
  balanceBaseUnits: string;
  initialGrantBaseUnits?: string;
  createdAt?: string;
  updatedAt: string;
};

function balanceDocId(address: string): string {
  return address.toLowerCase();
}

export async function getStoredLocalBalance(address: string): Promise<bigint | null> {
  try {
    const snap = await firestore().collection(LOCAL_BALANCES_COLLECTION).doc(balanceDocId(address)).get();
    const raw = snap.data()?.balanceBaseUnits;
    if (typeof raw === 'string' && /^\d+$/.test(raw)) {
      return BigInt(raw);
    }
  } catch (error) {
    logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Unable to read local wallet balance from Firestore');
  }
  return null;
}

export async function saveLocalBalance(params: {
  uid?: string;
  walletId?: string;
  chainId: number;
  address: string;
  balanceWei: bigint;
  initialGrantWei?: bigint;
}): Promise<void> {
  const docId = balanceDocId(params.address);
  const now = new Date().toISOString();
  const payload: Record<string, unknown> = {
    chainId: params.chainId,
    address: params.address,
    balanceBaseUnits: params.balanceWei.toString(),
    updatedAt: now,
  };
  if (params.uid) payload.uid = params.uid;
  if (params.walletId) payload.walletId = params.walletId;
  if (params.initialGrantWei !== undefined) {
    payload.initialGrantBaseUnits = params.initialGrantWei.toString();
  }
  await firestore().collection(LOCAL_BALANCES_COLLECTION).doc(docId).set(payload, { merge: true });
}

export async function setLocalChainBalance(
  provider: JsonRpcProvider,
  address: string,
  targetWei: bigint,
): Promise<void> {
  const hexBalance = `0x${targetWei.toString(16)}`;
  try {
    await withTimeout(provider.send('hardhat_setBalance', [address, hexBalance]), 8_000);
    return;
  } catch {
    if (targetWei <= 0n) return;
    const signer = env.localFaucetPrivateKey
      ? new Wallet(env.localFaucetPrivateKey, provider)
      : await withTimeout(provider.getSigner(0), 10_000);
    const tx = await withTimeout(signer.sendTransaction({ to: address, value: targetWei }), 15_000);
    await withTimeout(tx.wait(1), 15_000);
  }
}

export async function ensureLocalWalletSynced(params: {
  provider: JsonRpcProvider;
  uid?: string;
  walletId?: string;
  chainId: number;
  address: string;
}): Promise<bigint> {
  const [onChain, stored] = await Promise.all([
    withTimeout(params.provider.getBalance(params.address), 10_000),
    getStoredLocalBalance(params.address),
  ]);

  if (stored === null) {
    if (onChain > 0n) {
      await saveLocalBalance({ ...params, balanceWei: onChain }).catch(() => {});
    }
    return onChain;
  }

  if (onChain === 0n && stored > 0n) {
    await setLocalChainBalance(params.provider, params.address, stored);
    logger.info({ address: params.address }, 'Restored persisted local wallet balance to local EVM node');
    return stored;
  }

  if (onChain !== stored) {
    await saveLocalBalance({ ...params, balanceWei: onChain }).catch(() => {});
  }
  return onChain;
}

export async function preHydrateLocalAccountsOnChain(
  provider: JsonRpcProvider,
  addresses: string[],
): Promise<void> {
  const unique = [...new Set(addresses.filter(Boolean))];
  await Promise.all(unique.map(async (address) => {
    const stored = await getStoredLocalBalance(address);
    if (stored === null || stored <= 0n) return;
    const onChain = await withTimeout(provider.getBalance(address), 8_000).catch(() => 0n);
    if (onChain === 0n) {
      await setLocalChainBalance(provider, address, stored);
    }
  }));
}

export async function syncConfirmedLocalPaymentBalances(
  provider: JsonRpcProvider,
  sender: string,
  recipient: string,
  chainId: number,
): Promise<void> {
  const db = firestore();
  await Promise.all([sender, recipient].map(async (address) => {
    try {
      const [onChain, ownerSnap] = await Promise.all([
        withTimeout(provider.getBalance(address), 10_000),
        db.collection('walletOwners').doc(`${chainId}_${address.toLowerCase()}`).get(),
      ]);
      const uid = typeof ownerSnap.data()?.uid === 'string' ? ownerSnap.data()!.uid as string : undefined;
      await saveLocalBalance({ uid, chainId, address, balanceWei: onChain });
    } catch (error) {
      logger.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Could not persist post-payment local balance');
    }
  }));
}

export async function hydrateAllLocalBalancesFromFirestore(provider: JsonRpcProvider): Promise<void> {
  try {
    const snap = await firestore().collection(LOCAL_BALANCES_COLLECTION).limit(200).get();
    for (const doc of snap.docs) {
      const data = doc.data();
      if (typeof data.address !== 'string' || typeof data.balanceBaseUnits !== 'string' || !/^\d+$/.test(data.balanceBaseUnits)) {
        continue;
      }
      const targetWei = BigInt(data.balanceBaseUnits);
      if (targetWei <= 0n) continue;
      const onChain = await withTimeout(provider.getBalance(data.address), 5_000).catch(() => 0n);
      if (onChain === 0n) {
        await setLocalChainBalance(provider, data.address, targetWei).catch(() => {});
      }
    }
  } catch {
    // Firebase Admin may not be initialized in unit tests or offline local dev.
  }
}
