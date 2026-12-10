import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { createThirdwebClient } from 'thirdweb';
import { AutoConnect, useActiveAccount, useActiveWallet, useConnect, useConnectModal, useDisconnect } from 'thirdweb/react';
import { createWallet, inAppWallet } from 'thirdweb/wallets';
import { SEPOLIA_CHAIN_ID, type WalletRecord } from '@easystart/shared';
import { useAuth } from './AuthContext';
import { api, ApiError, getStoredNetworkMode, setActiveApiWallet, setStoredNetworkMode } from '../lib/api';
import { getBrowserEthersSigner, getInjectedEthereum, getOrCreateAutoWallet, getSepoliaChain, getSilentAuthorizedMetaMaskAddress, getStoredAutoWalletAddress, hasAutoWalletKey } from '../lib/contracts';
import { useConfig, useWallets } from '../lib/data';

const clientId = import.meta.env.VITE_THIRDWEB_CLIENT_ID?.trim();
const customJwtEnabled = import.meta.env.VITE_THIRDWEB_CUSTOM_JWT === 'true';
export const thirdwebClient = clientId && clientId !== 'true' && clientId !== 'false'
  ? createThirdwebClient({ clientId })
  : null;
const embeddedWallets = [inAppWallet()];
const modalWallets = [inAppWallet(), createWallet('io.metamask'), createWallet('com.coinbase.wallet')];

export type NetworkMode = 'ethereum' | 'sepolia';
export type WalletMode = 'auto' | 'thirdweb' | 'browser' | null;

type WalletContextValue = {
  networkMode: NetworkMode;
  setNetworkMode: (mode: NetworkMode) => void;
  toggleNetworkMode: () => void;
  connectWallet: () => Promise<void>;
  connectBrowserWallet: (selectAccount?: boolean) => Promise<void>;
  disconnectWallet: () => void;
  connecting: boolean;
  autoConnecting: boolean;
  walletError: string | null;
  connectedAddress: string | null;
  localAddress: string | null;
  sepoliaAddress: string | null;
  walletMode: WalletMode;
  verified: boolean;
  canSignLocal: boolean;
  configured: boolean;
  browserWalletAvailable: boolean;
};

