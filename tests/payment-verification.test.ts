import { describe, it, expect } from 'vitest';
import { Wallet, ZeroAddress, id } from 'ethers';
import { assessRisk } from '../apps/api/src/services/risk.js';
import { processorInterface, matchesTransaction, matchingPaymentEvent, confirmationDepth } from '../apps/api/src/services/paymentVerification.js';

const sender = Wallet.createRandom().address, recipient = Wallet.createRandom().address, processorAddress = Wallet.createRandom().address;
const expected = { sender, recipient, processorAddress, amountBaseUnits: '10000000000000000', reference: id('payment-reference'), deadline: 2000000000 };
const data = processorInterface.encodeFunctionData('payNative', [recipient, expected.reference, expected.deadline]);
const tx = { from: sender, to: processorAddress, value: BigInt(expected.amountBaseUnits), data };
const event = processorInterface.encodeEventLog(processorInterface.getEvent('PaymentProcessed')!, [expected.reference, sender, recipient, ZeroAddress, BigInt(expected.amountBaseUnits)]);
const log = { address: processorAddress, topics: event.topics, data: event.data, index: 0 };
describe('payment verification invariants', () => {
  it('matches sender, processor, recipient, reference, amount and deadline', () => {
    expect(matchesTransaction(tx, expected)).toBe(true);
    expect(matchesTransaction({ ...tx, from: recipient }, expected)).toBe(false);
    expect(matchesTransaction({ ...tx, to: recipient }, expected)).toBe(false);
    expect(matchesTransaction({ ...tx, value: 1n }, expected)).toBe(false);
    expect(matchesTransaction({ ...tx, data: processorInterface.encodeFunctionData('payNative', [recipient, expected.reference, expected.deadline - 1]) }, expected)).toBe(false);
  });
  it('accepts only the exact contract event, not a lookalike or different recipient', () => {
    expect(matchingPaymentEvent([log], expected)).toEqual(log);
    expect(matchingPaymentEvent([{ ...log, address: recipient }], expected)).toBeNull();
    expect(matchingPaymentEvent([log], { ...expected, recipient: sender })).toBeNull();
    expect(matchingPaymentEvent([log], { ...expected, amountBaseUnits: '1' })).toBeNull();
    expect(matchingPaymentEvent([], expected)).toBeNull();
  });
  it('calculates confirmation depth without underflow', () => { expect(confirmationDepth(102, 100)).toBe(3); expect(confirmationDepth(99, 100)).toBe(0); });
  it('provides explainable rules and escalates repeated high-value attempts without labelling anyone fraudulent', () => {
    const now = Date.now(), recent = Array.from({ length: 5 }, () => ({ recipient, amountBaseUnits: '1000000000000000000', status: 'submitted', createdAt: new Date(now).toISOString() }));
    const risk = assessRisk({ recipient, amountBaseUnits: '1000000000000000000', recent, now });
    expect(risk.category).toBe('high'); expect(risk.reviewRequired).toBe(true); expect(risk.reasons.length).toBeGreaterThan(1);
  });
});
