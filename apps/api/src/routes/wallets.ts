import { Router } from 'express';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { verifyMessage } from 'ethers';
import { walletChallengeSchema, walletVerifySchema, type WalletRecord } from '@easystart/shared';
import { env } from '../config/env.js';
import { firestore } from '../config/firebase.js';
import { authenticate, principal } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import { assertSupportedChain, normalizedAddress, requestNetworkMode, rpcProvider, withTimeout } from '../services/chain.js';
import { ensureLocalWalletSynced } from '../services/localBalanceStore.js';
import { ensureHostedLocalBalance, fundNewUserWallet } from '../services/localFaucet.js';

export const walletsRouter = Router();
walletsRouter.use(authenticate);
function toWallet(id: string, data: FirebaseFirestore.DocumentData): WalletRecord {
  return { id, address: data.address, chainId: data.chainId, verifiedAt: data.verifiedAt, isPrimary: data.isPrimary === true, mode: data.mode === 'sepolia' ? 'sepolia' : 'local' };
}
export async function getWallets(uid: string): Promise<WalletRecord[]> {
  const snap = await firestore().collection('wallets').where('uid', '==', uid).limit(30).get();
  return snap.docs.map((doc) => toWallet(doc.id, doc.data())).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
}
walletsRouter.get('/', async (req, res) => res.json({ success: true, data: await getWallets(principal(req).uid) }));
walletsRouter.post('/challenge', async (req, res) => {
  const { address: rawAddress, chainId } = walletChallengeSchema.parse(req.body);
  assertSupportedChain(chainId);
  const address = normalizedAddress(rawAddress);
  const uid = principal(req).uid;
  const mode = requestNetworkMode(req);
  const id = randomUUID(), nonce = randomBytes(24).toString('hex');
  const issuedAt = new Date().toISOString(), expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
  const message = `EasyStart Pay wallet ownership verification\n\nThis signature proves that you control this wallet. It does not authorize a transaction.\n\nAccount: ${uid}\nWallet: ${address}\nChain ID: ${chainId}\nNonce: ${nonce}\nIssued at: ${issuedAt}\nExpires at: ${expiresAt}`;
  await firestore().collection('walletChallenges').doc(id).create({ uid, address, chainId, mode, message, issuedAt, expiresAt, used: false });
  res.status(201).json({ success: true, data: { challengeId: id, message, expiresAt } });
});
walletsRouter.post('/verify', async (req, res) => {
  const { challengeId, signature } = walletVerifySchema.parse(req.body);
  const uid = principal(req).uid, db = firestore();
  const requestMode = requestNetworkMode(req);
  const challengeRef = db.collection('walletChallenges').doc(challengeId);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(challengeRef), challenge = snap.data();
    if (!challenge || challenge.uid !== uid || challenge.used || Date.parse(challenge.expiresAt) <= Date.now()) throw new ApiError(400, 'INVALID_CHALLENGE', 'This verification request is invalid or expired. Please try again.');
    let recovered: string;
    try { recovered = normalizedAddress(verifyMessage(challenge.message, signature)); } catch { throw new ApiError(400, 'INVALID_SIGNATURE', 'Wallet ownership could not be verified.'); }
    if (recovered !== challenge.address) throw new ApiError(400, 'INVALID_SIGNATURE', 'Wallet ownership could not be verified.');
    const addressKey = challenge.address.toLowerCase();
    const ownerRef = db.collection('walletOwners').doc(`${challenge.chainId}_${addressKey}`);
    const walletId = `${createHash('sha256').update(uid).digest('hex').slice(0, 24)}_${challenge.chainId}_${addressKey}`;
    const walletRef = db.collection('wallets').doc(walletId);
    const [owner, existingWallet, currentWallets] = await Promise.all([tx.get(ownerRef), tx.get(walletRef), tx.get(db.collection('wallets').where('uid', '==', uid).limit(30))]);
    if (!existingWallet.exists && currentWallets.size >= 30) throw new ApiError(409, 'WALLET_LIMIT_REACHED', 'This account has reached the wallet limit.');
    if (owner.exists && owner.data()?.uid !== uid) throw new ApiError(409, 'WALLET_ALREADY_CLAIMED', 'This wallet is already linked to another account.');
    const walletMode = (challenge.mode === 'sepolia' || requestMode === 'sepolia') ? 'sepolia' : 'local';
    if (existingWallet.exists && (existingWallet.data()?.mode ?? 'local') !== walletMode) {
      throw new ApiError(409, 'WALLET_MODE_CONFLICT', 'Local Ethereum and Sepolia modes must use separately generated wallet addresses.');
    }
    const sameModeWallets = currentWallets.docs.filter((d) => (d.data().mode ?? 'local') === walletMode);
    const data = { uid, address: challenge.address as string, chainId: challenge.chainId as number, mode: walletMode, verifiedAt: new Date().toISOString(), isPrimary: existingWallet.exists ? existingWallet.data()?.isPrimary === true : sameModeWallets.length === 0 };
    tx.set(ownerRef, { uid, address: challenge.address, chainId: challenge.chainId });
    tx.set(walletRef, data, { merge: true });
    tx.update(challengeRef, { used: true, usedAt: new Date().toISOString() });
    return { wallet: toWallet(walletId, data), walletMode };
  });
  const faucet = result.walletMode === 'local'
    ? await fundNewUserWallet({ uid, walletAddress: result.wallet.address, chainId: result.wallet.chainId }).catch(() => undefined)
    : undefined;
  res.json({ success: true, data: faucet?.funded ? { ...result.wallet, faucet } : result.wallet });
});
walletsRouter.post('/:id/primary', async (req, res) => {
  const uid = principal(req).uid, db = firestore();
  await db.runTransaction(async (tx) => {
    const all = await tx.get(db.collection('wallets').where('uid', '==', uid).limit(30));
    const target = all.docs.find((d) => d.id === req.params.id);
    if (!target) throw new ApiError(404, 'WALLET_NOT_FOUND', 'Wallet not found.');
    const targetMode = target.data().mode === 'sepolia' ? 'sepolia' : 'local';
    all.docs.forEach((doc) => {
      if ((doc.data().mode ?? 'local') === targetMode) {
        tx.update(doc.ref, { isPrimary: doc.id === req.params.id });
      }
    });
  });
  res.json({ success: true, data: { updated: true } });
});
walletsRouter.get('/:id/balance', async (req, res) => {
  const uid = principal(req).uid;
  const mode = requestNetworkMode(req);
  const snap = await firestore().collection('wallets').doc(req.params.id).get();
  const wallet = snap.data();
  if (!wallet || wallet.uid !== uid) throw new ApiError(404, 'WALLET_NOT_FOUND', 'Wallet not found.');
  if (mode === 'local' && !env.localTestnet) {
    try {
      const balance = await ensureHostedLocalBalance({ uid, chainId: wallet.chainId, address: wallet.address });
      return res.json({ success: true, data: { balanceBaseUnits: balance.toString(), symbol: 'ETH', chainId: wallet.chainId, checkedAt: new Date().toISOString() } });
    } catch {
      throw new ApiError(503, 'RPC_UNAVAILABLE', 'The wallet balance is temporarily unavailable.');
    }
  }
  const provider = await rpcProvider(wallet.chainId, mode);
  try {
    const balance = mode === 'local'
      ? await ensureLocalWalletSynced({ provider, uid, walletId: wallet.id, chainId: wallet.chainId, address: wallet.address })
      : await withTimeout(provider.getBalance(wallet.address), 10_000);
    res.json({ success: true, data: { balanceBaseUnits: balance.toString(), symbol: 'ETH', chainId: wallet.chainId, checkedAt: new Date().toISOString() } });
  }
  catch { throw new ApiError(503, 'RPC_UNAVAILABLE', 'The wallet balance is temporarily unavailable.'); }
  finally { provider.destroy(); }
});
walletsRouter.post('/:id/faucet', async (req, res) => {
  const uid = principal(req).uid;
  const snap = await firestore().collection('wallets').doc(req.params.id).get();
  const wallet = snap.data();
  if (!wallet || wallet.uid !== uid) throw new ApiError(404, 'WALLET_NOT_FOUND', 'Wallet not found.');
  if (wallet.mode === 'sepolia') throw new ApiError(400, 'FAUCET_LOCAL_ONLY', 'Default 20 ETH test balance is only available for local Ethereum wallets.');
  const result = await fundNewUserWallet({ uid, walletAddress: wallet.address, chainId: wallet.chainId });
  if (result.reason === 'FAUCET_DISABLED') throw new ApiError(503, 'FAUCET_DISABLED', 'Local testnet faucet is not enabled on this server.');
  if (result.alreadyClaimed) throw new ApiError(409, 'FAUCET_ALREADY_CLAIMED', 'Your account has already received its default test ETH grant.');
  if (!result.funded) throw new ApiError(503, 'FAUCET_UNAVAILABLE', 'Could not fund this wallet right now. Make sure the local Hardhat node is running.');
  res.json({ success: true, data: result });
});
