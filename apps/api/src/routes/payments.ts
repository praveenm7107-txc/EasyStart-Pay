import { Router } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { id as hashText, keccak256, parseEther, toUtf8Bytes, verifyMessage, ZeroAddress } from 'ethers';
import { z } from 'zod';
import { HASH_PATTERN, paymentDraftSchema, type PaymentIntent, type RiskAssessment } from '@easystart/shared';
import { firestore } from '../config/firebase.js';
import { env, processorConfigForMode, type NetworkMode } from '../config/env.js';
import { authenticate, principal } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import { assertProcessorCode, assertSupportedChain, normalizedAddress, requestNetworkMode, rpcProvider, withTimeout } from '../services/chain.js';
import { LOCAL_BALANCES_COLLECTION, preHydrateLocalAccountsOnChain } from '../services/localBalanceStore.js';
import { ensureHostedLocalBalance } from '../services/localFaucet.js';
import { assessRisk } from '../services/risk.js';
import { matchesTransaction, processorInterface } from '../services/paymentVerification.js';
import { verifyPayment } from '../services/verifyPayment.js';
import { getWallets } from './wallets.js';
import { toTransaction } from './dashboard.js';

export const paymentsRouter = Router();
paymentsRouter.use(authenticate);
const uuidSchema = z.string().uuid();
const HOSTED_LOCAL_GAS_LIMIT = '21000';
const HOSTED_LOCAL_FEE_PER_GAS_WEI = 1_000_000_000n;
const HOSTED_LOCAL_FEE_WEI = BigInt(HOSTED_LOCAL_GAS_LIMIT) * HOSTED_LOCAL_FEE_PER_GAS_WEI;

function hostedLocalTransferMessage(params: {
  id: string;
  reference: string;
  sender: string;
  recipient: string;
  amountBaseUnits: string;
  chainId: number;
}) {
  return [
    'EasyStart Pay local transfer authorization',
    `Payment: ${params.id}`,
    `Reference: ${params.reference}`,
    `From: ${params.sender.toLowerCase()}`,
    `To: ${params.recipient.toLowerCase()}`,
    `Amount: ${params.amountBaseUnits}`,
    `Chain: ${params.chainId}`,
  ].join('\n');
}

