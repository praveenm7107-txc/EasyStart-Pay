import { firestore } from '../config/firebase.js';
import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';
import { assertProcessorCode, rpcProvider, withTimeout } from './chain.js';
import { syncConfirmedLocalPaymentBalances } from './localBalanceStore.js';
import { confirmationDepth, matchesTransaction, matchingPaymentEvent, type ExpectedPayment } from './paymentVerification.js';

type VerificationResult = { id: string; status: string; confirmationCount: number; failureReason: string | null; transactionHash: string | null };
export type VerificationFence = { ref: FirebaseFirestore.DocumentReference; owner: string; epoch: number; priorBlock?: { number: number; hash: string } };

/** Independently re-read a submitted payment. No confirmation status comes from the client. */
export async function verifyPayment(id: string, ownerUid?: string, fence?: VerificationFence): Promise<VerificationResult> {
  const db = firestore(), ref = db.collection('transactions').doc(id), snapshot = await ref.get(), payment = snapshot.data();
  if (!payment || (ownerUid && payment.ownerUid !== ownerUid)) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
  if (!payment.transactionHash || !['submitted', 'confirming', 'confirmed', 'failed'].includes(payment.status)) throw new ApiError(409, 'NOT_SUBMITTED', 'This payment has not been submitted for blockchain verification.');
  const mode = payment.networkMode === 'sepolia' ? 'sepolia' : 'local';
  const provider = await rpcProvider(payment.chainId, mode);
  try {
    const expected: ExpectedPayment = { sender: payment.sender, recipient: payment.recipient, amountBaseUnits: payment.amountBaseUnits, reference: payment.reference, deadline: payment.deadline, processorAddress: payment.processorAddress };
    let transaction, receipt;
    try { [transaction, receipt] = await Promise.all([withTimeout(provider.getTransaction(payment.transactionHash), 10_000), withTimeout(provider.getTransactionReceipt(payment.transactionHash), 10_000)]); }
    catch { throw new ApiError(503, 'RPC_UNAVAILABLE', 'The blockchain connection is temporarily unavailable.'); }
    if (transaction && !matchesTransaction(transaction, expected)) throw new ApiError(409, 'TRANSACTION_MISMATCH', 'The transaction does not match this payment.');
    let status = payment.status as string, confirmations = 0, reason: string | null = null, blockHash: string | null = null, blockNumber: number | null = null, eventIndex: number | null = null, gasUsed: string | null = null;
    let unchanged = false;
    if (!receipt || !transaction) {
      if (payment.status === 'confirmed' || payment.status === 'failed') {
        // Absence from one RPC is not proof of a reorg. Only downgrade a prior
        // final result if an available canonical block at its recorded height
        // actually differs. Older records may lack a height; a scanner can supply
        // its fenced journal height only when the saved receipt hash matches it.
        const previousHash = typeof payment.receiptBlockHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(payment.receiptBlockHash) ? payment.receiptBlockHash.toLowerCase() : null;
        const savedNumber = Number.isSafeInteger(payment.receiptBlockNumber) && payment.receiptBlockNumber >= 0 ? payment.receiptBlockNumber as number : null;
        const journalNumber = fence?.priorBlock && previousHash === fence.priorBlock.hash.toLowerCase() && Number.isSafeInteger(fence.priorBlock.number) && fence.priorBlock.number >= 0 ? fence.priorBlock.number : null;
        const priorNumber = savedNumber ?? journalNumber;
        if (!previousHash || priorNumber === null) throw new ApiError(503, 'PRIOR_BLOCK_UNKNOWN', 'The prior receipt block cannot be rechecked. The recorded state has not changed.');
        let priorBlock;
        try { priorBlock = await withTimeout(provider.getBlock(priorNumber), 10_000); }
        catch { throw new ApiError(503, 'RPC_UNAVAILABLE', 'The prior receipt block is unavailable. The recorded state has not changed.'); }
        if (!priorBlock?.hash || priorBlock.number !== priorNumber || !/^0x[0-9a-fA-F]{64}$/.test(priorBlock.hash) || priorBlock.hash.toLowerCase() === previousHash) {
          throw new ApiError(503, 'RECEIPT_UNAVAILABLE', 'The transaction or receipt is unavailable; canonicality is unknown. The recorded state has not changed.');
        }
        status = 'confirming'; reason = 'The previously recorded receipt block is no longer canonical; verification is in progress.';
      } else unchanged = true;
    } else {
      try {
        const [latest, block] = await Promise.all([withTimeout(provider.getBlockNumber(), 10_000), withTimeout(provider.getBlock(receipt.blockNumber), 10_000)]);
        if (!block?.hash || block.number !== receipt.blockNumber || !/^0x[0-9a-fA-F]{64}$/.test(block.hash)) throw new ApiError(503, 'RPC_UNAVAILABLE', 'The receipt block is unavailable. The recorded state has not changed.');
        if (block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) { status = 'confirming'; reason = 'The receipt is not in the current canonical block.'; }
        else {
          confirmations = confirmationDepth(latest, receipt.blockNumber); blockHash = receipt.blockHash; blockNumber = receipt.blockNumber; gasUsed = receipt.gasUsed.toString();
          let verifiedCode = true;
          try { await assertProcessorCode(provider, payment.processorAddress, payment.processorCodeHash, receipt.blockNumber); }
          catch (error) {
            if (error instanceof ApiError && ['CONTRACT_CODE_MISMATCH', 'CONTRACT_NOT_DEPLOYED', 'PROCESSOR_HASH_NOT_CONFIGURED'].includes(error.code)) {
              verifiedCode = false; reason = 'The contract code at the receipt block could not be verified.';
            } else throw error;
          }
          const event = receipt.status === 1 && verifiedCode ? matchingPaymentEvent(receipt.logs, expected) : null;
          eventIndex = event?.index ?? null;
          if (!verifiedCode || confirmations < env.confirmations) status = 'confirming';
          else if (receipt.status !== 1) { status = 'failed'; reason = 'The transaction reverted on chain.'; }
          else if (!event) { status = 'failed'; reason = 'The required payment event could not be verified.'; }
          else status = 'confirmed';
        }
      } catch (error) { if (error instanceof ApiError) throw error; throw new ApiError(503, 'RPC_UNAVAILABLE', 'The blockchain connection is temporarily unavailable.'); }
    }
    const verificationResult = await db.runTransaction(async (tx) => {
      const [currentSnapshot, fenceSnapshot] = await Promise.all([tx.get(ref), fence ? tx.get(fence.ref) : Promise.resolve(null)]), current = currentSnapshot.data();
      const guard = fenceSnapshot?.data();
      if (fence && (!guard || guard.leaseOwner !== fence.owner || guard.leaseEpoch !== fence.epoch || guard.leaseUntilMs <= Date.now())) throw new ApiError(409, 'INDEXER_LEASE_LOST', 'The event indexer lease is no longer held.');
      if (!current || (ownerUid && current.ownerUid !== ownerUid)) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
      const currentResult = (): VerificationResult => ({ id, status: current.status, confirmationCount: current.confirmationCount ?? 0, failureReason: current.failureReason ?? null, transactionHash: current.transactionHash ?? null });
      // Another verifier may have committed a more recent chain observation while this RPC
      // request was in flight. Do not overwrite it or report our stale observation as fact.
      if (!snapshot.updateTime?.isEqual(currentSnapshot.updateTime!) || current.transactionHash !== payment.transactionHash || !['submitted', 'confirming', 'confirmed', 'failed'].includes(current.status) || unchanged) return currentResult();
      const requestRef = current.paymentRequestId ? db.collection('paymentRequests').doc(current.paymentRequestId) : null;
      const eventRef = eventIndex !== null && status === 'confirmed' ? db.collection('chainEvents').doc(`${current.chainId}_${current.transactionHash.toLowerCase()}_${eventIndex}`) : null;
      const oldEventRef = current.status === 'confirmed' && status !== 'confirmed' && current.receiptLogIndex != null
        ? db.collection('chainEvents').doc(`${current.chainId}_${current.transactionHash.toLowerCase()}_${current.receiptLogIndex}`) : null;
      const [requestSnap, eventSnap, oldEventSnap] = await Promise.all([requestRef ? tx.get(requestRef) : Promise.resolve(null), eventRef ? tx.get(eventRef) : Promise.resolve(null), oldEventRef ? tx.get(oldEventRef) : Promise.resolve(null)]);
      if (eventSnap?.exists && eventSnap.data()?.paymentId !== id) throw new ApiError(409, 'DUPLICATE_CHAIN_EVENT', 'This blockchain event was already processed.');
      const now = new Date().toISOString(), reqData = requestSnap?.data();
      const canMarkPaid = Boolean(reqData && ((['open', 'expired'].includes(reqData.status) && reqData.activePaymentId === id) || (reqData.status === 'paid' && reqData.paidPaymentId === id && (!reqData.activePaymentId || reqData.activePaymentId === id))));
      const downgrading = current.status === 'confirmed' && status !== 'confirmed';
      const canRollback = Boolean(reqData && reqData.paidPaymentId === id && (!reqData.activePaymentId || reqData.activePaymentId === id));
      const requestConflict = Boolean(requestRef && ((status === 'confirmed' && !canMarkPaid) || (downgrading && !canRollback)));
      const update: FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData> = { status, confirmationCount: confirmations, failureReason: reason, receiptBlockHash: blockHash, receiptBlockNumber: blockNumber, receiptLogIndex: eventIndex, gasUsed, updatedAt: now };
      if (status === 'confirmed') update.confirmedAt = current.confirmedAt ?? now;
      else if (current.status === 'confirmed') update.confirmedAt = null;
      if (current.status !== status) update.statusHistory = [...(current.statusHistory || []), { status, at: now }];
      if (requestConflict) {
        update.reconciliationRequired = true; update.reconciliationReason = 'REQUEST_STATE_CONFLICT';
        tx.set(db.collection('reconciliationAlerts').doc(`request_${id}`), { paymentId: id, paymentRequestId: current.paymentRequestId, reason: 'REQUEST_STATE_CONFLICT', status: 'needs_review', lastObservedAt: now }, { merge: true });
      }
      tx.update(ref, update);
      if (eventRef) tx.set(eventRef, { paymentId: id, chainId: current.chainId, transactionHash: current.transactionHash, logIndex: eventIndex, blockHash, state: 'canonical', processedAt: now }, { merge: true });
      if (oldEventRef && oldEventSnap?.exists && oldEventSnap.data()?.paymentId === id) tx.update(oldEventRef, { state: 'orphaned', orphanedAt: now });
      if (requestRef && reqData) {
        if (status === 'confirmed' && canMarkPaid) tx.update(requestRef, { status: 'paid', paidPaymentId: id, paidAt: reqData.paidAt ?? now, activePaymentId: null });
        else if (downgrading && canRollback) tx.update(requestRef, { status: Date.parse(reqData.expiresAt) <= Date.now() ? 'expired' : 'open', paidPaymentId: null, paidAt: null, activePaymentId: id });
        else if (requestConflict && reqData.status === 'open' && !reqData.activePaymentId) tx.update(requestRef, { activePaymentId: id });
        // Never overwrite another payment's lock or paid marker. Conflicts require manual review.
      }
      return { id, status, confirmationCount: confirmations, failureReason: reason, transactionHash: current.transactionHash };
    });
    if (mode === 'local' && verificationResult.status === 'confirmed') {
      await syncConfirmedLocalPaymentBalances(provider, payment.sender, payment.recipient, payment.chainId);
    }
    return verificationResult;
  } finally { provider.destroy(); }
}
