import { useState } from 'react';
import { motion } from 'framer-motion';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, KeyRound, LockKeyhole, Mail, MonitorSmartphone, ShieldCheck, Trash2, UserRound } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../contexts/AuthContext';
import { useWallet } from '../contexts/WalletContext';
import { useConfig, useHealth, useWallets } from '../lib/data';
import { api } from '../lib/api';
import { browserLabel, deviceId } from '../lib/device';
import { Modal } from '../components/Modal';
import { EASE_EDITORIAL, SlidingTabPill } from '../components/Motion';
import { PageHeading } from '../components/Primitives';

type DeviceSession = { id: string; deviceId: string; userAgent: string; lastSeenAt: string };

export function SettingsPage() {
  const { user, openAuth, verifyEmail, refreshUser, updateName, changePassword, reauthenticate, deleteAccount, logout } = useAuth();
  const { configured, networkMode, disconnectWallet } = useWallet();
  const { data: config, error } = useConfig();
  const { data: health } = useHealth();
  const { data: wallets } = useWallets();

  const sepoliaMode = networkMode === 'sepolia';
  const modeWalletsCount = wallets?.filter((w) => (w.mode ?? 'local') === (sepoliaMode ? 'sepolia' : 'local')).length ?? 0;
  const hasPasswordProvider = !!user?.providerData.some((p) => p.providerId === 'password');
  const hasGoogleProvider = !!user?.providerData.some((p) => p.providerId === 'google.com');

  const [tab, setTab] = useState<'profile' | 'security'>('profile');
  const [profileOpen, setProfileOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [name, setName] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [password, setPassword] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [busy, setBusy] = useState(false);

  const sessions = useQuery({
    queryKey: ['sessions', user?.uid],
    queryFn: () => api<DeviceSession[]>('/auth/sessions'),
    enabled: !!user && tab === 'security',
    retry: false,
  });

  const signOut = async () => { disconnectWallet(); await logout(); };

  const revokeAll = async () => {
    setBusy(true);
    try {
      await reauthenticate(password);
      await api('/auth/revoke-sessions', { method: 'POST', body: '{}' });
      await signOut();
      setRevokeOpen(false);
      setPassword('');
      toast.success('Sessions revoked. Sign in again to continue.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not revoke sessions.');
    } finally {
      setBusy(false);
    }
  };

  const updateAccountPassword = async () => {
    if (newPassword.length < 8) {
      toast.error('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('New passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await changePassword(currentPassword, newPassword);
      setPasswordOpen(false);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.success('Password updated securely.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update password.');
    } finally {
      setBusy(false);
    }
  };

  const permanentlyDeleteAccount = async () => {
    if (deleteConfirm.trim().toUpperCase() !== 'DELETE') {
      toast.error('Type DELETE to confirm permanent account deletion.');
      return;
    }
    setBusy(true);
    try {
      disconnectWallet();
      await deleteAccount(deletePassword);
      setDeleteOpen(false);
      setDeleteConfirm('');
      setDeletePassword('');
      toast.success('Account and Firebase records permanently deleted.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete account.');
    } finally {
      setBusy(false);
    }
  };

  return <>
    <PageHeading eyebrow="ACCOUNT & SECURITY" title="Settings" description="Manage your profile, security controls and active sessions."/>
    <div className="content-grid">
      <section className="panel section-card">
        <div className="tab-bar">
          <button className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>
            Profile{tab === 'profile' && <SlidingTabPill layoutId="settings-tab-pill"/>}
          </button>
          <button className={tab === 'security' ? 'active' : ''} onClick={() => setTab('security')}>
            Security{tab === 'security' && <SlidingTabPill layoutId="settings-tab-pill"/>}
          </button>
        </div>

        <motion.div key={tab} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22, ease: EASE_EDITORIAL }}>
          {tab === 'profile' && <>
            <div className="settings-heading">
              <span className="icon-box icon-blue"><UserRound size={19}/></span>
              <div><h2>Personal information</h2><p>Your account information from Firebase Authentication.</p></div>
            </div>
            <div className="detail-list">
              <div className="detail-row"><span>Name</span><strong>{user?.displayName || 'Not provided'}</strong></div>
              <div className="detail-row"><span>Email</span><strong>{user?.email || 'Not signed in'}</strong></div>
              <div className="detail-row"><span>Email verification</span><strong>{user?.email ? (user.emailVerified ? 'Verified' : 'Not verified') : '—'}</strong></div>
              <div className="detail-row"><span>Account type</span><strong>Personal</strong></div>
            </div>
            {user ? <div className="card-actions">
              <button className="button button-outline" onClick={() => { setName(user.displayName || ''); setProfileOpen(true); }}>Edit name</button>
              {user.email && !user.emailVerified && <>
                <button className="button button-outline" onClick={async () => { try { await verifyEmail(); toast.success('Verification email sent.'); } catch { toast.error('Could not send verification email.'); } }}><Mail size={15}/> Send verification email</button>
                <button className="button button-outline" onClick={async () => { try { await refreshUser(); toast.success('Account status refreshed.'); } catch { toast.error('Could not refresh your account.'); } }}>Refresh verification</button>
              </>}
              <button className="button button-danger-outline" onClick={() => { setDeleteConfirm(''); setDeletePassword(''); setDeleteOpen(true); }}><Trash2 size={15}/> Delete account</button>
            </div> : <div className="card-actions">
              <button className="button button-primary" onClick={() => openAuth()}>Sign in</button>
              <button className="button button-outline" onClick={() => openAuth('register')}>Create account</button>
            </div>}
          </>}

          {tab === 'security' && <>
            <div className="settings-heading">
              <span className="icon-box icon-mint"><LockKeyhole size={19}/></span>
              <div><h2>Security & control</h2><p>Live identity checks, password controls and session revocation.</p></div>
            </div>

            <div className="detail-list">
              <div className="detail-row">
                <span>Sign-in provider</span>
                <strong>{!user ? 'Not signed in' : hasGoogleProvider && hasPasswordProvider ? 'Google + Password' : hasGoogleProvider ? 'Google' : 'Email & Password'}</strong>
              </div>
              <div className="detail-row">
                <span>Email verification guard</span>
                <strong>{!user ? '—' : user.emailVerified ? 'Verified' : 'Required before sending'}</strong>
              </div>
              <div className="detail-row">
                <span>Verified wallets ({sepoliaMode ? 'Sepolia' : 'Ethereum'})</span>
                <strong>{user ? `${modeWalletsCount} linked (ECDSA signed)` : '—'}</strong>
              </div>
              <div className="detail-row">
                <span>Settlement confirmation rule</span>
                <strong>{config ? `${config.chain.confirmations} block(s) server-verified` : 'Checking…'}</strong>
              </div>
              <div className="detail-row">
                <span>App Check enforcement</span>
                <strong>{config?.services.appCheckRequired ? 'Enforced' : 'Standard API token auth'}</strong>
              </div>
            </div>

            <div className="security-list spacer-top">
              <div><ShieldCheck size={18}/><span><strong>Wallet ownership challenge</strong><small>Wallets are verified with a single-use cryptographic challenge before linking.</small></span></div>
              <div><CheckCircle2 size={18}/><span><strong>Server-side verification</strong><small>Payments are confirmed only after on-chain receipt and contract bytecode checks.</small></span></div>
            </div>

            {user && hasPasswordProvider && <div className="card-actions">
              <button className="button button-outline" onClick={() => { setCurrentPassword(''); setNewPassword(''); setConfirmPassword(''); setPasswordOpen(true); }}>
                <KeyRound size={15}/> Change password
              </button>
            </div>}

            <div className="sessions-heading">
              <h2>Active device sessions {sessions.data ? `(${sessions.data.length})` : ''}</h2>
              <MonitorSmartphone size={17}/>
            </div>
            <p className="settings-note">Browsers that signed in with this account. Revoking sessions signs out every device via Firebase Admin.</p>

            {!user ? (
              <button className="button button-outline spacer-top" onClick={() => openAuth()}>Sign in to manage security</button>
            ) : sessions.error ? (
              <div className="inline-alert spacer-top">{sessions.error instanceof Error ? sessions.error.message : 'Device activity unavailable.'}</div>
            ) : sessions.isLoading ? (
              <div className="skeleton-block" aria-label="Loading devices"/>
            ) : (
              <div className="detail-list">
                {sessions.data?.length ? sessions.data.map((session) => (
                  <div className="detail-row" key={session.id}>
                    <span>{browserLabel(session.userAgent)} {session.deviceId === deviceId() ? '· This device' : ''}</span>
                    <strong>{new Date(session.lastSeenAt).toLocaleString()}</strong>
                  </div>
                )) : <p className="settings-note">No device activity has been recorded yet.</p>}
              </div>
            )}
            {user && <div className="card-actions"><button className="button button-danger-outline" onClick={() => setRevokeOpen(true)}>Sign out all devices</button></div>}
          </>}
        </motion.div>
      </section>

      <div className="side-stack">
        <section className="panel section-card">
          <div className="panel-head">
            <div><h2>Connection status</h2><p>Live service status for your active mode.</p></div>
            <ShieldCheck size={18} color="var(--sea-green)"/>
          </div>
          <div className="detail-list">
            <div className="detail-row"><span>API</span><strong>{error ? 'Unavailable' : config ? 'Reachable' : 'Checking…'}</strong></div>
            <div className="detail-row"><span>Firebase Admin</span><strong>{config?.services.firebaseAdmin ? 'Configured' : 'Not configured'}</strong></div>
            <div className="detail-row"><span>Firestore database</span><strong>{health?.firebase?.databaseConnected ? 'Connected' : health ? (health.firebase?.reason || 'Not connected') : 'Checking…'}</strong></div>
            <div className="detail-row"><span>Active mode</span><strong>{sepoliaMode ? 'Sepolia Wallet' : 'Ethereum'}</strong></div>
            {sepoliaMode ? <>
              <div className="detail-row"><span>Embedded wallet</span><strong>{configured ? 'Configured' : 'Not configured'}</strong></div>
              <div className="detail-row"><span>Sepolia RPC</span><strong>{config?.services.rpcConfigured ? 'Configured' : 'Not configured'}</strong></div>
              <div className="detail-row"><span>Payment contract</span><strong>{config?.services.paymentProcessorConfigured ? (config.contracts?.paymentProcessor ? `${config.contracts.paymentProcessor.slice(0, 6)}…${config.contracts.paymentProcessor.slice(-4)}` : 'Configured') : 'Not configured'}</strong></div>
              <div className="detail-row"><span>Testnet sending</span><strong>{config?.services.experimentalPaymentsEnabled ? 'Enabled' : 'Disabled'}</strong></div>
            </> : <>
              <div className="detail-row"><span>Network</span><strong>Ethereum</strong></div>
              <div className="detail-row"><span>Payments & links</span><strong>{config?.services.rpcConfigured && config?.services.paymentProcessorConfigured ? 'Ready' : 'Checking…'}</strong></div>
            </>}
          </div>
        </section>

        <section className="panel section-card">
          <h2>Security documentation</h2>
          <p>Review Firebase authentication & session controls or reset access anytime from the sign-in screen.</p>
          <a className="text-link spacer-top" href="https://firebase.google.com/docs/auth" target="_blank" rel="noreferrer">Firebase Auth documentation <ExternalLink size={14}/></a>
        </section>
      </div>
    </div>

    <Modal open={profileOpen} onClose={() => setProfileOpen(false)} title="Edit your name" description="This updates your Firebase profile.">
      <form className="auth-form" onSubmit={async (e) => { e.preventDefault(); if (!name.trim() || name.length > 80) { toast.error('Enter a name of up to 80 characters.'); return; } setBusy(true); try { await updateName(name.trim()); setProfileOpen(false); toast.success('Profile updated.'); } catch { toast.error('Could not update your profile.'); } finally { setBusy(false); } }}>
        <label className="field"><span>Full name</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80}/></label>
        <button className="button button-primary button-full" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
      </form>
    </Modal>

    <Modal open={passwordOpen} onClose={() => setPasswordOpen(false)} title="Change your password" description="Enter your current password to verify ownership before setting a new one.">
      <form className="auth-form" onSubmit={(e) => { e.preventDefault(); void updateAccountPassword(); }}>
        <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required/></label>
        <label className="field"><span>New password <em>min 8 chars</em></span><input type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required/></label>
        <label className="field"><span>Confirm new password</span><input type="password" autoComplete="new-password" minLength={8} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required/></label>
        <button className="button button-primary button-full" disabled={busy}>{busy ? 'Updating password…' : 'Update password'}</button>
      </form>
    </Modal>

    <Modal open={revokeOpen} onClose={() => setRevokeOpen(false)} title="Sign out all devices?" description="This revokes Firebase sessions on every device, including this one.">
      <div className="auth-form">
        {hasPasswordProvider ? <label className="field"><span>Confirm your password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}/></label> : <p className="settings-note">You will be asked to reauthenticate with your sign-in provider.</p>}
        <button className="button button-primary button-full" disabled={busy} onClick={() => void revokeAll()}>{busy ? 'Please wait…' : 'Reauthenticate and sign out all devices'}</button>
      </div>
    </Modal>

    <Modal open={deleteOpen} onClose={() => setDeleteOpen(false)} title="Permanently delete account?" description="This removes your Firebase Authentication user, wallets, payment links, invoices, and database records permanently.">
      <div className="auth-form">
        <p className="settings-note">This action cannot be undone. Type <strong>DELETE</strong> below to confirm.</p>
        <label className="field"><span>Type DELETE to confirm</span><input placeholder="DELETE" value={deleteConfirm} onChange={(e) => setDeleteConfirm(e.target.value)} autoComplete="off"/></label>
        {hasPasswordProvider && <label className="field"><span>Confirm your password</span><input type="password" autoComplete="current-password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)}/></label>}
        <button className="button button-danger button-full" disabled={busy || deleteConfirm.trim().toUpperCase() !== 'DELETE'} onClick={() => void permanentlyDeleteAccount()}>{busy ? 'Deleting account…' : 'Permanently delete account'}</button>
      </div>
    </Modal>
  </>;
}
