import { BrowserProvider, Contract, JsonRpcProvider, Wallet, type ContractRunner, type Signer } from 'ethers';
import { defineChain, type ThirdwebClient } from 'thirdweb';
import { ethers6Adapter } from 'thirdweb/adapters/ethers6';
import { sepolia } from 'thirdweb/chains';
import type { Account } from 'thirdweb/wallets';
import { SEPOLIA_CHAIN_ID } from '@easystart/shared';

export function getSepoliaChain(localTestnet = false) {
  if (!localTestnet) return sepolia;
  const rpc = typeof window !== 'undefined' ? `${window.location.origin}/rpc` : 'http://127.0.0.1:8545';
  return defineChain({
    id: SEPOLIA_CHAIN_ID,
    name: 'Ethereum Sepolia (Local Hardhat)',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpc,
    testnet: true,
  });
}

export const PAYMENT_PROCESSOR_ABI = [
  'function payNative(address recipient, bytes32 referenceId, uint64 deadline) payable',
  'function payToken(address token, address recipient, uint256 amount, bytes32 referenceId, uint64 deadline)',
  'function payments(bytes32 referenceId) view returns (address sender, address recipient, address token, uint256 amount, uint64 timestamp)',
  'function approvedTokens(address token) view returns (bool)',
  'function paused() view returns (bool)',
  'event PaymentProcessed(bytes32 indexed referenceId, address indexed sender, address indexed recipient, address token, uint256 amount)',
] as const;

export const ESCROW_MANAGER_ABI = [
  'function createEscrow(bytes32 id, address seller, address token, uint256 amount, uint64 expiry)',
  'function fundEscrow(bytes32 id) payable',
  'function cancelUnfunded(bytes32 id)',
  'function confirmDelivery(bytes32 id)',
  'function requestRefund(bytes32 id)',
  'function acceptRefund(bytes32 id)',
  'function refundExpired(bytes32 id)',
  'function dispute(bytes32 id)',
  'function escrows(bytes32 id) view returns (address buyer, address seller, address token, uint256 amount, uint64 expiry, uint8 state)',
  'function paused() view returns (bool)',
] as const;

export const PAYMENT_SPLITTER_ABI = [
  'function splitNative(bytes32 referenceId, address[] recipients, uint16[] shares) payable',
  'function splitToken(bytes32 referenceId, address token, uint256 amount, address[] recipients, uint16[] shares)',
  'function withdraw(address token)',
  'function credits(address token, address recipient) view returns (uint256)',
  'function processed(bytes32 referenceId) view returns (bool)',
] as const;

export const REFUND_MANAGER_ABI = [
  'function requestRefund(bytes32 originalReference, uint256 amount) returns (uint256)',
  'function authorizeRefund(uint256 id)',
  'function rejectRefund(uint256 id)',
  'function cancelRefund(uint256 id)',
  'function executeRefund(uint256 id) payable',
  'function refunds(uint256 id) view returns (bytes32 originalReference, address buyer, address merchant, address token, uint256 amount, uint8 state)',
  'function reservedAmount(bytes32 originalReference) view returns (uint256)',
] as const;

export const MERCHANT_REGISTRY_ABI = [
  'function register(bytes32 businessReference)',
  'function updateReference(bytes32 businessReference)',
  'function merchants(address merchant) view returns (bytes32 businessReference, uint8 status, uint64 updatedAt)',
] as const;

export const ERC20_ABI = [
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 value) returns (bool)',
] as const;

export type Eip1193Provider = {
  isMetaMask?: boolean;
  providers?: Eip1193Provider[];
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
};

export function getInjectedEthereum(): Eip1193Provider | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as unknown as { ethereum?: Eip1193Provider }).ethereum;
  if (!candidate) return null;
  if (Array.isArray(candidate.providers) && candidate.providers.length > 0) {
    const metamask = candidate.providers.find((p) => p?.isMetaMask && typeof p.request === 'function');
    if (metamask) return metamask;
  }
  return typeof candidate.request === 'function' ? candidate : null;
}

export async function getSilentAuthorizedMetaMaskAddress(): Promise<string | null> {
  const ethereum = getInjectedEthereum();
  if (!ethereum) return null;
  try {
    const accounts = await ethereum.request({ method: 'eth_accounts' });
    if (Array.isArray(accounts) && typeof accounts[0] === 'string' && /^0x[0-9a-fA-F]{40}$/.test(accounts[0])) {
      return accounts[0];
    }
  } catch { /* ignore extension errors */ }
  return null;
}

