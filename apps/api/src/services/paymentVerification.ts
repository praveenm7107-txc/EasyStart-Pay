import { Interface, ZeroAddress, getAddress } from 'ethers';

/** Must match the separately compiled PaymentProcessor contract. */
export const processorInterface = new Interface([
  'function payNative(address recipient, bytes32 reference, uint64 deadline) payable',
  'event PaymentProcessed(bytes32 indexed reference, address indexed sender, address indexed recipient, address token, uint256 amount)',
]);
export interface ExpectedPayment { sender: string; recipient: string; amountBaseUnits: string; reference: string; deadline: number; processorAddress: string }
export interface TransactionView { from: string; to: string | null; data: string; value: bigint }
export interface LogView { address: string; topics: readonly string[]; data: string; index: number }
export function matchesTransaction(tx: TransactionView, expected: ExpectedPayment): boolean {
  try {
    if (getAddress(tx.from.toLowerCase()) !== getAddress(expected.sender.toLowerCase()) || !tx.to || getAddress(tx.to.toLowerCase()) !== getAddress(expected.processorAddress.toLowerCase()) || tx.value !== BigInt(expected.amountBaseUnits)) return false;
    const decoded = processorInterface.parseTransaction({ data: tx.data, value: tx.value });
    return decoded?.name === 'payNative' && getAddress(String(decoded.args[0]).toLowerCase()) === getAddress(expected.recipient.toLowerCase()) && String(decoded.args[1]).toLowerCase() === expected.reference.toLowerCase() && BigInt(decoded.args[2]) === BigInt(expected.deadline);
  } catch { return false; }
}
export function matchingPaymentEvent(logs: readonly LogView[], expected: ExpectedPayment): LogView | null {
  for (const log of logs) {
    try {
      if (getAddress(log.address.toLowerCase()) !== getAddress(expected.processorAddress.toLowerCase())) continue;
      const event = processorInterface.parseLog({ topics: [...log.topics], data: log.data });
      if (event?.name === 'PaymentProcessed' && String(event.args[0]).toLowerCase() === expected.reference.toLowerCase() && getAddress(String(event.args[1]).toLowerCase()) === getAddress(expected.sender.toLowerCase()) && getAddress(String(event.args[2]).toLowerCase()) === getAddress(expected.recipient.toLowerCase()) && getAddress(String(event.args[3]).toLowerCase()) === ZeroAddress && BigInt(event.args[4]) === BigInt(expected.amountBaseUnits)) return log;
    } catch { /* unrelated log; continue */ }
  }
  return null;
}
export function confirmationDepth(latestBlock: number, receiptBlock: number): number { return Math.max(0, latestBlock - receiptBlock + 1); }
