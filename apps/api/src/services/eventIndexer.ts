import { randomUUID } from 'node:crypto';
import { FieldValue, type DocumentData, type DocumentReference, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import { type Block, type JsonRpcProvider, type Log, ZeroAddress } from 'ethers';
import { SEPOLIA_CHAIN_ID } from '@easystart/shared';
import { firebaseCredentialStatus, firestore } from '../config/firebase.js';
import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';
import { assertProcessorCode, normalizedAddress, rpcProvider, withTimeout } from './chain.js';
import { matchingPaymentEvent, matchesTransaction, processorInterface, type ExpectedPayment } from './paymentVerification.js';
import { verifyPayment } from './verifyPayment.js';
import { logger } from './logger.js';

// This deliberately small, opt-in scanner is not a substitute for an audited indexer.
// It never unlocks a request and never declares an event confirmed without verifyPayment.
const RPC_TIMEOUT = 10_000;
const LEASE_MS = 120_000;
const WINDOW = 64;
const BLOCKS_PER_PASS = 20;
const MAX_EVENTS_PER_BLOCK = 100;
const topic = processorInterface.getEvent('PaymentProcessed')!.topicHash;

type Anchor = { number: number; hash: string };
type Stream = { chainId: number; processorAddress: string; processorCodeHash: string; startBlock: number; nextBlock: number; anchors: Anchor[]; leaseOwner: string | null; leaseEpoch: number; leaseUntilMs: number; halted: boolean; haltReason?: string };
type Lease = { owner: string; epoch: number };
type Work = { number: number; blockHash: string; state: 'processing' | 'complete' | 'orphaned'; paymentIds: string[]; observationIds: string[] };
type Outcome = 'matched' | 'unmatched' | 'ambiguous' | 'event_mismatch' | 'transaction_mismatch' | 'hash_conflict' | 'state_conflict' | 'risk_review_required' | 'malformed';
export type IndexerResult = { status: 'processed' | 'idle' | 'locked' | 'halted' | 'reorganized'; blocks: number; recovered: number; reason?: string };

// Workers start only via startEventIndexer() in server.ts.
export const eventIndexerStreamId = (address: string) => `${SEPOLIA_CHAIN_ID}_${address.toLowerCase()}`;
const blockId = (streamId: string, number: number) => `${streamId}_${number}`;
const observationId = (streamId: string, log: Log) => `${streamId}_${log.blockHash.toLowerCase().slice(2)}_${log.transactionHash.toLowerCase().slice(2)}_${log.index}`;
function fail(message: string): never { throw new Error(message); }

function assertLease(state: Stream | undefined, lease: Lease) {
  if (!state || state.leaseOwner !== lease.owner || state.leaseEpoch !== lease.epoch || state.leaseUntilMs <= Date.now()) fail('INDEXER_LEASE_LOST');
}
function streamValid(data: Stream, address: string, codeHash: string, startBlock: number) {
  return data.chainId === SEPOLIA_CHAIN_ID && data.processorAddress.toLowerCase() === address.toLowerCase() && data.processorCodeHash.toLowerCase() === codeHash.toLowerCase() && data.startBlock === startBlock && Number.isSafeInteger(data.nextBlock) && data.nextBlock >= startBlock && Array.isArray(data.anchors);
}
async function acquire(db: Firestore, stateRef: DocumentReference, address: string, codeHash: string, startBlock: number): Promise<Lease | 'locked' | 'halted'> {
  const owner = randomUUID();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(stateRef), state = snap.data() as Stream | undefined, now = Date.now();
    if (state && !streamValid(state, address, codeHash, startBlock)) fail('INDEXER_CONFIGURATION_CHANGED');
    if (state?.halted) return 'halted';
    if (state?.leaseOwner && state.leaseUntilMs > now) return 'locked';
    const epoch = (state?.leaseEpoch ?? 0) + 1;
    if (!state) tx.create(stateRef, { chainId: SEPOLIA_CHAIN_ID, processorAddress: address, processorCodeHash: codeHash.toLowerCase(), startBlock, nextBlock: startBlock, anchors: [], halted: false, leaseOwner: owner, leaseEpoch: epoch, leaseUntilMs: now + LEASE_MS, createdAt: new Date(now).toISOString() });
    else tx.update(stateRef, { leaseOwner: owner, leaseEpoch: epoch, leaseUntilMs: now + LEASE_MS });
    return { owner, epoch };
  });
}
async function renew(db: Firestore, stateRef: DocumentReference, lease: Lease): Promise<Stream> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(stateRef), state = snap.data() as Stream | undefined;
    assertLease(state, lease);
    tx.update(stateRef, { leaseUntilMs: Date.now() + LEASE_MS });
    return state!;
  });
}
async function release(db: Firestore, stateRef: DocumentReference, lease: Lease) {
  await db.runTransaction(async (tx) => {
    const state = (await tx.get(stateRef)).data() as Stream | undefined;
    if (state?.leaseOwner === lease.owner && state.leaseEpoch === lease.epoch) tx.update(stateRef, { leaseOwner: null, leaseUntilMs: 0 });
  });
}
async function getBlock(provider: JsonRpcProvider, number: number): Promise<Block | null> {
  return withTimeout(provider.getBlock(number), RPC_TIMEOUT);
}
async function initialAnchor(db: Firestore, stateRef: DocumentReference, lease: Lease, state: Stream, provider: JsonRpcProvider): Promise<Stream> {
  if (state.anchors.length || state.startBlock === 0) return state;
  if (state.nextBlock !== state.startBlock) fail('INDEXER_INVALID_ANCHOR');
  const block = await getBlock(provider, state.startBlock - 1);
  if (!block?.hash) fail('INDEXER_START_BLOCK_UNAVAILABLE');
  const anchor = { number: state.startBlock - 1, hash: block.hash.toLowerCase() };
  return db.runTransaction(async (tx) => {
    const current = (await tx.get(stateRef)).data() as Stream | undefined; assertLease(current, lease);
    if (!current || current.nextBlock !== state.startBlock || current.anchors.length) fail('INDEXER_STATE_CHANGED');
    tx.update(stateRef, { anchors: [anchor] });
    return { ...current, anchors: [anchor] };
  });
}