export async function ensureSepoliaBrowserNetwork(ethereum: Eip1193Provider, localTestnet = false): Promise<void> {
  const sepoliaHex = `0x${SEPOLIA_CHAIN_ID.toString(16)}`;
  const currentChain = await ethereum.request({ method: 'eth_chainId' });
  if (typeof currentChain === 'string' && currentChain.toLowerCase() === sepoliaHex) return;
  try {
    await ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: sepoliaHex }] });
  } catch (err) {
    const code = typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: number }).code : undefined;
    if (code === 4902) {
      await ethereum.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId: sepoliaHex,
          chainName: localTestnet ? 'Ethereum Sepolia (Local Hardhat)' : 'Ethereum Sepolia',
          nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
          rpcUrls: [localTestnet ? 'http://127.0.0.1:8545' : 'https://ethereum-sepolia-rpc.publicnode.com'],
          blockExplorerUrls: ['https://sepolia.etherscan.io'],
        }],
      });
      return;
    }
    throw err;
  }
}

export async function getBrowserEthersSigner(localTestnet = false, selectAccount = false): Promise<Signer> {
  const ethereum = getInjectedEthereum();
  if (!ethereum) throw new Error('No browser wallet extension (MetaMask) detected.');
  if (selectAccount) {
    try {
      await ethereum.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
    } catch (err) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: number }).code : undefined;
      if (code === 4001) throw err;
    }
  }
  await ethereum.request({ method: 'eth_requestAccounts' });
  await ensureSepoliaBrowserNetwork(ethereum, localTestnet);
  const provider = new BrowserProvider(ethereum);
  return provider.getSigner();
}

export function getThirdwebEthersSigner(client: ThirdwebClient, account: Account, localTestnet = false): Signer {
  return ethers6Adapter.signer.toEthers({ client, chain: getSepoliaChain(localTestnet), account });
}

const AUTO_WALLET_PREFIX = 'easystart-auto-wallet-';

export function getStoredAutoWalletAddress(uid: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = localStorage.getItem(`${AUTO_WALLET_PREFIX}${uid}`);
    if (stored && /^0x[0-9a-fA-F]{64}$/.test(stored)) {
      return new Wallet(stored).address;
    }
  } catch { /* ignore storage errors */ }
  return null;
}

export function hasAutoWalletKey(uid: string, address?: string | null): boolean {
  const storedAddr = getStoredAutoWalletAddress(uid);
  if (!storedAddr) return false;
  return !address || storedAddr.toLowerCase() === address.toLowerCase();
}

export function clearAutoWallet(uid: string): void {
  if (typeof window === 'undefined') return;
  try { localStorage.removeItem(`${AUTO_WALLET_PREFIX}${uid}`); } catch { /* ignore storage errors */ }
}

export function getOrCreateAutoWallet(uid: string): Wallet {
  if (typeof window === 'undefined') throw new Error('Browser environment required.');
  const key = `${AUTO_WALLET_PREFIX}${uid}`;
  const stored = localStorage.getItem(key);
  if (stored && /^0x[0-9a-fA-F]{64}$/.test(stored)) {
    return new Wallet(stored);
  }
  const created = Wallet.createRandom();
  localStorage.setItem(key, created.privateKey);
  return new Wallet(created.privateKey);
}

export function getAutoWalletEthersSigner(uid: string): Signer {
  const wallet = getOrCreateAutoWallet(uid);
  const rpc = typeof window !== 'undefined' ? `${window.location.origin}/rpc` : 'http://127.0.0.1:8545';
  const provider = new JsonRpcProvider(rpc, SEPOLIA_CHAIN_ID, { staticNetwork: true });
  return wallet.connect(provider);
}

export function getSepoliaReadProvider(client: ThirdwebClient | null, localTestnet = false): JsonRpcProvider | BrowserProvider | null {
  if (client) return ethers6Adapter.provider.toEthers({ client, chain: getSepoliaChain(localTestnet) });
  const ethereum = getInjectedEthereum();
  return ethereum ? new BrowserProvider(ethereum) : null;
}

export function getPaymentProcessorContract(address: string, runner: ContractRunner): Contract {
  return new Contract(address, PAYMENT_PROCESSOR_ABI, runner);
}
