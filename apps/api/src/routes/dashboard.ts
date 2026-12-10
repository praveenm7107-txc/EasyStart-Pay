import { Router } from 'express';
import type { DashboardData, TransactionRecord } from '@easystart/shared';
import { env } from '../config/env.js';
import { firestore } from '../config/firebase.js';
import { authenticate, principal } from '../middleware/auth.js';
import { getWallets } from './wallets.js';
import { requestNetworkMode, rpcProvider, withTimeout } from '../services/chain.js';
import { ensureLocalWalletSynced } from '../services/localBalanceStore.js';
import { ensureHostedLocalBalance } from '../services/localFaucet.js';

export const dashboardRouter = Router();
dashboardRouter.use(authenticate);
export function toTransaction(id: string, d: FirebaseFirestore.DocumentData, uid: string): TransactionRecord {
  return { id, sender: d.sender, recipient: d.recipient, amountBaseUnits: d.amountBaseUnits, chainId: d.chainId, tokenAddress: d.tokenAddress ?? null, status: d.status, description: d.description ?? '', transactionHash: d.transactionHash ?? null, createdAt: d.createdAt, confirmedAt: d.confirmedAt ?? null, direction: d.ownerUid === uid ? 'out' : 'in' };
}
dashboardRouter.get('/', async (req, res) => {
  const uid = principal(req).uid, now = new Date();
  const mode = requestNetworkMode(req);
  const requestedAddress = req.header('X-Wallet-Address')?.trim().toLowerCase() || '';
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const [wallets, recentSnapshot, monthlySnapshot] = await Promise.all([
    getWallets(uid),
    firestore().collection('transactions').where('participantUids', 'array-contains', uid).orderBy('createdAt', 'desc').limit(50).get(),
    firestore().collection('transactions').where('participantUids', 'array-contains', uid).where('createdAt', '>=', start).orderBy('createdAt', 'desc').limit(1000).get(),
  ]);
  const modeWallets = wallets.filter((w) => (w.mode ?? 'local') === mode);
  const wallet = (requestedAddress ? modeWallets.find((w) => w.address.toLowerCase() === requestedAddress) : undefined)
    ?? modeWallets.find((w) => w.isPrimary)
    ?? modeWallets[0]
    ?? null;
  let balanceBaseUnits: string | null = null, balanceError: string | undefined;
  if (wallet) {
    try {
      if (mode === 'local' && !env.localTestnet) {
        balanceBaseUnits = (await ensureHostedLocalBalance({ uid, chainId: wallet.chainId, address: wallet.address })).toString();
      } else {
        const provider = await rpcProvider(wallet.chainId, mode);
        try {
          balanceBaseUnits = mode === 'local'
            ? (await ensureLocalWalletSynced({ provider, uid, walletId: wallet.id, chainId: wallet.chainId, address: wallet.address })).toString()
            : (await withTimeout(provider.getBalance(wallet.address), 10_000)).toString();
        } finally { provider.destroy(); }
      }
    }
    catch { balanceError = 'Balance unavailable. Check the blockchain connection.'; }
  }
  let incoming = 0n, outgoing = 0n, pendingCount = 0;
  const daily = new Map<string, { day: string; incomingBaseUnits: bigint; outgoingBaseUnits: bigint }>();
  for (const doc of monthlySnapshot.docs) {
    const raw = doc.data();
    if ((raw.networkMode ?? 'local') !== mode) continue;
    const t = toTransaction(doc.id, raw, uid);
    if (['created', 'risk_check', 'awaiting_signature', 'signing', 'submitted', 'confirming'].includes(t.status)) pendingCount++;
    if (t.status !== 'confirmed' || t.tokenAddress !== null) continue;
    const amount = BigInt(t.amountBaseUnits); const isOut = t.direction === 'out';
    if (isOut) outgoing += amount; else incoming += amount;
    const day = t.createdAt.slice(0, 10), bucket = daily.get(day) ?? { day, incomingBaseUnits: 0n, outgoingBaseUnits: 0n };
    if (isOut) bucket.outgoingBaseUnits += amount; else bucket.incomingBaseUnits += amount;
    daily.set(day, bucket);
  }
  const recentFiltered = recentSnapshot.docs.filter((d) => (d.data().networkMode ?? 'local') === mode).slice(0, 6);
  const data: DashboardData & { metricsTruncated: boolean } = {
    wallet, balanceBaseUnits, balanceError, incomingBaseUnits: incoming.toString(), outgoingBaseUnits: outgoing.toString(), pendingCount,
    transactions: recentFiltered.map((d) => toTransaction(d.id, d.data(), uid)),
    monthly: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day)).map((v) => ({ ...v, incomingBaseUnits: v.incomingBaseUnits.toString(), outgoingBaseUnits: v.outgoingBaseUnits.toString() })),
    metricsTruncated: monthlySnapshot.size === 1000,
  };
  res.json({ success: true, data });
});