/** Roll back only records this scanner associated with an orphaned block. */
async function rollbackBlock(db: Firestore, stateRef: DocumentReference, lease: Lease, workRef: DocumentReference, work: Work) {
  if (work.state === 'orphaned') return;
  for (const id of work.paymentIds ?? []) {
    await renew(db, stateRef, lease);
    await verifyPayment(id, undefined, { ref: stateRef, owner: lease.owner, epoch: lease.epoch, priorBlock: { number: work.number, hash: work.blockHash } });
    const payment = (await db.collection('transactions').doc(id).get()).data();
    if (payment?.status === 'confirmed' && String(payment.receiptBlockHash).toLowerCase() === work.blockHash.toLowerCase()) fail('INDEXER_REORG_REVERIFY_INCOMPLETE');
  }
  await db.runTransaction(async (tx) => {
    const [stateSnap, workSnap] = await Promise.all([tx.get(stateRef), tx.get(workRef)]);
    assertLease(stateSnap.data() as Stream | undefined, lease);
    const current = workSnap.data() as Work | undefined;
    if (!current || current.blockHash !== work.blockHash) fail('INDEXER_BLOCK_CHANGED');
    if (current.state === 'orphaned') return;
    const now = new Date().toISOString();
    for (const id of current.observationIds ?? []) tx.set(db.collection('chainObservations').doc(id), { canonical: false, orphanedAt: now }, { merge: true });
    tx.update(workRef, { state: 'orphaned', orphanedAt: now });
  });
}