function processorAddress(mode: NetworkMode) {
  if (!env.experimentalPayments) throw new ApiError(503, 'PAYMENTS_DISABLED', 'Experimental testnet sending is disabled until reconciliation and deployment reviews are complete.');
  const cfg = processorConfigForMode(mode);
  if (mode === 'local' && !env.localTestnet) {
    return {
      address: cfg.address && cfg.address !== ZeroAddress ? normalizedAddress(cfg.address) : '0x0000000000000000000000000000000000000001',
      codeHash: /^0x[0-9a-fA-F]{64}$/.test(cfg.codeHash) ? cfg.codeHash.toLowerCase() : `0x${'0'.repeat(64)}`,
    };
  }
  if (!cfg.address || !cfg.rpcUrl || !/^0x[0-9a-fA-F]{64}$/.test(cfg.codeHash)) throw new ApiError(503, 'PAYMENTS_NOT_CONFIGURED', 'An RPC and verified payment contract must be configured before sending.');
  let address: string;
  try { address = normalizedAddress(cfg.address); } catch { throw new ApiError(503, 'PAYMENTS_NOT_CONFIGURED', 'The configured payment contract address is invalid.'); }
  if (address === ZeroAddress) throw new ApiError(503, 'PAYMENTS_NOT_CONFIGURED', 'The payment contract address is invalid.');
  return { address, codeHash: cfg.codeHash.toLowerCase() };
}
function assertCurrentProcessor(data: FirebaseFirestore.DocumentData, configured: { address: string; codeHash: string }) {
  if (String(data.processorAddress).toLowerCase() !== configured.address.toLowerCase() || String(data.processorCodeHash).toLowerCase() !== configured.codeHash) {
    throw new ApiError(409, 'PROCESSOR_CHANGED', 'The payment contract configuration changed. Do not sign this draft; it requires reconciliation.');
  }
}
function toPayment(id: string, d: FirebaseFirestore.DocumentData, uid: string): PaymentIntent {
  return { ...toTransaction(id, d, uid), senderWalletId: d.senderWalletId, paymentRequestId: d.paymentRequestId ?? null, reference: d.reference, deadline: d.deadline, processorAddress: d.processorAddress, risk: d.risk as RiskAssessment, confirmationCount: d.confirmationCount ?? 0, failureReason: d.failureReason ?? null };
}
async function ownedPayment(id: string, uid: string) {
  const snap = await firestore().collection('transactions').doc(uuidSchema.parse(id)).get(), data = snap.data();
  if (!data || data.ownerUid !== uid) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
  return { id: snap.id, data };
}
paymentsRouter.post('/drafts', async (req, res) => {
  const current = principal(req), input = paymentDraftSchema.parse(req.body), key = uuidSchema.parse(req.header('Idempotency-Key'));
  const mode = requestNetworkMode(req);
  if (current.email && !current.emailVerified) throw new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email before sending a payment.');
  assertSupportedChain(input.chainId);
  if (input.tokenAddress !== null) throw new ApiError(400, 'TOKEN_NOT_SUPPORTED', 'Only native Sepolia ETH payments are currently supported.');
  const { address: processor, codeHash } = processorAddress(mode), recipient = normalizedAddress(input.recipient), wallets = await getWallets(current.uid), sender = wallets.find((w) => w.id === input.senderWalletId && w.chainId === input.chainId);
  if (!sender) throw new ApiError(403, 'VERIFIED_WALLET_REQUIRED', 'A verified wallet is required to send a payment.');
  if (sender.address.toLowerCase() === recipient.toLowerCase()) throw new ApiError(400, 'SAME_RECIPIENT', 'Choose a different recipient wallet.');
  if (mode === 'local' && !env.localTestnet) {
    const balanceWei = await ensureHostedLocalBalance({ uid: current.uid, chainId: input.chainId, address: sender.address });
    if (balanceWei < BigInt(input.amountBaseUnits) + HOSTED_LOCAL_FEE_WEI) {
      throw new ApiError(400, 'INSUFFICIENT_BALANCE', 'Insufficient balance in your local Ethereum wallet (including network fee).');
    }
  }
  const db = firestore(), id = randomUUID(), now = Date.now(), createdAt = new Date(now).toISOString();
  const history = await db.collection('transactions').where('ownerUid', '==', current.uid).orderBy('createdAt', 'desc').limit(50).get();
  const risk = assessRisk({ amountBaseUnits: input.amountBaseUnits, recipient, recent: history.docs.map((d) => d.data()) });
  const canonical = { ...input, recipient, networkMode: mode, processorAddress: processor, processorCodeHash: codeHash };
  const payloadHash = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  const idemRef = db.collection('idempotencyKeys').doc(createHash('sha256').update(`${current.uid}:payment:${key}`).digest('hex'));
  const paymentRef = db.collection('transactions').doc(id);
  const result = await db.runTransaction(async (tx) => {
    const existing = await tx.get(idemRef);
    if (existing.exists) {
      if (existing.data()?.payloadHash !== payloadHash) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used with different payment details.');
      const prior = await tx.get(db.collection('transactions').doc(existing.data()!.resourceId));
      if (!prior.exists) throw new ApiError(409, 'IDEMPOTENCY_INCONSISTENT', 'The original payment is unavailable.');
      return toPayment(prior.id, prior.data()!, current.uid);
    }
    const requestRef = input.paymentRequestId ? db.collection('paymentRequests').doc(input.paymentRequestId) : null;
    const [requestSnap, recipientOwner] = await Promise.all([requestRef ? tx.get(requestRef) : Promise.resolve(null), tx.get(db.collection('walletOwners').doc(`${input.chainId}_${recipient.toLowerCase()}`))]);
    const requestData = requestSnap?.data();
    if (requestRef) {
      if (!requestData || requestData.status !== 'open' || Date.parse(requestData.expiresAt) <= now) throw new ApiError(410, 'REQUEST_NOT_OPEN', 'This payment request has expired or is no longer available.');
      if (requestData.chainId !== input.chainId || requestData.walletAddress.toLowerCase() !== recipient.toLowerCase() || (requestData.amountBaseUnits && requestData.amountBaseUnits !== input.amountBaseUnits)) throw new ApiError(400, 'REQUEST_MISMATCH', 'Payment details do not match the verified request.');
      // A cancelled, expired or failed draft could still have an unrecorded broadcast or reorg.
      // Do not recycle a request until independent chain reconciliation is implemented.
      if (requestData.activePaymentId) throw new ApiError(409, 'PAYMENT_IN_PROGRESS', 'A payment for this request requires reconciliation before it can be retried.');
    }
    const deadline = Math.floor(Math.min(now + 15 * 60_000, requestData ? Date.parse(requestData.expiresAt) : Number.MAX_SAFE_INTEGER) / 1000);
    // Bind the reference to the payer so another account cannot front-run and consume it.
    const suffix = hashText(input.paymentRequestId ? `easystart-request:${input.paymentRequestId}` : `easystart-payment:${id}`).slice(2, 26);
    const reference = `${sender.address.toLowerCase()}${suffix}`;
    const receiverUid = recipientOwner.data()?.uid;
    const status = risk.reviewRequired ? 'risk_check' : 'awaiting_signature';
    const data = { ownerUid: current.uid, participantUids: [current.uid], recipientUid: receiverUid ?? null, networkMode: mode, sender: sender.address, recipient, senderWalletId: sender.id, amountBaseUnits: input.amountBaseUnits, chainId: input.chainId, tokenAddress: null, description: input.description, paymentRequestId: input.paymentRequestId ?? null, reference, deadline, processorAddress: processor, processorCodeHash: codeHash, risk, status, transactionHash: null, confirmationCount: 0, createdAt, updatedAt: createdAt, statusHistory: [{ status: 'created', at: createdAt }, { status: 'risk_check', at: createdAt }, ...(status === 'awaiting_signature' ? [{ status, at: createdAt }] : [])] };
    tx.create(paymentRef, data); tx.create(idemRef, { ownerUid: current.uid, scope: 'payment', payloadHash, resourceId: id, createdAt });
    if (requestRef) tx.update(requestRef, { activePaymentId: id });
    if (risk.reviewRequired) tx.create(db.collection('fraudAlerts').doc(id), { paymentId: id, ownerUid: current.uid, score: risk.score, category: risk.category, reasons: risk.reasons, status: 'needs_review', createdAt });
    return toPayment(id, data, current.uid);
  });
  res.status(201).json({ success: true, data: result });
});
paymentsRouter.get('/:id', async (req, res) => { const current = principal(req), payment = await ownedPayment(req.params.id, current.uid); res.json({ success: true, data: toPayment(payment.id, payment.data, current.uid) }); });
paymentsRouter.get('/:id/quote', async (req, res) => {
  const uid = principal(req).uid;
  const { data } = await ownedPayment(req.params.id, uid);
  const mode: NetworkMode = data.networkMode === 'sepolia' ? 'sepolia' : 'local';
  const configuredProcessor = processorAddress(mode); // refuse new signing work when the experimental feature is disabled
  assertCurrentProcessor(data, configuredProcessor);
  if (data.status !== 'awaiting_signature' || data.deadline * 1000 <= Date.now()) throw new ApiError(409, 'PAYMENT_NOT_SIGNABLE', 'This payment is not available for signing.');
  if (mode === 'local' && !env.localTestnet) {
    const balanceWei = await ensureHostedLocalBalance({ uid, chainId: data.chainId, address: data.sender });
    if (balanceWei < BigInt(data.amountBaseUnits) + HOSTED_LOCAL_FEE_WEI) {
      throw new ApiError(400, 'INSUFFICIENT_BALANCE', 'Insufficient balance in your local Ethereum wallet (including network fee).');
    }
    return res.json({
      success: true,
      data: {
        gasLimit: HOSTED_LOCAL_GAS_LIMIT,
        feePerGasBaseUnits: HOSTED_LOCAL_FEE_PER_GAS_WEI.toString(),
        estimatedFeeBaseUnits: HOSTED_LOCAL_FEE_WEI.toString(),
        processorAddress: data.processorAddress,
        checkedAt: new Date().toISOString(),
      },
    });
  }
  const provider = await rpcProvider(data.chainId, mode), calldata = processorInterface.encodeFunctionData('payNative', [data.recipient, data.reference, data.deadline]);
  try {
    await assertProcessorCode(provider, data.processorAddress, data.processorCodeHash);
    const [fee, gas] = await Promise.all([withTimeout(provider.getFeeData(), 10_000), withTimeout(provider.estimateGas({ from: data.sender, to: data.processorAddress, data: calldata, value: BigInt(data.amountBaseUnits) }), 10_000)]);
    const price = fee.maxFeePerGas ?? fee.gasPrice;
    if (!price) throw new ApiError(503, 'GAS_UNAVAILABLE', 'A gas estimate is not available right now.');
    res.json({ success: true, data: { gasLimit: gas.toString(), feePerGasBaseUnits: price.toString(), estimatedFeeBaseUnits: (gas * price).toString(), processorAddress: data.processorAddress, checkedAt: new Date().toISOString() } });
  } catch (error) { if (error instanceof ApiError) throw error; throw new ApiError(503, 'GAS_ESTIMATION_FAILED', 'Could not estimate gas. Check the wallet balance and network configuration.'); } finally { provider.destroy(); }
});
// Claim the single signing attempt on the server before opening a wallet. If a browser
// disappears or the wallet outcome is unknown, the draft remains locked for reconciliation.
paymentsRouter.post('/:id/begin-signing', async (req, res) => {
  const uid = principal(req).uid, payment = await ownedPayment(req.params.id, uid);
  const mode: NetworkMode = payment.data.networkMode === 'sepolia' ? 'sepolia' : 'local';
  const configuredProcessor = processorAddress(mode);
  assertCurrentProcessor(payment.data, configuredProcessor);
  if (payment.data.status !== 'awaiting_signature' || payment.data.deadline * 1000 <= Date.now()) {
    throw new ApiError(409, 'SIGNING_ALREADY_STARTED', 'This payment is not available for a new signing attempt. Check its existing status.');
  }
  if (!(mode === 'local' && !env.localTestnet)) {
    const provider = await rpcProvider(payment.data.chainId, mode);
    try {
      await assertProcessorCode(provider, payment.data.processorAddress, payment.data.processorCodeHash);
      if (mode === 'local') {
        await preHydrateLocalAccountsOnChain(provider, [payment.data.sender, payment.data.recipient]);
      }
    }
    finally { provider.destroy(); }
  }
  const db = firestore(), ref = db.collection('transactions').doc(payment.id);
  const updated = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref), data = snap.data();
    if (!data || data.ownerUid !== uid) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
    if (data.status !== 'awaiting_signature' || data.transactionHash || data.deadline * 1000 <= Date.now()) {
      throw new ApiError(409, 'SIGNING_ALREADY_STARTED', 'A signing attempt is already in progress or this payment has expired. Do not sign again.');
    }
    const now = new Date().toISOString();
    const next = { ...data, status: 'signing', signingStartedAt: now, updatedAt: now, statusHistory: [...(data.statusHistory || []), { status: 'signing', at: now }] };
    tx.update(ref, next); return toPayment(payment.id, next, uid);
  });
  res.json({ success: true, data: updated });
});
paymentsRouter.post('/:id/submit', async (req, res) => {
  const input = z.object({ transactionHash: z.string().regex(HASH_PATTERN) }).strict().parse(req.body), transactionHash = input.transactionHash.toLowerCase(), uid = principal(req).uid;
  const { id, data } = await ownedPayment(req.params.id, uid);
  if (data.transactionHash === transactionHash && ['submitted', 'confirming', 'confirmed', 'failed'].includes(data.status)) return res.json({ success: true, data: toPayment(id, data, uid) });
  if (!['awaiting_signature', 'signing', 'cancelled', 'expired'].includes(data.status)) throw new ApiError(409, 'PAYMENT_NOT_SIGNABLE', 'This payment is not available for submission.');
  const mode: NetworkMode = data.networkMode === 'sepolia' ? 'sepolia' : 'local';
  const provider = await rpcProvider(data.chainId, mode);
  let chainTx; try { await assertProcessorCode(provider, data.processorAddress, data.processorCodeHash); chainTx = await withTimeout(provider.getTransaction(transactionHash), 10_000); } catch (error) { if (error instanceof ApiError) throw error; throw new ApiError(503, 'RPC_UNAVAILABLE', 'The blockchain connection is temporarily unavailable.'); } finally { provider.destroy(); }
  if (!chainTx) throw new ApiError(409, 'TRANSACTION_NOT_VISIBLE', 'The transaction is not visible on the RPC yet. Retry recording the same hash; do not sign again.');
  if (!matchesTransaction(chainTx, { sender: data.sender, recipient: data.recipient, amountBaseUnits: data.amountBaseUnits, reference: data.reference, deadline: data.deadline, processorAddress: data.processorAddress })) throw new ApiError(400, 'TRANSACTION_MISMATCH', 'The transaction does not match the authorized payment details.');
  const db = firestore(), ref = db.collection('transactions').doc(id), hashRef = db.collection('transactionHashes').doc(`${data.chainId}_${transactionHash.toLowerCase()}`);
  const result = await db.runTransaction(async (tx) => {
    const [current, hash] = await Promise.all([tx.get(ref), tx.get(hashRef)]), value = current.data();
    if (!value || value.ownerUid !== uid) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
    if (hash.exists && hash.data()?.paymentId !== id) throw new ApiError(409, 'DUPLICATE_TRANSACTION', 'This transaction hash is already associated with another payment.');
    if (value.transactionHash === transactionHash) return toPayment(id, value, uid);
    if (!['awaiting_signature', 'signing', 'cancelled', 'expired'].includes(value.status)) throw new ApiError(409, 'PAYMENT_NOT_SIGNABLE', 'This payment is no longer available for submission.');
    const updated = { ...value, participantUids: [...new Set([uid, ...(value.recipientUid && value.recipientUid !== uid ? [value.recipientUid] : [])])], transactionHash, status: 'submitted', updatedAt: new Date().toISOString(), statusHistory: [...(value.statusHistory || []), { status: 'submitted', at: new Date().toISOString() }] };
    tx.update(ref, updated); tx.set(hashRef, { paymentId: id, chainId: data.chainId, transactionHash, createdAt: new Date().toISOString() });
    return toPayment(id, updated, uid);
  });
  return res.json({ success: true, data: result });
});
paymentsRouter.post('/:id/execute-local', async (req, res) => {
  const { signature } = z.object({ signature: z.string().min(10).max(512) }).strict().parse(req.body);
  const uid = principal(req).uid;
  const { id, data } = await ownedPayment(req.params.id, uid);
  const mode: NetworkMode = data.networkMode === 'sepolia' ? 'sepolia' : 'local';
  if (mode !== 'local' || env.localTestnet) {
    throw new ApiError(400, 'LOCAL_LEDGER_ONLY', 'Hosted local execution is only available in hosted Ethereum mode.');
  }
  const configuredProcessor = processorAddress('local');
  assertCurrentProcessor(data, configuredProcessor);
  if (data.status === 'confirmed') return res.json({ success: true, data: toPayment(id, data, uid) });
  if (!['awaiting_signature', 'signing'].includes(data.status) || data.deadline * 1000 <= Date.now()) {
    throw new ApiError(409, 'PAYMENT_NOT_SIGNABLE', 'This payment is not available for completion.');
  }
  const expectedMessage = hostedLocalTransferMessage({
    id,
    reference: data.reference,
    sender: data.sender,
    recipient: data.recipient,
    amountBaseUnits: data.amountBaseUnits,
    chainId: data.chainId,
  });
  let recovered: string;
  try {
    recovered = normalizedAddress(verifyMessage(expectedMessage, signature));
  } catch {
    throw new ApiError(400, 'INVALID_SIGNATURE', 'Wallet signature verification failed.');
  }
  if (recovered.toLowerCase() !== String(data.sender).toLowerCase()) {
    throw new ApiError(403, 'SIGNER_MISMATCH', 'The signature does not match the payment sender wallet.');
  }

  const db = firestore();
  const paymentRef = db.collection('transactions').doc(id);
  const senderKey = String(data.sender).toLowerCase();
  const recipientKey = String(data.recipient).toLowerCase();
  const senderBalanceRef = db.collection(LOCAL_BALANCES_COLLECTION).doc(senderKey);
  const recipientBalanceRef = db.collection(LOCAL_BALANCES_COLLECTION).doc(recipientKey);
  const recipientOwnerRef = db.collection('walletOwners').doc(`${data.chainId}_${recipientKey}`);
  const requestRef = data.paymentRequestId ? db.collection('paymentRequests').doc(data.paymentRequestId) : null;
  const amountWei = BigInt(data.amountBaseUnits);
  const initialGrantWei = parseEther(env.localFaucetAmountEth);

  const result = await db.runTransaction(async (tx) => {
    const [paymentSnap, senderBalSnap, recipientBalSnap, recipientOwnerSnap, requestSnap] = await Promise.all([
      tx.get(paymentRef),
      tx.get(senderBalanceRef),
      tx.get(recipientBalanceRef),
      tx.get(recipientOwnerRef),
      requestRef ? tx.get(requestRef) : Promise.resolve(null),
    ]);
    const current = paymentSnap.data();
    if (!current || current.ownerUid !== uid) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
    if (current.status === 'confirmed') return toPayment(id, current, uid);
    if (!['awaiting_signature', 'signing'].includes(current.status)) {
      throw new ApiError(409, 'PAYMENT_NOT_SIGNABLE', 'This payment can no longer be completed.');
    }

    const senderFaucetSnap = !senderBalSnap.exists ? await tx.get(db.collection('faucetClaims').doc(uid)) : null;
    const recipientUid = typeof recipientOwnerSnap.data()?.uid === 'string'
      ? recipientOwnerSnap.data()!.uid as string
      : (typeof current.recipientUid === 'string' ? current.recipientUid : null);
    const recipientFaucetRef = recipientUid ? db.collection('faucetClaims').doc(recipientUid) : null;
    const recipientFaucetSnap = !recipientBalSnap.exists && recipientFaucetRef ? await tx.get(recipientFaucetRef) : null;

    let senderWei = typeof senderBalSnap.data()?.balanceBaseUnits === 'string' && /^\d+$/.test(senderBalSnap.data()!.balanceBaseUnits)
      ? BigInt(senderBalSnap.data()!.balanceBaseUnits)
      : (senderFaucetSnap?.data()?.status !== 'completed' ? initialGrantWei : 0n);

    if (senderWei < amountWei + HOSTED_LOCAL_FEE_WEI) {
      throw new ApiError(400, 'INSUFFICIENT_BALANCE', 'Insufficient balance in your local Ethereum wallet (including network fee).');
    }

    let recipientBaseWei = typeof recipientBalSnap.data()?.balanceBaseUnits === 'string' && /^\d+$/.test(recipientBalSnap.data()!.balanceBaseUnits)
      ? BigInt(recipientBalSnap.data()!.balanceBaseUnits)
      : (recipientFaucetRef && recipientFaucetSnap?.data()?.status !== 'completed' ? initialGrantWei : 0n);

    senderWei -= (amountWei + HOSTED_LOCAL_FEE_WEI);
    recipientBaseWei += amountWei;

    const nowIso = new Date().toISOString();
    const txHash = keccak256(toUtf8Bytes(`easystart-local:${id}:${current.reference}`));

    if (senderFaucetSnap && senderFaucetSnap.data()?.status !== 'completed') {
      tx.set(db.collection('faucetClaims').doc(uid), {
        uid,
        address: current.sender,
        chainId: current.chainId,
        amountBaseUnits: initialGrantWei.toString(),
        status: 'completed',
        fundedAt: nowIso,
        updatedAt: nowIso,
      }, { merge: true });
    }
    if (recipientFaucetRef && recipientFaucetSnap && recipientFaucetSnap.data()?.status !== 'completed') {
      tx.set(recipientFaucetRef, {
        uid: recipientUid,
        address: current.recipient,
        chainId: current.chainId,
        amountBaseUnits: initialGrantWei.toString(),
        status: 'completed',
        fundedAt: nowIso,
        updatedAt: nowIso,
      }, { merge: true });
    }

    tx.set(senderBalanceRef, {
      uid,
      chainId: current.chainId,
      address: current.sender,
      balanceBaseUnits: senderWei.toString(),
      updatedAt: nowIso,
    }, { merge: true });
    tx.set(recipientBalanceRef, {
      ...(recipientUid ? { uid: recipientUid } : {}),
      chainId: current.chainId,
      address: current.recipient,
      balanceBaseUnits: recipientBaseWei.toString(),
      updatedAt: nowIso,
    }, { merge: true });

    const participantUids = [...new Set([uid, ...(recipientUid && recipientUid !== uid ? [recipientUid] : [])])];
    const updated = {
      ...current,
      participantUids,
      recipientUid: recipientUid ?? null,
      transactionHash: txHash,
      status: 'confirmed',
      confirmationCount: 1,
      confirmedAt: nowIso,
      updatedAt: nowIso,
      statusHistory: [...(current.statusHistory || []), { status: 'confirmed', at: nowIso }],
    };
    tx.update(paymentRef, updated);
    if (requestRef && requestSnap?.exists && requestSnap.data()?.activePaymentId === id) {
      tx.update(requestRef, { status: 'paid', paidAt: nowIso, settledPaymentId: id });
    }
    return toPayment(id, updated, uid);
  });

  return res.json({ success: true, data: result });
});
paymentsRouter.post('/:id/verify', async (req, res) => { const id = uuidSchema.parse(req.params.id); res.json({ success: true, data: await verifyPayment(id, principal(req).uid) }); });
paymentsRouter.post('/:id/cancel', async (req, res) => {
  const id = uuidSchema.parse(req.params.id), uid = principal(req).uid, db = firestore();
  await db.runTransaction(async (tx) => {
    const ref = db.collection('transactions').doc(id), snap = await tx.get(ref), data = snap.data();
    if (!data || data.ownerUid !== uid) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
    if (data.status === 'cancelled') return;
    if (!['created', 'risk_check', 'awaiting_signature'].includes(data.status) || data.transactionHash) throw new ApiError(409, 'CANNOT_CANCEL', 'A submitted payment cannot be cancelled here.');
    tx.update(ref, { status: 'cancelled', updatedAt: new Date().toISOString(), statusHistory: [...(data.statusHistory || []), { status: 'cancelled', at: new Date().toISOString() }] });
    // The request stays locked: a signature obtained outside the app may still settle.
  });
  res.json({ success: true, data: { cancelled: true } });
});