const Context = createContext<WalletContextValue | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const { user, loading, justRegisteredUid, clearJustRegistered } = useAuth();
  const queryClient = useQueryClient();
  const { data: config, isLoading: configLoading } = useConfig();
  const { data: wallets, isLoading: walletsLoading } = useWallets();
  const account = useActiveAccount();
  const activeWallet = useActiveWallet();
  const { connect, isConnecting } = useConnect();
  const { connect: openConnectModal, isConnecting: isModalConnecting } = useConnectModal();
  const { disconnect } = useDisconnect();

  const [networkMode, setNetworkModeState] = useState<NetworkMode>(getStoredNetworkMode);
  const [autoAddress, setAutoAddress] = useState<string | null>(null);
  const [browserAddress, setBrowserAddress] = useState<string | null>(null);
  const [browserConnecting, setBrowserConnecting] = useState(false);
  const [autoConnecting, setAutoConnecting] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  const networkModeRef = useRef<NetworkMode>(networkMode);
  networkModeRef.current = networkMode;
  const walletsRef = useRef(wallets);
  walletsRef.current = wallets;

  const autoAttemptedKeyRef = useRef<string | null>(null);
  const localProvisionedUidRef = useRef<string | null>(null);
  const localProvisionBusyRef = useRef<boolean>(false);
  const signupMetaMaskUidRef = useRef<string | null>(null);
  const disconnectedModesRef = useRef<Set<NetworkMode>>(new Set());
  const verifyingAddressRef = useRef<string | null>(null);
  const autoFaucetClaimedRef = useRef<string | null>(null);

  const invalidateModeData = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['config'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      queryClient.invalidateQueries({ queryKey: ['wallets'] }),
      queryClient.invalidateQueries({ queryKey: ['transactions'] }),
      queryClient.invalidateQueries({ queryKey: ['activity'] }),
      queryClient.invalidateQueries({ queryKey: ['payment-links'] }),
      queryClient.invalidateQueries({ queryKey: ['invoices'] }),
    ]);
  }, [queryClient]);

  const setNetworkMode = useCallback((mode: NetworkMode) => {
    setStoredNetworkMode(mode);
    setNetworkModeState(mode);
    setWalletError(null);
    autoAttemptedKeyRef.current = null;
    disconnectedModesRef.current.delete(mode);
    void invalidateModeData();
  }, [invalidateModeData]);

  const toggleNetworkMode = useCallback(() => {
    setNetworkMode(networkMode === 'ethereum' ? 'sepolia' : 'ethereum');
  }, [networkMode, setNetworkMode]);

  const lastUidRef = useRef<string | null>(null);
  useEffect(() => {
    const currentUid = user?.uid ?? null;
    if (lastUidRef.current !== currentUid) {
      lastUidRef.current = currentUid;
      setAutoAddress(null);
      setBrowserAddress(null);
      setWalletError(null);
      setActiveApiWallet(null);
      autoAttemptedKeyRef.current = null;
      localProvisionedUidRef.current = null;
      localProvisionBusyRef.current = false;
      signupMetaMaskUidRef.current = null;
      disconnectedModesRef.current.clear();
      verifyingAddressRef.current = null;
      autoFaucetClaimedRef.current = null;
    }
    if (!loading && !user && activeWallet) {
      disconnect(activeWallet);
    }
  }, [user, loading, activeWallet, disconnect]);

  const localWalletRecord = wallets?.find((w) => (w.mode ?? 'local') === 'local' && w.isPrimary)
    ?? wallets?.find((w) => (w.mode ?? 'local') === 'local')
    ?? null;
  const sepoliaWalletRecord = wallets?.find((w) => w.mode === 'sepolia' && w.isPrimary)
    ?? wallets?.find((w) => w.mode === 'sepolia')
    ?? null;

  const localAddress = autoAddress ?? localWalletRecord?.address ?? null;
  const sepoliaAddress = account?.address ?? browserAddress ?? sepoliaWalletRecord?.address ?? null;

  const connectedAddress = networkMode === 'ethereum'
    ? (autoAddress ?? (disconnectedModesRef.current.has('ethereum') ? null : localWalletRecord?.address ?? null))
    : (account?.address ?? browserAddress);

  const walletMode: WalletMode = networkMode === 'ethereum'
    ? (connectedAddress ? 'auto' : null)
    : (account ? 'thirdweb' : browserAddress ? 'browser' : null);

  useEffect(() => {
    setActiveApiWallet(connectedAddress ?? null);
  }, [connectedAddress]);

  const targetServerMode = networkMode === 'sepolia' ? 'sepolia' : 'local';
  const verified = !!connectedAddress && !!wallets?.some((w) =>
    w.address.toLowerCase() === connectedAddress.toLowerCase()
    && w.chainId === SEPOLIA_CHAIN_ID
    && (w.mode ?? 'local') === targetServerMode,
  );

  const verifyWithServer = useCallback(async (address: string, signMessage: (message: string) => Promise<string>, targetMode: NetworkMode, makePrimaryIfNeeded = false) => {
    const modeHeader = targetMode === 'sepolia' ? 'sepolia' : 'local';
    const currentWallets = walletsRef.current;
    const conflict = currentWallets?.find((w) => w.address.toLowerCase() === address.toLowerCase() && w.chainId === SEPOLIA_CHAIN_ID && (w.mode ?? 'local') !== modeHeader);
    if (conflict) {
      throw new ApiError('Local Ethereum and Sepolia modes require separate wallet addresses. Choose a different account in MetaMask.', 'WALLET_MODE_CONFLICT', 409);
    }
    const existing = currentWallets?.find((w) => w.address.toLowerCase() === address.toLowerCase() && w.chainId === SEPOLIA_CHAIN_ID && (w.mode ?? 'local') === modeHeader);
    if (existing) {
      if (makePrimaryIfNeeded && !existing.isPrimary) {
        await api(`/wallets/${encodeURIComponent(existing.id)}/primary`, { method: 'POST', headers: { 'X-Network-Mode': modeHeader } });
        await invalidateModeData();
      }
      return existing;
    }
    const lockKey = `${modeHeader}:${address.toLowerCase()}`;
    if (verifyingAddressRef.current === lockKey) return undefined;
    verifyingAddressRef.current = lockKey;
    try {
      const challenge = await api<{ challengeId: string; message: string }>('/wallets/challenge', {
        method: 'POST',
        headers: { 'X-Network-Mode': modeHeader },
        body: JSON.stringify({ address, chainId: SEPOLIA_CHAIN_ID }),
      });
      const signature = await signMessage(challenge.message);
      const verifiedWallet = await api<WalletRecord & { faucet?: { funded?: boolean } }>('/wallets/verify', {
        method: 'POST',
        headers: { 'X-Network-Mode': modeHeader },
        body: JSON.stringify({ challengeId: challenge.challengeId, signature }),
      });
      if (makePrimaryIfNeeded && !verifiedWallet.isPrimary) {
        await api(`/wallets/${encodeURIComponent(verifiedWallet.id)}/primary`, { method: 'POST', headers: { 'X-Network-Mode': modeHeader } });
      }
      await invalidateModeData();
      return verifiedWallet;
    } finally {
      verifyingAddressRef.current = null;
    }
  }, [invalidateModeData]);

  const connectAutoEthereum = useCallback(async (activateHeader = true) => {
    if (!user) throw new ApiError('Sign in before connecting a wallet.', 'AUTH_REQUIRED', 401);
    if (!config?.services.firebaseAdmin) throw new ApiError('The server needs Firebase Admin credentials before it can verify your wallet.', 'FIREBASE_NOT_CONFIGURED', 503);
    if (activateHeader) setWalletError(null);
    disconnectedModesRef.current.delete('ethereum');

    const existingLocal = walletsRef.current?.find((w) => (w.mode ?? 'local') === 'local' && w.isPrimary)
      ?? walletsRef.current?.find((w) => (w.mode ?? 'local') === 'local');
    const storedAddr = getStoredAutoWalletAddress(user.uid);

    // Preserve the account's existing verified local wallet across browsers/sessions instead of
    // silently creating a second 20 ETH wallet and masking incoming payments.
    if (existingLocal && (!storedAddr || storedAddr.toLowerCase() !== existingLocal.address.toLowerCase())) {
      if (networkModeRef.current === 'ethereum' || activateHeader) {
        setActiveApiWallet(existingLocal.address);
      }
      setAutoAddress(existingLocal.address);
      if (autoFaucetClaimedRef.current !== user.uid) {
        const faucetRes = await api<{ funded: boolean }>(`/wallets/${encodeURIComponent(existingLocal.id)}/faucet`, { method: 'POST', body: '{}', headers: { 'X-Network-Mode': 'local' } }).catch(() => null);
        if (faucetRes?.funded) autoFaucetClaimedRef.current = user.uid;
      }
      await invalidateModeData();
      return;
    }

    const localWallet = getOrCreateAutoWallet(user.uid);
    if (networkModeRef.current === 'ethereum' || activateHeader) {
      setActiveApiWallet(localWallet.address);
    }
    setAutoAddress(localWallet.address);
    const verifiedWallet = await verifyWithServer(localWallet.address, (message) => localWallet.signMessage(message), 'ethereum', true) as (WalletRecord & { faucet?: { funded?: boolean } }) | undefined;
    if (verifiedWallet) {
      if (!verifiedWallet.faucet?.funded && autoFaucetClaimedRef.current !== user.uid) {
        const faucetRes = await api<{ funded: boolean }>(`/wallets/${encodeURIComponent(verifiedWallet.id)}/faucet`, { method: 'POST', body: '{}', headers: { 'X-Network-Mode': 'local' } }).catch(() => null);
        if (faucetRes?.funded) autoFaucetClaimedRef.current = user.uid;
      } else if (verifiedWallet.faucet?.funded) {
        autoFaucetClaimedRef.current = user.uid;
      }
      await invalidateModeData();
    }
  }, [user, config?.services.firebaseAdmin, verifyWithServer, invalidateModeData]);

  const connectBrowserWalletInternal = useCallback(async (selectAccount = false, targetMode: NetworkMode = networkMode) => {
    if (!user) throw new ApiError('Sign in before connecting a wallet.', 'AUTH_REQUIRED', 401);
    if (!config?.services.firebaseAdmin) throw new ApiError('The server needs Firebase Admin credentials before it can verify your wallet.', 'FIREBASE_NOT_CONFIGURED', 503);
    setWalletError(null);
    setBrowserConnecting(true);
    try {
      const signer = await getBrowserEthersSigner(targetMode === 'ethereum', selectAccount);
      const address = await signer.getAddress();
      const knownLocal = autoAddress ?? walletsRef.current?.find((w) => (w.mode ?? 'local') === 'local')?.address;
      if (targetMode === 'sepolia' && knownLocal && address.toLowerCase() === knownLocal.toLowerCase()) {
        throw new ApiError('Select or add a different MetaMask account for Sepolia Wallet. Your local Ethereum wallet already uses this address.', 'WALLET_MODE_CONFLICT', 409);
      }
      if (activeWallet && targetMode === 'sepolia') disconnect(activeWallet);
      disconnectedModesRef.current.delete(targetMode);
      if (targetMode === 'sepolia') {
        setBrowserAddress(address);
        if (networkModeRef.current === 'sepolia') setActiveApiWallet(address);
      }
      await verifyWithServer(address, (message) => signer.signMessage(message), targetMode, true);
    } finally {
      setBrowserConnecting(false);
    }
  }, [user, config?.services.firebaseAdmin, networkMode, autoAddress, activeWallet, disconnect, verifyWithServer]);

  const connectSepoliaWallet = useCallback(async (allowModal = true) => {
    if (!user) throw new ApiError('Sign in before connecting a wallet.', 'AUTH_REQUIRED', 401);
    if (!config?.services.firebaseAdmin) throw new ApiError('The server needs Firebase Admin credentials before it can verify your wallet.', 'FIREBASE_NOT_CONFIGURED', 503);
    if (!thirdwebClient) {
      if (getInjectedEthereum()) {
        await connectBrowserWalletInternal(true, 'sepolia');
        return;
      }
      throw new ApiError('A thirdweb client ID or MetaMask must be available before connecting a Sepolia wallet.', 'THIRDWEB_NOT_CONFIGURED', 503);
    }
    setWalletError(null);
    disconnectedModesRef.current.delete('sepolia');
    setBrowserAddress(null);
    const chain = getSepoliaChain(false);

    // Try seamless Firebase JWT OIDC embedded wallet creation only when custom JWT auth is enabled on thirdweb.
    if (customJwtEnabled) {
      try {
        const wallet = inAppWallet();
        const connected = await connect(async () => {
          await wallet.connect({ client: thirdwebClient!, chain, strategy: 'jwt', jwt: await user.getIdToken() });
          return wallet;
        });
        const connectedAccount = connected?.getAccount();
        if (connectedAccount) {
          if (networkModeRef.current === 'sepolia') setActiveApiWallet(connectedAccount.address);
          await verifyWithServer(connectedAccount.address, (message) => connectedAccount.signMessage({ message }), 'sepolia', true);
          return;
        }
      } catch (jwtError) {
        if (!allowModal) throw jwtError;
      }
    } else if (!allowModal) {
      if (getInjectedEthereum()) {
        await connectBrowserWalletInternal(false, 'sepolia').catch(() => {});
      }
      return;
    }

    // Fall back to thirdweb's interactive embedded/external Connect Modal (Email OTP, Google, MetaMask).
    const modalWallet = await openConnectModal({
      client: thirdwebClient,
      chain,
      wallets: modalWallets,
      title: 'Connect Sepolia Wallet',
      showThirdwebBranding: false,
    });
    const modalAccount = modalWallet.getAccount();
    if (!modalAccount) throw new ApiError('The Sepolia wallet could not be connected.', 'WALLET_CONNECTION_FAILED', 400);
    if (networkModeRef.current === 'sepolia') setActiveApiWallet(modalAccount.address);
    await verifyWithServer(modalAccount.address, (message) => modalAccount.signMessage({ message }), 'sepolia', true);
  }, [user, config?.services.firebaseAdmin, connect, openConnectModal, verifyWithServer, connectBrowserWalletInternal]);

  const connectWallet = useCallback(async () => {
    if (networkMode === 'ethereum') {
      await connectAutoEthereum(true);
      return;
    }
    await connectSepoliaWallet(true);
  }, [networkMode, connectAutoEthereum, connectSepoliaWallet]);

  // Always provision each account's local wallet + 20 ETH grant on account creation / sign-in.
  useEffect(() => {
    if (loading || configLoading || !user || !config?.services.firebaseAdmin || walletsLoading) return;
    if (disconnectedModesRef.current.has('ethereum')) return;
    if (localProvisionedUidRef.current === user.uid || localProvisionBusyRef.current) return;
    localProvisionBusyRef.current = true;
    let cancelled = false;
    if (networkModeRef.current === 'ethereum') setAutoConnecting(true);
    void connectAutoEthereum(networkModeRef.current === 'ethereum')
      .then(() => {
        localProvisionedUidRef.current = user.uid;
      })
      .catch((error) => {
        localProvisionedUidRef.current = null;
        if (!cancelled && networkModeRef.current === 'ethereum') {
          setWalletError(error instanceof Error ? error.message : 'Could not prepare wallet.');
        }
      })
      .finally(() => {
        localProvisionBusyRef.current = false;
        if (!cancelled) setAutoConnecting(false);
      });
    return () => { cancelled = true; };
  }, [loading, configLoading, user, config?.services.firebaseAdmin, walletsLoading, connectAutoEthereum]);

  // On brand-new account creation, prompt MetaMask to select/create a Sepolia account if installed.
  useEffect(() => {
    if (loading || configLoading || !user || justRegisteredUid !== user.uid || !config?.services.firebaseAdmin || walletsLoading) return;
    if (signupMetaMaskUidRef.current === user.uid) return;
    signupMetaMaskUidRef.current = user.uid;
    clearJustRegistered();
    if (getInjectedEthereum() && !sepoliaWalletRecord) {
      void connectBrowserWalletInternal(true, 'sepolia').catch(() => {
        // Do not block the user if they dismiss MetaMask during registration.
      });
    }
  }, [loading, configLoading, user, justRegisteredUid, clearJustRegistered, config?.services.firebaseAdmin, walletsLoading, sepoliaWalletRecord, connectBrowserWalletInternal]);

  // Silently restore already-authorized MetaMask Sepolia wallet (or background JWT wallet) in Sepolia mode.
  useEffect(() => {
    if (loading || configLoading || !user || !config?.services.firebaseAdmin || walletsLoading) return;
    if (networkMode !== 'sepolia' || disconnectedModesRef.current.has('sepolia')) return;
    if (account || browserAddress) return;
    let cancelled = false;

    void (async () => {
      const authorizedMetaMask = await getSilentAuthorizedMetaMaskAddress();
      if (cancelled) return;
      if (authorizedMetaMask && walletsRef.current?.some((w) => w.mode === 'sepolia' && w.address.toLowerCase() === authorizedMetaMask.toLowerCase())) {
        setBrowserAddress(authorizedMetaMask);
        setActiveApiWallet(authorizedMetaMask);
        return;
      }
      const attemptKey = `${user.uid}:${networkMode}`;
      if (autoAttemptedKeyRef.current === attemptKey || isConnecting || isModalConnecting || browserConnecting) return;
      if (customJwtEnabled && thirdwebClient && !sepoliaWalletRecord) {
        autoAttemptedKeyRef.current = attemptKey;
        setAutoConnecting(true);
        await connectSepoliaWallet(false).catch(() => {});
        if (!cancelled) setAutoConnecting(false);
      }
    })();

    return () => { cancelled = true; };
  }, [loading, configLoading, user, networkMode, config?.services.firebaseAdmin, walletsLoading, account, browserAddress, sepoliaWalletRecord, isConnecting, isModalConnecting, browserConnecting, connectSepoliaWallet]);

  // Verify restored Sepolia embedded wallet on page reload.
  useEffect(() => {
    if (loading || !user || networkMode !== 'sepolia' || !account || !config?.services.firebaseAdmin || walletsLoading || verified) return;
    void verifyWithServer(account.address, (message) => account.signMessage({ message }), 'sepolia', true).catch((error) => {
      setWalletError(error instanceof Error ? error.message : 'Could not verify restored wallet.');
    });
  }, [loading, user, networkMode, account, config?.services.firebaseAdmin, walletsLoading, verified, verifyWithServer]);

  const disconnectWallet = useCallback(() => {
    const mode = networkModeRef.current;
    disconnectedModesRef.current.add(mode);
    if (mode === 'sepolia') {
      if (activeWallet) disconnect(activeWallet);
      setBrowserAddress(null);
    } else {
      setAutoAddress(null);
    }
    setActiveApiWallet(null);
  }, [activeWallet, disconnect]);

  return (
    <Context.Provider
      value={{
        networkMode,
        setNetworkMode,
        toggleNetworkMode,
        connectWallet,
        connectBrowserWallet: (selectAccount = true) => connectBrowserWalletInternal(selectAccount, 'sepolia'),
        disconnectWallet,
        connecting: isConnecting || isModalConnecting || browserConnecting,
        autoConnecting,
        walletError,
        connectedAddress,
        localAddress,
        sepoliaAddress,
        walletMode,
        verified,
        canSignLocal: !!user && !!connectedAddress && (networkMode !== 'ethereum' || hasAutoWalletKey(user.uid, connectedAddress)),
        configured: networkMode === 'ethereum' ? true : !!thirdwebClient,
        browserWalletAvailable: !!getInjectedEthereum(),
      }}
    >
      {user && networkMode === 'sepolia' && thirdwebClient && <AutoConnect client={thirdwebClient} wallets={embeddedWallets} />}
      {children}
    </Context.Provider>
  );
}

export function useWallet() {
  const context = useContext(Context);
  if (!context) throw new Error('WalletProvider missing');
  return context;
}