/** Returns a rewound state after a shallow reorg; a deeper one halts for an operator. */
async function repairReorg(db: Firestore, stateRef: DocumentReference, lease: Lease, streamId: string, state: Stream, provider: JsonRpcProvider): Promise<{ state: Stream; reorg: boolean; halted: boolean }> {
  if (!state.anchors.length) return { state, reorg: false, halted: false };
  // An unavailable historical block is not evidence of a different canonical block.
  // Establish every comparison needed to find the common ancestor before mutating
  // any payment, journal, or checkpoint; a flaky/non-archive RPC must not trigger
  // a false rollback or an erroneous deep-reorg halt.
  const canonicalHash = async (anchor: Anchor): Promise<string> => {
    let block: Block | null;
    try { block = await getBlock(provider, anchor.number); }
    catch { return fail('INDEXER_ANCHOR_UNAVAILABLE'); }
    if (!block?.hash || block.number !== anchor.number || !/^0x[0-9a-fA-F]{64}$/.test(block.hash)) fail('INDEXER_ANCHOR_UNAVAILABLE');
    return block.hash.toLowerCase();
  };
  const last = state.anchors.at(-1)!;
  if (await canonicalHash(last) === last.hash) return { state, reorg: false, halted: false };
  let common = -1;
  for (let i = state.anchors.length - 2; i >= 0; i--) {
    await renew(db, stateRef, lease);
    const anchor = state.anchors[i]!;
    if (await canonicalHash(anchor) === anchor.hash) { common = i; break; }
  }
  // An interrupted, not-yet-checkpointed block may also have associated a payment.
  const pendingRef = db.collection('chainIndexerBlocks').doc(blockId(streamId, state.nextBlock));
  const pending = (await pendingRef.get()).data() as Work | undefined;
  if (pending) await rollbackBlock(db, stateRef, lease, pendingRef, pending);
  for (const anchor of state.anchors.slice(common + 1).reverse()) {
    const ref = db.collection('chainIndexerBlocks').doc(blockId(streamId, anchor.number));
    const work = (await ref.get()).data() as Work | undefined;
    if (work && work.blockHash === anchor.hash) await rollbackBlock(db, stateRef, lease, ref, work);
  }
  if (common < 0) {
    await db.runTransaction(async (tx) => {
      const current = (await tx.get(stateRef)).data() as Stream | undefined; assertLease(current, lease);
      if (!current || current.nextBlock !== state.nextBlock) fail('INDEXER_STATE_CHANGED');
      tx.update(stateRef, { halted: true, haltReason: 'REORG_BEYOND_RETAINED_WINDOW', haltedAt: new Date().toISOString() });
    });
    logger.error({ streamId }, 'Event indexer halted: reorganization exceeds the retained checkpoint window');
    return { state: { ...state, halted: true }, reorg: true, halted: true };
  }
  const anchors = state.anchors.slice(0, common + 1), nextBlock = anchors.at(-1)!.number + 1;
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(stateRef)).data() as Stream | undefined; assertLease(current, lease);
    if (!current || current.nextBlock !== state.nextBlock) fail('INDEXER_STATE_CHANGED');
    tx.update(stateRef, { anchors, nextBlock, lastReorgAt: new Date().toISOString() });
  });
  return { state: { ...state, anchors, nextBlock }, reorg: true, halted: false };
}
async function prepareBlock(db: Firestore, stateRef: DocumentReference, lease: Lease, streamId: string, block: Block): Promise<DocumentReference> {
  if (!block.hash) fail('INDEXER_BLOCK_UNAVAILABLE');
  const ref = db.collection('chainIndexerBlocks').doc(blockId(streamId, block.number)), hash = block.hash.toLowerCase();
  const prior = (await ref.get()).data() as Work | undefined;
  if (prior && prior.blockHash !== hash) await rollbackBlock(db, stateRef, lease, ref, prior);
  await db.runTransaction(async (tx) => {
    const [stateSnap, workSnap] = await Promise.all([tx.get(stateRef), tx.get(ref)]);
    const state = stateSnap.data() as Stream | undefined; assertLease(state, lease);
    if (state?.nextBlock !== block.number) fail('INDEXER_STATE_CHANGED');
    const current = workSnap.data() as Work | undefined;
    if (current && current.blockHash !== hash && current.state !== 'orphaned') fail('INDEXER_BLOCK_CHANGED');
    if (!current || current.blockHash !== hash || current.state === 'orphaned') tx.set(ref, { number: block.number, blockHash: hash, state: 'processing', paymentIds: [], observationIds: [], startedAt: new Date().toISOString() });
  });
  return ref;
}

