import { z } from 'zod';

export const SEPOLIA_CHAIN_ID = 11155111;
export const ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
export const HASH_PATTERN = /^0x[a-fA-F0-9]{64}$/;
export const addressSchema = z.string().regex(ADDRESS_PATTERN, 'Enter a valid EVM wallet address');
export const baseUnitSchema = z.string().regex(/^[1-9]\d{0,77}$/, 'Amount must be a positive integer in base units')
  .refine((amount) => /^[0-9]+$/.test(amount) && BigInt(amount) <= (2n ** 256n - 1n), 'Amount is too large');

export const paymentStatuses = ['created', 'risk_check', 'awaiting_signature', 'signing', 'submitted', 'confirming', 'confirmed', 'failed', 'rejected', 'cancelled', 'expired'] as const;
export type PaymentStatus = (typeof paymentStatuses)[number];
export const allowedTransitions: Readonly<Record<PaymentStatus, readonly PaymentStatus[]>> = {
  created: ['risk_check', 'cancelled', 'expired'],
  risk_check: ['awaiting_signature', 'rejected', 'cancelled', 'expired'],
  awaiting_signature: ['signing', 'submitted', 'cancelled', 'expired'],
  signing: ['submitted'], // signing may already have broadcast; never silently retry or cancel
  submitted: ['confirming', 'confirmed', 'failed'], // a mature receipt can be verified on the first check
  confirming: ['confirmed', 'failed', 'submitted'],
  confirmed: ['confirming'], // a reorganization can invalidate an earlier receipt
  failed: ['confirming', 'confirmed'], rejected: [], cancelled: ['submitted'], expired: ['submitted'], // late hash recovery/reorg
};
export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean { return allowedTransitions[from].includes(to); }

export const paymentDraftSchema = z.object({
  senderWalletId: z.string().min(1).max(200),
  paymentRequestId: z.string().regex(/^[A-Za-z0-9_-]{24}$/).optional(),
  recipient: addressSchema,
  amountBaseUnits: baseUnitSchema,
  chainId: z.number().int().positive(),
  tokenAddress: addressSchema.nullable(),
  description: z.string().trim().max(140).default(''),
}).strict();
export const walletChallengeSchema = z.object({ address: addressSchema, chainId: z.number().int().positive() }).strict();
export const walletVerifySchema = z.object({ challengeId: z.string().uuid(), signature: z.string().regex(/^0x[a-fA-F0-9]+$/) }).strict();
export const paymentRequestSchema = z.object({ amountBaseUnits: baseUnitSchema.optional(), description: z.string().trim().max(140).default(''), expiresInHours: z.number().int().min(1).max(168).default(24) }).strict();
export type PaymentDraftInput = z.infer<typeof paymentDraftSchema>;

export type Role = 'user' | 'merchant' | 'support' | 'finance' | 'security' | 'super_admin';
export interface PublicConfig { chain: { id: number; name: string; symbol: string; explorer: string; confirmations: number }; services: { api: boolean; firebaseAdmin: boolean; rpcConfigured: boolean; paymentProcessorConfigured: boolean; experimentalPaymentsEnabled: boolean; appCheckRequired: boolean; localTestnet?: boolean; localFaucetEnabled?: boolean }; contracts?: { paymentProcessor: string | null } }
export interface WalletRecord { id: string; address: string; chainId: number; verifiedAt: string; isPrimary: boolean; mode?: 'local' | 'sepolia' }
export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'overdue' | 'cancelled';
export interface InvoiceRecord { id: string; invoiceNumber: string; ownerUid: string; clientName: string; clientEmail: string; amountBaseUnits: string; description: string; dueDate: string; status: InvoiceStatus; paymentRequestId: string | null; createdAt: string; updatedAt: string }
export const invoiceCreateSchema = z.object({
  clientName: z.string().trim().min(1, 'Enter a client name').max(120),
  clientEmail: z.string().trim().email('Enter a valid email').or(z.literal('')).default(''),
  amountBaseUnits: baseUnitSchema,
  description: z.string().trim().max(200).default(''),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid due date'),
  sendImmediately: z.boolean().default(true),
}).strict();
export interface TransactionRecord { id: string; sender: string; recipient: string; amountBaseUnits: string; chainId: number; tokenAddress: string | null; status: PaymentStatus; description: string; transactionHash: string | null; createdAt: string; confirmedAt?: string | null; direction?: 'in' | 'out' }
export interface PaymentRequestRecord { id: string; ownerUid: string; walletAddress: string; amountBaseUnits: string | null; description: string; status: 'open' | 'paid' | 'expired' | 'cancelled'; paymentInProgress: boolean; createdAt: string; expiresAt: string }
export interface DashboardData { wallet: WalletRecord | null; balanceBaseUnits: string | null; balanceError?: string; incomingBaseUnits: string; outgoingBaseUnits: string; pendingCount: number; transactions: TransactionRecord[]; monthly: { day: string; incomingBaseUnits: string; outgoingBaseUnits: string }[] }

export interface RiskAssessment { score: number; category: 'low' | 'medium' | 'high'; reasons: string[]; reviewRequired: boolean }
export interface PaymentIntent extends TransactionRecord { senderWalletId: string; paymentRequestId: string | null; reference: string; deadline: number; processorAddress: string; risk: RiskAssessment; confirmationCount: number; failureReason?: string | null }
export interface PaymentQuote { gasLimit: string; estimatedFeeBaseUnits: string; feePerGasBaseUnits: string; processorAddress: string; checkedAt: string }
