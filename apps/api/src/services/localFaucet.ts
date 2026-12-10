import { parseEther } from 'ethers';
import { SEPOLIA_CHAIN_ID } from '@easystart/shared';
import { env } from '../config/env.js';
import { firestore } from '../config/firebase.js';
import { rpcProvider, withTimeout } from './chain.js';
import { getStoredLocalBalance, saveLocalBalance, setLocalChainBalance } from './localBalanceStore.js';
import { logger } from './logger.js';

export type FaucetGrantResult = {
  funded: boolean;
  alreadyClaimed?: boolean;
  amountBaseUnits?: string;
  transactionHash?: string;
  reason?: string;
};

/**
 * Grants a new user's primary local wallet its initial 20 ETH once and persists the balance
 * in Firestore (`localWalletBalances`). If the ephemeral local node restarts later, the wallet
 * is restored to its exact saved Firestore balance instead of resetting back to 20 ETH.
 */
export async function fundNewUserWallet(params: { uid: string; walletAddress: string; chainId: number }): Promise<FaucetGrantResult> {
  if (params.chainId !== SEPOLIA_CHAIN_ID || (env.localTestnet && !env.localFaucetEnabled)) {
    return { funded: false, reason: 'FAUCET_DISABLED' };
  }
  const initialAmountWei = parseEther(env.localFaucetAmountEth);
  const db = firestore();
  const claimRef = db.collection('faucetClaims').doc(params.uid);
  const now = new Date().toISOString();

  if (!env.localTestnet) {
    const storedBalance = await getStoredLocalBalance(params.walletAddress);
    const lock = await db.runTransaction(async (tx) => {
      const snap = await tx.get(claimRef);
      const data = snap.data();
      const pendingFresh = data?.status === 'pending'
        && Number.isFinite(Date.parse(String(data.updatedAt ?? '')))
        && (Date.now() - Date.parse(String(data.updatedAt)) < 30_000);
      if (pendingFresh) return { acquired: false as const, restoreStored: false };
      if (data?.status === 'completed') {
        const sameWallet = typeof data.address === 'string'
          && data.address.toLowerCase() === params.walletAddress.toLowerCase();
        return { acquired: false as const, restoreStored: sameWallet && storedBalance === null };
      }
      tx.set(claimRef, {
        uid: params.uid,
        address: params.walletAddress,
        chainId: params.chainId,
        amountBaseUnits: initialAmountWei.toString(),
        status: 'pending',
        createdAt: data?.createdAt ?? now,
        updatedAt: now,
      });
      return { acquired: true as const, restoreStored: false };
    });

    if (!lock.acquired) {
      if (lock.restoreStored) {
        await saveLocalBalance({
          uid: params.uid,
          chainId: params.chainId,
          address: params.walletAddress,
          balanceWei: initialAmountWei,
          initialGrantWei: initialAmountWei,
        });
      }
      return { funded: false, alreadyClaimed: true };
    }

    try {
      await saveLocalBalance({
        uid: params.uid,
        chainId: params.chainId,
        address: params.walletAddress,
        balanceWei: initialAmountWei,
        initialGrantWei: initialAmountWei,
      });
      await claimRef.update({
        status: 'completed',
        fundedAt: now,
        updatedAt: new Date().toISOString(),
      });
      return { funded: true, amountBaseUnits: initialAmountWei.toString() };
    } catch (error) {
      logger.warn({ uid: params.uid, errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Firestore local wallet grant failed');
      await claimRef.update({ status: 'failed', updatedAt: new Date().toISOString() }).catch(() => {});
      return { funded: false, reason: 'FAUCET_STORAGE_ERROR' };
    }
  }

  let provider;
  try {
    provider = await rpcProvider(params.chainId, 'local');
    const [currentBalance, storedBalance] = await Promise.all([
      withTimeout(provider.getBalance(params.walletAddress), 10_000),
      getStoredLocalBalance(params.walletAddress),
    ]);

    let targetGrantWei = initialAmountWei;
    let isInitialGrant = true;

    const lock = await db.runTransaction(async (tx) => {
      const snap = await tx.get(claimRef);
      const data = snap.data();
      const pendingFresh = data?.status === 'pending'
        && Number.isFinite(Date.parse(String(data.updatedAt ?? '')))
        && (Date.now() - Date.parse(String(data.updatedAt)) < 30_000);
      if (pendingFresh) return { acquired: false as const };

      if (data?.status === 'completed') {
        const sameWallet = typeof data.address === 'string'
          && data.address.toLowerCase() === params.walletAddress.toLowerCase();
        if (!sameWallet) {
          return { acquired: false as const };
        }
        // Already granted before: if chain still has funds, just make sure Firestore has it saved.
        if (currentBalance > 0n) {
          return { acquired: false as const, syncOnChain: storedBalance === null };
        }
        // Local chain restarted with 0 balance: restore saved Firestore balance (never overwrite with 20 ETH).
        const saved = storedBalance ?? initialAmountWei;
        if (saved <= 0n) {
          return { acquired: false as const };
        }
        isInitialGrant = false;
        targetGrantWei = saved;
      }

      tx.set(claimRef, {
        uid: params.uid,
        address: params.walletAddress,
        chainId: params.chainId,
        amountBaseUnits: targetGrantWei.toString(),
        status: 'pending',
        createdAt: data?.createdAt ?? now,
        updatedAt: now,
      });
      return { acquired: true as const, syncOnChain: false };
    });

    if (!lock.acquired) {
      if (lock.syncOnChain && currentBalance > 0n) {
        await saveLocalBalance({
          uid: params.uid,
          chainId: params.chainId,
          address: params.walletAddress,
          balanceWei: currentBalance,
          initialGrantWei: initialAmountWei,
        }).catch(() => {});
      }
      return { funded: false, alreadyClaimed: true };
    }

    await setLocalChainBalance(provider, params.walletAddress, targetGrantWei);
    await saveLocalBalance({
      uid: params.uid,
      chainId: params.chainId,
      address: params.walletAddress,
      balanceWei: targetGrantWei,
      ...(isInitialGrant ? { initialGrantWei: initialAmountWei } : {}),
    });
    await claimRef.update({
      status: 'completed',
      fundedAt: now,
      updatedAt: new Date().toISOString(),
    });
    return { funded: isInitialGrant, amountBaseUnits: targetGrantWei.toString() };
  } catch (error) {
    logger.warn({ uid: params.uid, errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Local testnet faucet funding failed');
    await claimRef.update({
      status: 'failed',
      updatedAt: new Date().toISOString(),
    }).catch(() => {});
    return { funded: false, reason: 'FAUCET_RPC_ERROR' };
  } finally {
    provider?.destroy();
  }
}

export async function ensureHostedLocalBalance(params: {
  uid?: string;
  chainId: number;
  address: string;
}): Promise<bigint> {
  const existing = await getStoredLocalBalance(params.address);
  if (existing !== null) return existing;
  if (params.uid) {
    await fundNewUserWallet({ uid: params.uid, walletAddress: params.address, chainId: params.chainId }).catch(() => undefined);
    const funded = await getStoredLocalBalance(params.address);
    if (funded !== null) return funded;
  }
  return 0n;
}