/** Store an observation atomically with any recovered hash and the block's rollback journal. */
async function recordObservation(db: Firestore, stateRef: DocumentReference, workRef: DocumentReference, lease: Lease, streamId: string, log: Log, outcome: Outcome, candidate?: DocumentSnapshot<DocumentData>): Promise<{ associated: boolean; recovered: boolean }> {
  const obsId = observationId(streamId, log), obsRef = db.collection('chainObservations').doc(obsId), hash = log.transactionHash.toLowerCase();
  const hashRef = db.collection('transactionHashes').doc(`${SEPOLIA_CHAIN_ID}_${hash}`);
  return db.runTransaction(async (tx) => {
    const [stateSnap, workSnap, paymentSnap, hashSnap] = await Promise.all([
      tx.get(stateRef), tx.get(workRef), candidate ? tx.get(candidate.ref) : Promise.resolve(null), candidate ? tx.get(hashRef) : Promise.resolve(null),
    ]);
    assertLease(stateSnap.data() as Stream | undefined, lease);
    const work = workSnap.data() as Work | undefined;
    if (!work || work.state === 'orphaned' || work.blockHash !== log.blockHash.toLowerCase()) fail('INDEXER_BLOCK_CHANGED');
    let decision = outcome, associated = false, recovered = false;
    const payment = paymentSnap?.data();
    if (candidate && (!paymentSnap?.exists || !candidate.updateTime?.isEqual(paymentSnap.updateTime!))) fail('INDEXER_PAYMENT_CHANGED');
    if (outcome === 'matched' && payment && paymentSnap) {
      const existingHash = typeof payment.transactionHash === 'string' ? payment.transactionHash.toLowerCase() : null;
      if (existingHash && existingHash !== hash || hashSnap?.exists && hashSnap.data()?.paymentId !== paymentSnap.id) decision = 'hash_conflict';
      else if (['risk_check', 'rejected'].includes(payment.status)) decision = 'risk_review_required';
      else if (!existingHash && !['awaiting_signature', 'signing', 'cancelled', 'expired'].includes(payment.status)) decision = 'state_conflict';
      else if (existingHash && !['submitted', 'confirming', 'confirmed', 'failed'].includes(payment.status)) decision = 'state_conflict';
      else {
        const now = new Date().toISOString();
        if (!existingHash) {
          recovered = true;
          tx.update(paymentSnap.ref, { transactionHash: hash, status: 'submitted', participantUids: [...new Set([payment.ownerUid, ...(payment.recipientUid && payment.recipientUid !== payment.ownerUid ? [payment.recipientUid] : [])])], recoveredByIndexerAt: now, updatedAt: now, statusHistory: [...(payment.statusHistory || []), { status: 'submitted', at: now }] });
        }
        // Repair a missing legacy guard as well; never steal an existing guard.
        if (!hashSnap?.exists) tx.create(hashRef, { paymentId: paymentSnap.id, chainId: SEPOLIA_CHAIN_ID, transactionHash: hash, createdAt: now });
        associated = true;
      }
    }
    tx.set(obsRef, { chainId: SEPOLIA_CHAIN_ID, processorAddress: log.address, blockNumber: log.blockNumber, blockHash: log.blockHash.toLowerCase(), transactionHash: hash, logIndex: log.index, outcome: decision, paymentId: candidate?.id ?? null, canonical: true, observedAt: new Date().toISOString() }, { merge: true });
    tx.update(workRef, { observationIds: FieldValue.arrayUnion(obsId), ...(associated && candidate ? { paymentIds: FieldValue.arrayUnion(candidate.id) } : {}) });
    return { associated, recovered };
  });
}
async function processEvent(db: Firestore, provider: JsonRpcProvider, stateRef: DocumentReference, workRef: DocumentReference, lease: Lease, streamId: string, address: string, codeHash: string, log: Log): Promise<boolean> {
  let reference: string;
  try {
    const event = processorInterface.parseLog({ topics: [...log.topics], data: log.data });
    if (!event || event.name !== 'PaymentProcessed') throw new Error('Invalid event');
    reference = String(event.args[0]).toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(reference)) throw new Error('Invalid reference');
  } catch { await recordObservation(db, stateRef, workRef, lease, streamId, log, 'malformed'); return false; }
  const matches = await db.collection('transactions').where('reference', '==', reference).where('chainId', '==', SEPOLIA_CHAIN_ID).where('processorAddress', '==', address).limit(2).get();
  if (matches.empty || matches.size > 1) {
    await recordObservation(db, stateRef, workRef, lease, streamId, log, matches.empty ? 'unmatched' : 'ambiguous'); return false;
  }
  const candidate = matches.docs[0]!, data = candidate.data();
  const expected: ExpectedPayment = { sender: data.sender, recipient: data.recipient, amountBaseUnits: data.amountBaseUnits, reference: data.reference, deadline: data.deadline, processorAddress: data.processorAddress };
  if (String(data.processorCodeHash).toLowerCase() !== codeHash.toLowerCase() || !matchingPaymentEvent([log], expected)) {
    await recordObservation(db, stateRef, workRef, lease, streamId, log, 'event_mismatch', candidate); return false;
  }
  const [transaction, receipt] = await Promise.all([withTimeout(provider.getTransaction(log.transactionHash), RPC_TIMEOUT), withTimeout(provider.getTransactionReceipt(log.transactionHash), RPC_TIMEOUT)]);
  if (!transaction || !receipt || receipt.blockHash.toLowerCase() !== log.blockHash.toLowerCase()) fail('INDEXER_RECEIPT_UNAVAILABLE');
  if (receipt.status !== 1 || !matchesTransaction(transaction, expected) || matchingPaymentEvent(receipt.logs, expected)?.index !== log.index) {
    await recordObservation(db, stateRef, workRef, lease, streamId, log, 'transaction_mismatch', candidate); return false;
  }
  await assertProcessorCode(provider, address, codeHash, receipt.blockNumber);
  const result = await recordObservation(db, stateRef, workRef, lease, streamId, log, 'matched', candidate);
  if (result.associated) await verifyPayment(candidate.id, undefined, { ref: stateRef, owner: lease.owner, epoch: lease.epoch }); // final state is assigned only by the server verifier
  return result.recovered;
}

