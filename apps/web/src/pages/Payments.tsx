import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Camera, CheckCircle2, Copy, ExternalLink, Link2, LockKeyhole, QrCode, ShieldAlert, ShieldCheck, Wallet as WalletIcon } from 'lucide-react';
import { parseUnits } from 'ethers';
import { useActiveAccount } from 'thirdweb/react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { SEPOLIA_CHAIN_ID, type PaymentIntent, type PaymentQuote } from '@easystart/shared';
import { useAuth } from '../contexts/AuthContext';
import { thirdwebClient, useWallet } from '../contexts/WalletContext';
import { api } from '../lib/api';
import { getAutoWalletEthersSigner, getBrowserEthersSigner, getOrCreateAutoWallet, getPaymentProcessorContract, getThirdwebEthersSigner } from '../lib/contracts';
import { formatToken, shortAddress, useConfig, useWallets } from '../lib/data';
import { Modal } from '../components/Modal';
import { EASE_EDITORIAL, SlidingTabPill } from '../components/Motion';
import { AccountLoading, PageHeading, SignInPrompt } from '../components/Primitives';

type ValidatedRequest = { id: string; walletAddress: string; amountBaseUnits: string | null; description: string; expiresAt: string; chainId: number; status: string };
const sendSchema = z.object({ recipient: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Enter a valid EVM wallet address'), amount: z.string().trim().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/, 'Enter an ETH amount with up to 18 decimals'), description: z.string().trim().max(140) });
type SendValues = z.infer<typeof sendSchema>;

export function PaymentsPage() {
  const [params, setParams] = useSearchParams();
  const tab = ['send', 'request', 'scan'].includes(params.get('tab') ?? '') ? params.get('tab')! : 'send';
  const setTab = (value: string) => setParams({ tab: value });
  return <><PageHeading eyebrow="PAYMENTS, SIMPLIFIED" title="Send & request" description="Make and receive payments with confidence."/><div className="payments-tabs"><button className={tab === 'send' ? 'active' : ''} onClick={() => setTab('send')}>{tab === 'send' && <SlidingTabPill layoutId="payments-tab-pill" className="segment-active-pill"/>}<ArrowUpRight size={16}/> Send</button><button className={tab === 'request' ? 'active' : ''} onClick={() => setTab('request')}>{tab === 'request' && <SlidingTabPill layoutId="payments-tab-pill" className="segment-active-pill"/>}<ArrowDownLeft size={16}/> Request</button><button className={tab === 'scan' ? 'active' : ''} onClick={() => setTab('scan')}>{tab === 'scan' && <SlidingTabPill layoutId="payments-tab-pill" className="segment-active-pill"/>}<QrCode size={16}/> Scan QR</button></div><motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.24, ease: EASE_EDITORIAL }}>{tab === 'send' ? <SendPanel requestId={params.get('request')} resumeId={params.get('resume')}/> : tab === 'request' ? <RequestPanel/> : <ScanPanel/>}</motion.div></>;
}
function SendPanel({ requestId, resumeId }: { requestId: string | null; resumeId: string | null }) {
  const { user, loading: authLoading, openAuth } = useAuth(); const wallet = useWallet(); const account = useActiveAccount(); const { data: wallets } = useWallets(); const { data: config } = useConfig(); const queryClient = useQueryClient();
  const [intent, setIntent] = useState<PaymentIntent | null>(null), [quote, setQuote] = useState<PaymentQuote | null>(null), [actualFeeBaseUnits, setActualFeeBaseUnits] = useState<string | null>(null), [quoteError, setQuoteError] = useState(''), [modalOpen, setModalOpen] = useState(false), [busy, setBusy] = useState(false), [broadcastHash, setBroadcastHash] = useState(''), [recoveryHash, setRecoveryHash] = useState('');
  const keyRef = useRef<{ body: string; key: string } | null>(null);
  const request = useQuery({ queryKey: ['qr-request', requestId], queryFn: () => api<ValidatedRequest>(`/qr/${encodeURIComponent(requestId!)}`), enabled: !!requestId, retry: false });
  const resume = useQuery({ queryKey: ['payment-intent', user?.uid, resumeId], queryFn: () => api<PaymentIntent>(`/payments/${encodeURIComponent(resumeId!)}`), enabled: !!user && !!resumeId, retry: false });
  const { register, handleSubmit, reset, formState: { errors } } = useForm<SendValues>({ resolver: zodResolver(sendSchema), defaultValues: { recipient: '', amount: '', description: '' } });
  useEffect(() => { if (request.data) reset({ recipient: request.data.walletAddress, amount: request.data.amountBaseUnits ? formatToken(request.data.amountBaseUnits, 18, 18).replaceAll(',', '') : '', description: request.data.description }); }, [request.data, reset]);
  useEffect(() => { if (resume.data) { setIntent(resume.data); setBroadcastHash(resume.data.transactionHash || ''); setActualFeeBaseUnits(null); setModalOpen(true); } }, [resume.data]);
  const selectedWallet = wallets?.find((item) => item.chainId === SEPOLIA_CHAIN_ID && item.address.toLowerCase() === wallet.connectedAddress?.toLowerCase());
  async function getQuote(id: string) { setQuoteError(''); try { setQuote(await api<PaymentQuote>(`/payments/${id}/quote`)); } catch (error) { setQuote(null); setQuoteError(error instanceof Error ? error.message : 'Could not estimate transaction charges.'); } }
  const prepare = handleSubmit(async (values) => {
    if (!user) { openAuth(); return; }
    if (requestId && !request.data) { toast.error('Validate the payment request before continuing.'); return; }
    if (!selectedWallet || !wallet.verified) { toast.error('Connect and verify the wallet you want to use first.'); return; }
    if (wallet.walletMode === 'auto' && !wallet.canSignLocal) { toast.error('This local wallet key was created in another browser session.'); return; }
    let amount: bigint; try { amount = parseUnits(values.amount, 18); if (amount <= 0n) throw new Error(); } catch { toast.error('Enter an amount greater than zero.'); return; }
    const body = JSON.stringify({ senderWalletId: selectedWallet.id, recipient: values.recipient, amountBaseUnits: amount.toString(), chainId: SEPOLIA_CHAIN_ID, tokenAddress: null, description: values.description, ...(requestId ? { paymentRequestId: requestId } : {}) });
    if (keyRef.current?.body !== body) keyRef.current = { body, key: crypto.randomUUID() };
    setBusy(true); try {
      const draft = await api<PaymentIntent>('/payments/drafts', { method: 'POST', headers: { 'Idempotency-Key': keyRef.current.key }, body });
      setIntent(draft); setBroadcastHash(draft.transactionHash ?? ''); setActualFeeBaseUnits(null); setModalOpen(true); setQuote(null);
      if (draft.status === 'awaiting_signature') await getQuote(draft.id);
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not create a payment.'); } finally { setBusy(false); }
  });
  async function connect() { if (!user) { openAuth(); return; } try { await wallet.connectWallet(); toast.success('Wallet connected and verified.'); } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not connect wallet.'); } }
  async function recordHash(hash: string) {
    if (!intent) return;
    let updated = await api<PaymentIntent>(`/payments/${intent.id}/submit`, { method: 'POST', body: JSON.stringify({ transactionHash: hash }) });
    if (config?.services.localTestnet) {
      try {
        const verified = await api<{ status: PaymentIntent['status']; confirmationCount: number; failureReason: string | null }>(`/payments/${intent.id}/verify`, { method: 'POST', body: '{}' });
        updated = { ...updated, status: verified.status, confirmationCount: verified.confirmationCount, failureReason: verified.failureReason };
      } catch { /* fall back to submitted status if immediate verify fails */ }
    }
    setIntent(updated); await Promise.all([queryClient.invalidateQueries({ queryKey: ['dashboard'] }), queryClient.invalidateQueries({ queryKey: ['activity'] })]);
    toast.success(updated.status === 'confirmed' ? 'Transaction completed.' : 'Transaction recorded. Confirmation is still pending.');
  }
  async function signAndSend() {
    const canSignWithAuto = wallet.walletMode === 'auto' && !!user;
    const canSignWithThirdweb = wallet.walletMode === 'thirdweb' && !!account && !!thirdwebClient;
    const canSignWithBrowser = wallet.walletMode === 'browser';
    if (!intent || (!canSignWithAuto && !canSignWithThirdweb && !canSignWithBrowser) || !quote || intent.status !== 'awaiting_signature') return;
    if (canSignWithAuto && !wallet.canSignLocal) { toast.error('The signing key for this local wallet belongs to another browser session.'); return; }
    if (!wallet.verified || !wallet.connectedAddress || wallet.connectedAddress.toLowerCase() !== intent.sender.toLowerCase()) { toast.error('Connect the verified wallet used for this payment.'); return; }
    setBusy(true);
    // Prepare locally first, then atomically claim the ONLY signing attempt on the server.
    // If the response is lost, do not invoke the wallet; the draft may now need reconciliation.
    let started: PaymentIntent;
    try {
      started = await api<PaymentIntent>(`/payments/${intent.id}/begin-signing`, { method: 'POST', body: '{}' });
      setIntent(started);
    } catch {
      toast.error('The signing attempt could not be started safely. Check payment activity before trying again.');
      try { setIntent(await api<PaymentIntent>(`/payments/${intent.id}`)); } catch { setModalOpen(false); }
      setBusy(false); return;
    }
    try {
      const localTestnet = Boolean(config?.services.localTestnet);
      if (canSignWithAuto && !localTestnet) {
        const autoWallet = getOrCreateAutoWallet(user!.uid);
        if (autoWallet.address.toLowerCase() !== started.sender.toLowerCase()) {
          throw new Error('Connected wallet address does not match the payment sender.');
        }
        const message = [
          'EasyStart Pay local transfer authorization',
          `Payment: ${started.id}`,
          `Reference: ${started.reference}`,
          `From: ${started.sender.toLowerCase()}`,
          `To: ${started.recipient.toLowerCase()}`,
          `Amount: ${started.amountBaseUnits}`,
          `Chain: ${started.chainId}`,
        ].join('\n');
        const signature = await autoWallet.signMessage(message);
        const executed = await api<PaymentIntent>(`/payments/${started.id}/execute-local`, {
          method: 'POST',
          body: JSON.stringify({ signature }),
        });
        if (quote?.estimatedFeeBaseUnits) setActualFeeBaseUnits(quote.estimatedFeeBaseUnits);
        setBroadcastHash(executed.transactionHash ?? '');
        setIntent(executed);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
          queryClient.invalidateQueries({ queryKey: ['activity'] }),
        ]);
        toast.success('Transaction completed.');
        return;
      }
      const signer = canSignWithAuto
        ? getAutoWalletEthersSigner(user!.uid)
        : canSignWithThirdweb
          ? getThirdwebEthersSigner(thirdwebClient!, account!, localTestnet)
          : await getBrowserEthersSigner(localTestnet);
      const signerAddress = await signer.getAddress();
      if (signerAddress.toLowerCase() !== started.sender.toLowerCase()) {
        throw new Error('Connected wallet address does not match the payment sender.');
      }
      const processor = getPaymentProcessorContract(started.processorAddress, signer);
      const tx = await processor.payNative(started.recipient, started.reference, started.deadline, { value: BigInt(started.amountBaseUnits) }) as { hash: string; wait?: (confirmations?: number) => Promise<{ gasUsed?: bigint; gasPrice?: bigint } | null> };
      const hash = tx.hash;
      setBroadcastHash(hash);
      // A public hash may be stored locally; never store signatures, keys or credentials.
      try { localStorage.setItem(`easystart-pending-${started.id}`, hash); } catch { toast.warning('Local recovery storage is unavailable. Copy the transaction hash.'); }
      if (localTestnet && typeof tx.wait === 'function') {
        try {
          const receipt = await tx.wait(1);
          if (receipt?.gasUsed != null && receipt?.gasPrice != null) {
            setActualFeeBaseUnits((receipt.gasUsed * receipt.gasPrice).toString());
          }
        } catch { /* fallback to server submit/verify */ }
      }
      try { await recordHash(hash); try { localStorage.removeItem(`easystart-pending-${started.id}`); } catch { /* no stored hash */ } }
      catch (error) { toast.error(error instanceof Error ? error.message : 'Recording failed. Retry the same hash.'); }
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : 'The wallet submission outcome is unknown. Do not sign again; check your wallet for a transaction hash.');
    } finally { setBusy(false); }
  }
  async function retryRecord() { const hash = broadcastHash || recoveryHash.trim(); if (!intent || !/^0x[0-9a-fA-F]{64}$/.test(hash)) { toast.error('Enter a valid transaction hash.'); return; } setBusy(true); try { await recordHash(hash); setBroadcastHash(hash); try { localStorage.removeItem(`easystart-pending-${intent.id}`); } catch { /* no stored hash */ } } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not record the transaction yet.'); } finally { setBusy(false); } }
  async function cancelDraft() { if (!intent || broadcastHash || intent.status === 'signing') return; setBusy(true); try { await api(`/payments/${intent.id}/cancel`, { method: 'POST', body: '{}' }); setModalOpen(false); setIntent(null); setQuote(null); setActualFeeBaseUnits(null); keyRef.current = null; await Promise.all([queryClient.invalidateQueries({ queryKey: ['dashboard'] }), queryClient.invalidateQueries({ queryKey: ['activity'] })]); toast.success('Draft cancelled. Any linked request remains locked until reconciliation.'); } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not cancel draft.'); } finally { setBusy(false); } }
  async function checkStatus() { if (!intent) return; setBusy(true); try { const result = await api<{ status: PaymentIntent['status']; confirmationCount: number; failureReason: string | null }>(`/payments/${intent.id}/verify`, { method: 'POST', body: '{}' }); setIntent({ ...intent, status: result.status, confirmationCount: result.confirmationCount, failureReason: result.failureReason }); await queryClient.invalidateQueries({ queryKey: ['dashboard'] }); toast(result.status === 'confirmed' ? 'Transaction completed.' : `Current status: ${result.status.replaceAll('_', ' ')}.`); } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not verify the transaction.'); } finally { setBusy(false); } }
  useEffect(() => { if (intent && !intent.transactionHash && !broadcastHash) { try { const hash = localStorage.getItem(`easystart-pending-${intent.id}`); if (hash) setBroadcastHash(hash); } catch { /* browser storage is optional */ } } }, [intent, broadcastHash]);
  const sepoliaMode = wallet.networkMode === 'sepolia';
  const displayedFee = actualFeeBaseUnits ?? quote?.estimatedFeeBaseUnits ?? null;
  const totalWithCharges = intent && displayedFee ? (BigInt(intent.amountBaseUnits) + BigInt(displayedFee)).toString() : null;
  if (authLoading) return <AccountLoading/>;
  if (!user) return <SignInPrompt title="Ready to make a payment?" text="Sign in to send and receive ETH payments."/>;
  return <><div className="content-grid"><section className="panel section-card send-card"><div className="panel-head"><div><h2>Send a payment</h2><p>Enter the details below, then review before signing.</p></div><span className="badge">{sepoliaMode ? 'Sepolia Wallet · ETH' : 'Ethereum · ETH'}</span></div>
    {requestId && <div className={request.error ? 'inline-alert spacer-top' : 'verified-request spacer-top'}>{request.error ? <ShieldAlert size={17}/> : <ShieldCheck size={17}/>}<span>{request.error ? (request.error instanceof Error ? request.error.message : 'Request unavailable.') : request.isLoading ? 'Validating request with the server…' : 'Payment request validated by the server.'}</span></div>}
    {resume.error && <div className="inline-alert spacer-top">{resume.error instanceof Error ? resume.error.message : 'Draft unavailable.'}</div>}
    {(!config?.services.rpcConfigured || !config?.services.paymentProcessorConfigured || !config?.services.experimentalPaymentsEnabled) && <div className="inline-alert spacer-top"><ShieldAlert size={17}/> Sending is disabled until the payment contract and network connection are ready.</div>}
    <form className="send-form" onSubmit={prepare}><label className="field"><span>From wallet</span><div className="wallet-select"><span className="icon-box icon-blue"><WalletIcon size={17}/></span><span><strong>{selectedWallet ? shortAddress(selectedWallet.address) : wallet.autoConnecting ? 'Preparing wallet…' : 'No verified wallet connected'}</strong><small>{sepoliaMode ? 'Sepolia Wallet' : 'Ethereum'}</small></span><button type="button" className="copy-button" onClick={connect} disabled={wallet.connecting || wallet.autoConnecting}>{wallet.connecting || wallet.autoConnecting ? 'Connecting…' : selectedWallet ? 'Reconnect' : 'Connect'}</button></div></label><label className="field"><span>Recipient wallet address</span><input placeholder="0x..." readOnly={!!request.data} {...register('recipient')}/>{errors.recipient && <small className="field-error">{errors.recipient.message}</small>}</label><label className="field"><span>Amount</span><div className="amount-input"><input inputMode="decimal" placeholder="0.00" readOnly={!!request.data?.amountBaseUnits} {...register('amount')}/><span>ETH <small>· {sepoliaMode ? 'Sepolia' : 'Ethereum'}</small></span></div>{errors.amount && <small className="field-error">{errors.amount.message}</small>}</label><label className="field"><span>Description <em>optional</em></span><input placeholder="What is this payment for?" maxLength={140} {...register('description')}/>{errors.description && <small className="field-error">{errors.description.message}</small>}</label><button className="button button-primary button-full" disabled={busy || !!request.error || !config?.services.experimentalPaymentsEnabled || !config?.services.rpcConfigured || !config?.services.paymentProcessorConfigured}>{busy ? 'Preparing…' : 'Review payment'} <ArrowRight size={16}/></button><p className="send-disclaimer"><LockKeyhole size={14}/> You will always review the details before your wallet signs.</p></form></section><div className="side-stack"><section className="panel section-card"><h2>Before you send</h2><div className="how-steps"><div><span>1</span><p><strong>Check the recipient</strong>Blockchain transfers can’t be reversed by EasyStart Pay.</p></div><div><span>2</span><p><strong>Review network fees</strong>Gas is estimated before your explicit confirmation.</p></div><div><span>3</span><p><strong>Wait for verification</strong>A submitted transaction is not a confirmed payment.</p></div></div></section><section className="panel section-card"><h2>Using a payment request?</h2><p>Scan or paste a request link. The server validates it before you can review payment details.</p><Link className="text-link spacer-top" to="/payments?tab=scan">Scan a QR code <ArrowRight size={14}/></Link></section></div></div>
    {intent && <div className="draft-banner"><span>Payment {shortAddress(intent.id)} · {intent.status.replaceAll('_', ' ')}</span><button className="copy-button" onClick={() => { setModalOpen(true); if (intent.status === 'awaiting_signature' && !broadcastHash && !quote) void getQuote(intent.id); }}>Review payment <ArrowRight size={14}/></button></div>}
    <Modal open={modalOpen && !!intent} onClose={() => setModalOpen(false)} title={intent?.status === 'confirmed' ? 'Transaction completed' : broadcastHash ? 'Payment submitted' : 'Review your payment'} description={intent?.status === 'confirmed' ? 'Your transfer has been confirmed.' : broadcastHash ? 'The transaction is not confirmed until independently verified.' : 'Check everything carefully before signing.'}><div className="auth-form">{intent && <><div className="review-amount">{formatToken(intent.amountBaseUnits, 18, 18)} <span>ETH</span><small>{sepoliaMode ? 'Sepolia Wallet' : 'Ethereum'}</small></div><div className="detail-list"><div className="detail-row"><span>From</span><strong>{shortAddress(intent.sender)}</strong></div><div className="detail-row"><span>To</span><strong>{shortAddress(intent.recipient)}</strong></div><div className="detail-row"><span>Transaction charges</span><strong>{displayedFee ? `${formatToken(displayedFee, 18, 18)} ETH${quote?.gasLimit ? ` (${quote.gasLimit} gas)` : ''}` : 'Estimating…'}</strong></div><div className="detail-row"><span>Total with charges</span><strong>{totalWithCharges ? `${formatToken(totalWithCharges, 18, 18)} ETH` : '—'}</strong></div><div className="detail-row"><span>Risk check</span><strong>{intent.risk.category} · {intent.risk.score}/100</strong></div><div className="detail-row"><span>Status</span><strong>{intent.status === 'confirmed' ? 'Transaction completed' : intent.status.replaceAll('_', ' ')}</strong></div></div><div className="risk-note"><ShieldCheck size={16}/><span>{intent.risk.reasons.join(' ')}</span></div>{intent.risk.reviewRequired && <div className="inline-alert spacer-top"><ShieldAlert size={16}/> This payment requires manual review. The review workflow is not available yet.</div>}{intent.status === 'signing' && !broadcastHash && <div className="inline-alert spacer-top"><ShieldAlert size={16}/> A signing attempt was started. Its outcome may be unknown. Do not sign again. If your wallet shows a transaction hash, enter it below to record it.</div>}{intent.status === 'signing' && !broadcastHash && <label className="field spacer-top"><span>Transaction hash from your wallet</span><input value={recoveryHash} onChange={(e) => setRecoveryHash(e.target.value)} placeholder="0x..." autoComplete="off"/></label>}{quoteError && !broadcastHash && <div className="inline-alert spacer-top">{quoteError}</div>}{broadcastHash && <div className="hash-note"><span>Transaction hash</span><strong>{shortAddress(broadcastHash)}</strong><button className="copy-button" onClick={() => { void navigator.clipboard.writeText(broadcastHash).then(() => toast.success('Hash copied.')); }}><Copy size={14}/> Copy</button></div>}{intent.failureReason && <p className="form-message spacer-top">{intent.failureReason}</p>}<div className="review-actions">{intent.status === 'signing' && !broadcastHash ? <button className="button button-primary button-full" disabled={busy || !recoveryHash.trim()} onClick={() => void retryRecord()}>{busy ? 'Recording…' : 'Record transaction hash'}</button> : broadcastHash && !intent.transactionHash ? <button className="button button-primary button-full" disabled={busy} onClick={() => void retryRecord()}>{busy ? 'Recording…' : 'Retry recording this hash'}</button> : broadcastHash ? <button className="button button-primary button-full" disabled={busy} onClick={() => void checkStatus()}>{busy ? 'Checking…' : 'Check verified status'}</button> : intent.status === 'awaiting_signature' && quote ? <button className="button button-primary button-full" disabled={busy} onClick={() => void signAndSend()}>{busy ? 'Waiting for wallet…' : 'Confirm & sign payment'} <ArrowRight size={15}/></button> : intent.status === 'awaiting_signature' ? <button className="button button-outline button-full" disabled={busy} onClick={() => void getQuote(intent.id)}>Retry charge estimate</button> : null}{!broadcastHash && intent.status !== 'signing' && intent.status !== 'confirmed' && <button className="button button-outline button-full spacer-top" disabled={busy} onClick={() => void cancelDraft()}>Cancel draft</button>}{broadcastHash && sepoliaMode && !config?.services.localTestnet && <a className="text-link spacer-top" href={`${config?.chain.explorer ?? 'https://sepolia.etherscan.io'}/tx/${broadcastHash}`} target="_blank" rel="noreferrer">View on explorer <ExternalLink size={14}/></a>}</div></>}</div></Modal>
  </>;
}
function RequestPanel() {
  const { user, loading: authLoading } = useAuth();
  if (authLoading) return <AccountLoading/>;
  if (!user) return <SignInPrompt title="Request a payment" text="Sign in and connect a wallet to create a payment link or QR code."/>;
  return <div className="content-grid"><section className="panel section-card request-intro"><span className="icon-box icon-mint"><ArrowDownLeft size={20}/></span><h2>Make it easy to get paid</h2><p>Create a shareable request with an optional amount and expiry. You can share it as a link or QR code.</p><Link className="button button-primary spacer-top" to="/links">Create a payment request <ArrowRight size={15}/></Link></section><section className="panel section-card"><h2>Good to know</h2><p>A request is not a completed payment. It is marked paid only after the associated blockchain transaction has been independently verified.</p></section></div>;
}
type BarcodeResult = { rawValue: string };
type BarcodeDetectorLike = { detect: (source: HTMLVideoElement) => Promise<BarcodeResult[]> };
function ScanPanel() {
  const [input, setInput] = useState(''), [scanning, setScanning] = useState(false), [busy, setBusy] = useState(false); const video = useRef<HTMLVideoElement>(null), stream = useRef<MediaStream | null>(null), frame = useRef<number | null>(null); const navigate = useNavigate();
  function stop() { if (frame.current !== null) cancelAnimationFrame(frame.current); stream.current?.getTracks().forEach((track) => track.stop()); stream.current = null; setScanning(false); }
  useEffect(() => () => { if (frame.current !== null) cancelAnimationFrame(frame.current); stream.current?.getTracks().forEach((track) => track.stop()); }, []);
  async function validate(value: string) {
    setBusy(true); try {
      let id = value.trim();
      if (!/^[A-Za-z0-9_-]{24}$/.test(id)) { const parsed = new URL(id); if (parsed.origin !== window.location.origin) throw new Error('Only EasyStart Pay links from this site are accepted.'); const match = parsed.pathname.match(/^\/pay\/([A-Za-z0-9_-]{24})\/?$/); if (!match) throw new Error('This is not a valid payment request link.'); id = match[1]; }
      await api<ValidatedRequest>(`/qr/${encodeURIComponent(id)}`); stop(); navigate(`/pay/${id}`);
    } catch (error) { toast.error(error instanceof Error ? error.message : 'This QR code could not be validated.'); } finally { setBusy(false); }
  }
  async function startCamera() {
    try {
      const Detector = (window as unknown as { BarcodeDetector?: new (options: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
      if (!Detector || !navigator.mediaDevices?.getUserMedia) throw new Error('Camera scanning is not supported in this browser. Paste a payment link instead.');
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }); setScanning(true);
      const detector = new Detector({ formats: ['qr_code'] });
      const tick = async () => { if (!stream.current) return; if (video.current) { if (video.current.srcObject !== stream.current) { video.current.srcObject = stream.current; try { await video.current.play(); } catch { stop(); toast.error('Could not start the camera preview.'); return; } } try { const codes = await detector.detect(video.current); if (codes[0]?.rawValue) { const value = codes[0].rawValue; stop(); void validate(value); return; } } catch { /* individual frames can be unreadable; keep scanning */ } } frame.current = requestAnimationFrame(() => void tick()); };
      frame.current = requestAnimationFrame(() => void tick());
    } catch (error) { stop(); toast.error(error instanceof Error ? error.message : 'Camera access was not available.'); }
  }
  return <div className="content-grid"><section className="panel section-card scan-card"><div className="panel-head"><div><h2>Scan a payment QR</h2><p>Scan or paste an EasyStart Pay request to validate it.</p></div><QrCode size={20} color="#2EC4B6"/></div>{scanning ? <div className="camera-frame"><video ref={video} muted playsInline aria-label="QR camera preview"/></div> : <div className="scan-placeholder"><QrCode size={33}/><strong>Scan a request code</strong><span>Allow camera access to scan a QR code.</span></div>}<button className="button button-outline button-full spacer-top" onClick={() => void (scanning ? stop() : startCamera())}><Camera size={16}/> {scanning ? 'Stop camera' : 'Open camera'}</button><div className="divider"><span>or paste a payment link</span></div><form onSubmit={(e) => { e.preventDefault(); void validate(input); }}><label className="field"><span>Payment link or request ID</span><input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Paste a link here"/></label><button className="button button-primary button-full" disabled={busy || !input.trim()}>{busy ? 'Validating…' : 'Validate request'} <ArrowRight size={15}/></button></form></section><section className="panel section-card"><h2>Stay safe</h2><p>QR codes can contain misleading information. EasyStart Pay checks the request on the server and shows the recipient and amount before you choose to sign.</p><div className="verified-request spacer-top"><ShieldCheck size={17}/> Only links from this EasyStart Pay site are accepted.</div></section></div>;
}
export function PublicPayPage() {
  const { id } = useParams(), { user, openAuth } = useAuth(), navigate = useNavigate();
  const query = useQuery({ queryKey: ['public-request', id], queryFn: () => api<ValidatedRequest>(`/qr/${encodeURIComponent(id || '')}`), enabled: !!id, retry: false });
  return <><PageHeading eyebrow="PAYMENT REQUEST" title="Review request" description="Check the details before continuing."/><div className="content-grid"><section className="panel section-card request-review">{query.isLoading ? <div className="skeleton-block" aria-label="Validating request"/> : query.error ? <><span className="icon-box icon-orange"><ShieldAlert size={20}/></span><h2>Request unavailable</h2><p>{query.error instanceof Error ? query.error.message : 'This payment request could not be validated.'}</p><Link className="button button-outline spacer-top" to="/overview">Back to overview</Link></> : query.data && <><span className="icon-box icon-mint"><CheckCircle2 size={20}/></span><h2>Payment request validated</h2><p>These details were retrieved from the EasyStart Pay server, not trusted from the QR code.</p><div className="detail-list spacer-top"><div className="detail-row"><span>Recipient</span><strong>{shortAddress(query.data.walletAddress)}</strong></div><div className="detail-row"><span>Amount</span><strong>{query.data.amountBaseUnits ? `${formatToken(query.data.amountBaseUnits, 18, 18)} ETH` : 'You choose the amount'}</strong></div><div className="detail-row"><span>Description</span><strong>{query.data.description || '—'}</strong></div><div className="detail-row"><span>Network</span><strong>Ethereum</strong></div><div className="detail-row"><span>Expires</span><strong>{new Date(query.data.expiresAt).toLocaleString()}</strong></div></div><button className="button button-primary button-full spacer-top" onClick={() => user ? navigate(`/payments?tab=send&request=${query.data!.id}`) : openAuth()}>Continue to payment <ArrowRight size={15}/></button><p className="send-disclaimer"><ShieldCheck size={14}/> You’ll review the payment again before signing.</p></>}</section><section className="panel section-card"><h2>Payment verification</h2><p>Review the recipient address and amount carefully. No payment has been made by viewing this page.</p><Link className="text-link spacer-top" to="/payments?tab=scan"><Link2 size={14}/> Validate another request</Link></section></div></>;
}
