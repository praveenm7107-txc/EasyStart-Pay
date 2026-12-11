import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, Copy, ExternalLink, QrCode, ShieldCheck, Wallet as WalletIcon } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { toast } from 'sonner';
import { useAuth } from '../contexts/AuthContext';
import { useWallet } from '../contexts/WalletContext';
import { api } from '../lib/api';
import { formatToken, shortAddress, useConfig, useDashboard, useWallets } from '../lib/data';
import { AccountLoading, EmptyState, PageHeading, SignInPrompt } from '../components/Primitives';
import { Modal } from '../components/Modal';

export function WalletPage() {
  const { user, loading: authLoading } = useAuth(); const wallet = useWallet(); const queryClient = useQueryClient();
  const { data: wallets, error, isLoading } = useWallets(); const { data: dashboard } = useDashboard(); const { data: config } = useConfig();
  const [qrAddress, setQrAddress] = useState<string | null>(null); const [updating, setUpdating] = useState(false); const [claiming, setClaiming] = useState(false);
  const sepoliaMode = wallet.networkMode === 'sepolia';
  const activeModeKey = sepoliaMode ? 'sepolia' : 'local';
  const modeWallets = wallets?.filter((item) => (item.mode ?? 'local') === activeModeKey) ?? [];
  const connect = async () => { try { await wallet.connectWallet(); toast.success('Wallet connected and verified.'); } catch (error) { toast.error(error instanceof Error ? error.message : 'Unable to connect wallet.'); } };
  const connectBrowser = async () => { try { await wallet.connectBrowserWallet(true); toast.success('MetaMask Sepolia wallet connected and verified.'); } catch (error) { toast.error(error instanceof Error ? error.message : 'Unable to connect MetaMask.'); } };
  const claimTestEth = async () => {
    const target = dashboard?.wallet;
    if (!target) return;
    setClaiming(true);
    try {
      await api(`/wallets/${encodeURIComponent(target.id)}/faucet`, { method: 'POST', body: '{}' });
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['dashboard'] }), queryClient.invalidateQueries({ queryKey: ['wallets'] })]);
      toast.success('20 ETH added to your wallet.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not fund wallet.');
    } finally {
      setClaiming(false);
    }
  };
  const copy = (address: string) => { void navigator.clipboard.writeText(address).then(() => toast.success('Wallet address copied.')).catch(() => toast.error('Could not copy address.')); };
  const makePrimary = async (id: string) => { setUpdating(true); try { await api(`/wallets/${encodeURIComponent(id)}/primary`, { method: 'POST' }); await Promise.all([queryClient.invalidateQueries({ queryKey: ['wallets'] }), queryClient.invalidateQueries({ queryKey: ['dashboard'] })]); toast.success('Primary wallet updated.'); } catch (err) { toast.error(err instanceof Error ? err.message : 'Could not update wallet.'); } finally { setUpdating(false); } };
  if (authLoading) return <><PageHeading title="My wallet" description="A simpler way to manage your digital assets."/><AccountLoading/></>;
  if (!user) return <><PageHeading eyebrow="YOUR DIGITAL ASSETS" title="My wallet" description="A simpler way to manage your digital assets."/><SignInPrompt title="Your wallet starts here" text="Sign in to securely connect and manage your Ethereum wallet."/></>;
  return <><PageHeading eyebrow="YOUR DIGITAL ASSETS" title="My wallet" description="Manage your separate Ethereum and Sepolia wallets." action={sepoliaMode ? <>{wallet.configured && <button className="button button-primary" onClick={connect} disabled={wallet.connecting || wallet.autoConnecting}>{wallet.connecting || wallet.autoConnecting ? 'Connecting…' : 'Connect Sepolia wallet'} <ArrowRight size={16}/></button>}{wallet.browserWalletAvailable && <button className={wallet.configured ? 'button button-outline' : 'button button-primary'} onClick={connectBrowser} disabled={wallet.connecting || wallet.autoConnecting}>Connect MetaMask</button>}</> : undefined}/>
    {error && <div className="inline-alert" role="alert"><ShieldCheck size={17}/>{error instanceof Error ? error.message : 'Wallets are unavailable.'}</div>}
    {wallet.walletError && <div className="inline-alert" role="status"><ShieldCheck size={17}/>{wallet.walletError}</div>}
    {sepoliaMode && !wallet.configured && <div className="inline-alert"><ShieldCheck size={17}/> A thirdweb client ID and Firebase Admin configuration are required for embedded wallets{wallet.browserWalletAvailable ? ' — or connect a MetaMask account.' : '.'}</div>}
    <div className="content-grid"><section className="panel section-card"><div className="panel-head"><div><h2>{sepoliaMode ? 'Sepolia wallets' : 'Ethereum local wallets'}</h2><p>Each account maintains separate local Ethereum and Sepolia addresses.</p></div><span className="badge">{modeWallets.length} active</span></div>
      {isLoading || wallet.autoConnecting ? <div className="skeleton-block" aria-label="Loading wallets"/> : !modeWallets.length ? <EmptyState icon={WalletIcon} title={sepoliaMode ? 'No Sepolia wallet yet' : 'No Ethereum wallet yet'} text={sepoliaMode ? 'Use Connect MetaMask / Sepolia wallet above to link your Sepolia address.' : 'Preparing your local Ethereum wallet with 20 ETH…'}/> : <div className="wallet-list">{modeWallets.map((item) => <div className="wallet-list-item" key={item.id}><div className="wallet-list-icon"><WalletIcon size={20}/></div><div className="wallet-list-details"><div><strong>{item.isPrimary ? 'Primary wallet' : 'Wallet'}</strong> <span className="verified-label"><CheckCircle2 size={12}/> Verified</span></div><span>{shortAddress(item.address)} · {item.mode === 'sepolia' ? 'Sepolia Wallet' : 'Ethereum'}</span></div><div className="wallet-list-actions"><button className="icon-button" onClick={() => copy(item.address)} aria-label="Copy wallet address"><Copy size={16}/></button><button className="icon-button" onClick={() => setQrAddress(item.address)} aria-label="Show wallet QR code"><QrCode size={16}/></button>{!item.isPrimary && <button className="copy-button" disabled={updating} onClick={() => makePrimary(item.id)}>Make primary</button>}</div></div>)}</div>}
      {wallet.connectedAddress && <div className="connected-session"><span><span className="online-dot"/> Current session: {shortAddress(wallet.connectedAddress)} {wallet.verified ? (wallet.walletMode === 'auto' && !wallet.canSignLocal ? '· read-only in this browser' : '· verified') : '· not verified'}</span><button className="copy-button" onClick={() => { wallet.disconnectWallet(); toast('Wallet disconnected from this session.'); }}>Disconnect</button></div>}
    </section><div className="side-stack"><section className="panel section-card"><h2>Asset overview</h2><p>{sepoliaMode ? 'Your primary Sepolia wallet balance.' : 'Your primary Ethereum balance.'}</p><div className="asset-line"><span className="asset-coin">Ξ</span><span className="asset-name"><strong>Ethereum</strong><small>ETH · {sepoliaMode ? 'Sepolia Wallet' : 'Ethereum'}</small></span><strong>{formatToken(dashboard?.balanceBaseUnits)} <small>ETH</small></strong></div><p className="asset-foot">{dashboard?.balanceError || (sepoliaMode ? 'Sepolia wallet assets are for testing.' : 'Ready for sending and receiving payments.')}</p>{config?.services.localFaucetEnabled && dashboard?.wallet && dashboard.balanceBaseUnits === '0' && <button className="button button-outline button-full spacer-top" disabled={claiming} onClick={() => void claimTestEth()}>{claiming ? 'Funding 20 ETH…' : 'Claim 20 ETH'}</button>}</section><section className="panel section-card"><h2>Account wallet addresses</h2><div className="detail-list"><div className="detail-row"><span>Ethereum (Local)</span><strong>{wallet.localAddress ? shortAddress(wallet.localAddress) : 'Pending'}</strong></div><div className="detail-row"><span>Sepolia (MetaMask / Embedded)</span><strong>{wallet.sepoliaAddress ? shortAddress(wallet.sepoliaAddress) : 'Not linked'}</strong></div><div className="detail-row"><span>Active mode</span><strong>{sepoliaMode ? 'Sepolia Wallet' : 'Ethereum'}</strong></div><div className="detail-row"><span>Chain ID</span><strong>11155111</strong></div>{sepoliaMode && <div className="detail-row"><span>Sepolia RPC</span><strong>{config?.services.rpcConfigured ? 'Configured' : 'Not configured'}</strong></div>}</div>{sepoliaMode && dashboard?.wallet && <a className="text-link spacer-top" href={`${config?.chain.explorer ?? 'https://sepolia.etherscan.io'}/address/${dashboard.wallet.address}`} target="_blank" rel="noreferrer">View on explorer <ExternalLink size={14}/></a>}</section></div></div>
    <Modal open={!!qrAddress} onClose={() => setQrAddress(null)} title="Your wallet address" description="Share this address to receive ETH payments."><div className="qr-modal-body">{qrAddress && <div className="qr-frame"><QRCodeSVG value={qrAddress} size={176} level="M"/></div>}<p className="address-code">{qrAddress}</p><p className="muted small">Verify the address and amount before sending any payment.</p>{qrAddress && <button className="button button-outline button-full" onClick={() => copy(qrAddress)}> <Copy size={15}/> Copy address</button>}</div></Modal>
  </>;
}