/** A bounded one-pass event scan. Intended for isolated local/testnet experiments only. */
export async function runEventIndexerOnce(options: { startBlock?: number; batchBlocks?: number } = {}): Promise<IndexerResult> {
  const startBlock = options.startBlock ?? env.eventIndexerStartBlock;
  if (!Number.isSafeInteger(startBlock) || startBlock === null || startBlock < 0) throw new ApiError(503, 'INDEXER_NOT_CONFIGURED', 'An explicit event indexer start block is required.');
  if (!env.firebaseEnabled || !env.sepoliaRpcUrl || !env.paymentProcessor || !/^0x[0-9a-fA-F]{64}$/.test(env.processorCodeHash)) throw new ApiError(503, 'INDEXER_NOT_CONFIGURED', 'Event indexer dependencies are not configured.');
  const address = normalizedAddress(env.paymentProcessor), codeHash = env.processorCodeHash.toLowerCase();
  if (address === ZeroAddress) throw new ApiError(503, 'INDEXER_NOT_CONFIGURED', 'Event indexer contract address is invalid.');
  if (options.batchBlocks !== undefined && (!Number.isSafeInteger(options.batchBlocks) || options.batchBlocks < 1)) fail('INDEXER_INVALID_BATCH_SIZE');
  const batchBlocks = Math.min(BLOCKS_PER_PASS, options.batchBlocks ?? BLOCKS_PER_PASS);
  const db = firestore(), streamId = eventIndexerStreamId(address), stateRef = db.collection('chainIndexerStates').doc(streamId);
  const provider = await rpcProvider(SEPOLIA_CHAIN_ID);
  try {
    const acquired = await acquire(db, stateRef, address, codeHash, startBlock);
    if (acquired === 'locked' || acquired === 'halted') return { status: acquired, blocks: 0, recovered: 0 };
    const lease = acquired;
    try {
      let state = await initialAnchor(db, stateRef, lease, await renew(db, stateRef, lease), provider);
      const repaired = await repairReorg(db, stateRef, lease, streamId, state, provider);
      if (repaired.halted) return { status: 'halted', reason: 'REORG_BEYOND_RETAINED_WINDOW', blocks: 0, recovered: 0 };
      state = repaired.state;
      if (repaired.reorg) return { status: 'reorganized', blocks: 0, recovered: 0 };
      // Check the existing checkpoint for reorgs even if the deployment disappeared;
      // scanning new events still requires the current runtime to match.
      await assertProcessorCode(provider, address, codeHash);
      const latest = await withTimeout(provider.getBlockNumber(), RPC_TIMEOUT), eligible = latest - env.confirmations + 1;
      let blocks = 0, recovered = 0;
      while (state.nextBlock <= eligible && blocks < batchBlocks) {
        state = await renew(db, stateRef, lease);
        const number = state.nextBlock, block = await getBlock(provider, number);
        if (!block?.hash) fail('INDEXER_BLOCK_UNAVAILABLE');
        const blockHash = block.hash.toLowerCase();
        const previous = state.anchors.at(-1);
        if (previous && (previous.number !== number - 1 || block.parentHash.toLowerCase() !== previous.hash)) {
          const result = await repairReorg(db, stateRef, lease, streamId, state, provider);
          if (!result.reorg) fail('INDEXER_INCONSISTENT_CHAIN');
          return { status: result.halted ? 'halted' : 'reorganized', blocks, recovered, ...(result.halted ? { reason: 'REORG_BEYOND_RETAINED_WINDOW' } : {}) };
        }
        const workRef = await prepareBlock(db, stateRef, lease, streamId, block);
        const logs = await withTimeout(provider.getLogs({ address, topics: [topic], fromBlock: number, toBlock: number }), RPC_TIMEOUT);
        if (logs.length > MAX_EVENTS_PER_BLOCK) fail('INDEXER_EVENT_LIMIT_EXCEEDED');
        for (const log of logs) {
          await renew(db, stateRef, lease);
          if (log.blockNumber !== number || log.blockHash.toLowerCase() !== blockHash || log.address.toLowerCase() !== address.toLowerCase()) fail('INDEXER_NONCANONICAL_LOG');
          if (await processEvent(db, provider, stateRef, workRef, lease, streamId, address, codeHash, log)) recovered++;
        }
        const canonical = await getBlock(provider, number);
        if (!canonical?.hash || canonical.hash.toLowerCase() !== blockHash) fail('INDEXER_BLOCK_REORGANIZED_DURING_SCAN');
        const anchors = [...state.anchors, { number, hash: blockHash }].slice(-(WINDOW + 1));
        await db.runTransaction(async (tx) => {
          const [stateSnap, workSnap] = await Promise.all([tx.get(stateRef), tx.get(workRef)]);
          const current = stateSnap.data() as Stream | undefined; assertLease(current, lease);
          const work = workSnap.data() as Work | undefined;
          if (current?.nextBlock !== number || !work || work.blockHash !== blockHash || work.state === 'orphaned') fail('INDEXER_STATE_CHANGED');
          tx.update(stateRef, { nextBlock: number + 1, anchors, lastCompletedAt: new Date().toISOString() });
          tx.update(workRef, { state: 'complete', completedAt: new Date().toISOString() });
        });
        state = { ...state, nextBlock: number + 1, anchors }; blocks++;
      }
      return { status: blocks ? 'processed' : 'idle', blocks, recovered };
    } finally { await release(db, stateRef, lease).catch(() => logger.error('Event indexer lease could not be released')); }
  } finally { provider.destroy(); }
}

