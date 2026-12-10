import type { Request } from 'express';
import { JsonRpcProvider, getAddress, keccak256 } from 'ethers';
import { env, rpcUrlForMode, type NetworkMode } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';
import { waitForLocalChainReady } from './localChain.js';
import { SEPOLIA_CHAIN_ID } from '@easystart/shared';

export function requestNetworkMode(req: Request): NetworkMode {
  const header = req.header('X-Network-Mode')?.trim().toLowerCase();
  const query = typeof req.query.mode === 'string' ? req.query.mode.trim().toLowerCase() : '';
  const raw = header || query;
  if (raw === 'sepolia') return 'sepolia';
  if (raw === 'local' || raw === 'ethereum') return 'local';
  return env.localFaucetUrl ? 'local' : 'sepolia';
}

export function assertSupportedChain(chainId: number) {
  if (chainId !== SEPOLIA_CHAIN_ID) throw new ApiError(400, 'UNSUPPORTED_CHAIN', 'Only the Ethereum Sepolia test network is configured.');
}
export function normalizedAddress(value: string) {
  try { return getAddress(value.toLowerCase()); } catch { throw new ApiError(400, 'INVALID_ADDRESS', 'Enter a valid wallet address.'); }
}
export async function rpcProvider(chainId: number, mode: NetworkMode = 'local') {
  assertSupportedChain(chainId);
  if (mode === 'local') await waitForLocalChainReady();
  const rpcUrl = rpcUrlForMode(mode);
  if (!rpcUrl) throw new ApiError(503, 'RPC_NOT_CONFIGURED', 'The RPC connection is not configured.');
  const provider = new JsonRpcProvider(rpcUrl, undefined, { batchMaxCount: 1 });
  try {
    const network = await withTimeout(provider.getNetwork(), 10_000);
    if (Number(network.chainId) !== chainId) throw new ApiError(503, 'WRONG_RPC_NETWORK', 'The configured RPC is connected to the wrong network.');
    return provider;
  } catch (error) { provider.destroy(); if (error instanceof ApiError) throw error; throw new ApiError(503, 'RPC_UNAVAILABLE', 'The blockchain connection is temporarily unavailable.'); }
}
export async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<T>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('RPC timeout')), ms); })]); }
  finally { if (timer) clearTimeout(timer); }
}

/** Pin the actual runtime bytecode, not just an address or a claimed ABI.
 * The configured hash must be obtained and reviewed independently; it is not a security audit.
 */
export async function assertProcessorCode(provider: JsonRpcProvider, address: string, expectedHash: unknown, blockTag?: number) {
  if (typeof expectedHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(expectedHash)) {
    throw new ApiError(503, 'PROCESSOR_HASH_NOT_CONFIGURED', 'A reviewed processor runtime code hash is required.');
  }
  let code: string;
  try { code = await withTimeout(provider.getCode(address, blockTag), 10_000); }
  catch { throw new ApiError(503, 'RPC_UNAVAILABLE', 'Could not inspect the payment contract on the blockchain.'); }
  if (code === '0x') throw new ApiError(503, 'CONTRACT_NOT_DEPLOYED', 'No payment contract exists at the configured address.');
  if (keccak256(code).toLowerCase() !== expectedHash.toLowerCase()) {
    throw new ApiError(503, 'CONTRACT_CODE_MISMATCH', 'The payment contract bytecode does not match the reviewed deployment.');
  }
}