export function startEventIndexer() {
  if (!env.eventIndexerEnabled) return;
  if (env.eventIndexerStartBlock === null || !env.firebaseEnabled || !firebaseCredentialStatus().ready || !env.sepoliaRpcUrl || !env.paymentProcessor || !env.processorCodeHash) {
    logger.error('Experimental event indexer is not starting: required configuration is missing'); return;
  }
  let running = false;
  const run = async () => {
    if (running) return; running = true;
    try {
      const result = await runEventIndexerOnce();
      if (result.status === 'halted') logger.error({ reason: result.reason ?? 'OPERATOR_ACTION_REQUIRED' }, 'Experimental event indexer is halted');
      else if (result.blocks || result.status === 'reorganized') logger.info({ status: result.status, blocks: result.blocks, recovered: result.recovered }, 'Experimental event indexer pass completed');
    } catch (error) {
      // Provider exception text can contain credential-bearing RPC URLs; log only known codes.
      const code = error instanceof ApiError ? error.code : error instanceof Error && /^INDEXER_[A-Z_]+$/.test(error.message) ? error.message : 'INDEXER_FAILED';
      logger.error({ code }, 'Experimental event indexer pass failed and will retry');
    }
    finally { running = false; }
  };
  void run(); const timer = setInterval(() => void run(), 30_000); timer.unref();
  logger.warn('Experimental event indexer enabled; operator monitoring and independent review are required');
}
