import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowRight, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../contexts/AuthContext';
import { Modal } from './Modal';

const schema = z.object({ name: z.string().max(80).optional(), email: z.string().trim().email('Enter a valid email address'), password: z.string().optional() });
type Values = z.infer<typeof schema>;
function explain(error: unknown) {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
  const messages: Record<string, string> = {
    'auth/invalid-credential': 'Incorrect email or password.',
    'auth/email-already-in-use': 'An account already exists for this email.',
    'auth/weak-password': 'Choose a stronger password.',
    'auth/too-many-requests': 'Too many attempts. Please try again later.',
    'auth/operation-not-allowed': 'This sign-in method is not enabled for the Firebase project.',
    'auth/unauthorized-domain': 'This domain must be authorized in Firebase Authentication.',
    'auth/popup-closed-by-user': 'The sign-in window was closed.',
    'auth/network-request-failed': 'Could not reach Firebase. Check your connection.',
    'auth/invalid-phone-number': 'Enter a valid phone number including the country code.',
    'auth/invalid-verification-code': 'That verification code is incorrect.',
    'auth/captcha-check-failed': 'The security check failed. Please try again.',
    'auth/invalid-api-key': 'Firebase rejected the API key. Check VITE_FIREBASE_API_KEY in .env.',
    'auth/api-key-not-valid': 'Firebase rejected the API key. Check VITE_FIREBASE_API_KEY in .env.',
    'auth/app-not-authorized': 'This app is not authorized to use the Firebase project. Check its API key restrictions and authorized domains.',
    'auth/configuration-not-found': 'Firebase Authentication is not configured for this project.',
    'auth/requests-to-this-api-identitytoolkit.googleapis.com-blocked': 'The API key is blocked from using Firebase Authentication. Allow the Identity Toolkit API in Google Cloud API restrictions.',
    'auth/invalid-app-credential': 'Firebase could not verify this app. Check the App Check configuration and authorized domains.',
    'auth/missing-app-credential': 'Firebase could not verify this app. Check the App Check configuration and authorized domains.',
    'auth/app-check-token-is-invalid': 'Firebase rejected the App Check token. Check that the configured site key matches this domain and Firebase project.',
  };
  return messages[code ?? ''] ?? (code ? `Firebase sign-in failed (${code}). Check the Firebase project configuration and try again.` : 'We couldn’t complete that request. Please try again.');
}
export function AuthModal() {
  const { authMode, closeAuth, setAuthMode, signIn, register: registerAccount, google, reset } = useAuth();
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const { register, handleSubmit, reset: resetForm, formState: { errors } } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { name: '', email: '', password: '' } });
  useEffect(() => { setMessage(''); }, [authMode]);
  const submit = handleSubmit(async (values) => {
    setMessage('');
    if (authMode !== 'reset' && (!values.password || values.password.length < 8)) { setMessage('Password must contain at least 8 characters.'); return; }
    if (authMode === 'register' && !values.name?.trim()) { setMessage('Please enter your name.'); return; }
    setBusy(true);
    try {
      if (authMode === 'reset') { await reset(values.email); setMessage('If an account exists for that email, a reset link has been sent.'); }
      else if (authMode === 'register') { const sent = await registerAccount(values.name!.trim(), values.email, values.password!); if (sent) toast.success('Account created. Check your email for a verification link.'); else toast.warning('Account created, but the verification email could not be sent. Try again in Settings.'); resetForm(); }
      else { await signIn(values.email, values.password!); toast.success('You’re signed in.'); resetForm(); }
    } catch (error) { setMessage(explain(error)); } finally { setBusy(false); }
  });
  const title = authMode === 'register' ? 'Create your account' : authMode === 'reset' ? 'Reset your password' : 'Welcome back';
  const description = authMode === 'register' ? 'Get started with a more effortless way to pay.' : authMode === 'reset' ? 'We’ll send you a link to get back in.' : 'Sign in to manage your payments securely.';
  return <Modal open={authMode !== null} onClose={closeAuth} title={title} description={description}>
    <form onSubmit={submit} className="auth-form">
      {authMode === 'register' && <label className="field"><span>Full name</span><input autoComplete="name" placeholder="Your name" {...register('name')} /></label>}
      <label className="field"><span>Email address</span><input autoComplete="email" type="email" placeholder="you@example.com" {...register('email')} />{errors.email && <small className="field-error">{errors.email.message}</small>}</label>
      {authMode !== 'reset' && <label className="field"><span>Password</span><div className="input-with-icon"><input autoComplete={authMode === 'register' ? 'new-password' : 'current-password'} type={showPassword ? 'text' : 'password'} placeholder="At least 8 characters" {...register('password')} /><button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={17}/> : <Eye size={17}/>}</button></div></label>}
      {authMode === 'signin' && <button type="button" className="auth-forgot" onClick={() => setAuthMode('reset')}>Forgot password?</button>}
      {message && <p className="form-message" role="status">{message}</p>}
      <button className="button button-primary button-full" type="submit" disabled={busy}>{busy ? 'Please wait…' : authMode === 'register' ? 'Create account' : authMode === 'reset' ? 'Send reset link' : 'Sign in'}<ArrowRight size={16}/></button>
      {authMode !== 'reset' && <><div className="divider"><span>or continue with</span></div><button className="button button-outline button-full google-button" type="button" disabled={busy} onClick={async () => { setBusy(true); try { await google(); toast.success('You’re signed in.'); } catch (error) { setMessage(explain(error)); } finally { setBusy(false); } }}><svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.7 1.22 9.2 3.6l6.85-6.85C35.9 2.36 30.45 0 24 0 14.6 0 6.48 5.39 2.53 13.22l7.98 6.19C12.4 13.75 17.72 9.5 24 9.5Z"/><path fill="#4285F4" d="M47.5 24.55c0-1.58-.15-3.1-.4-4.55H24v9h13.2c-.59 2.95-2.27 5.45-4.8 7.12l7.74 6C44.66 37.93 47.5 31.78 47.5 24.55Z"/><path fill="#FBBC05" d="M10.5 28.59A14.4 14.4 0 0 1 9.75 24c0-1.6.27-3.14.75-4.59l-7.97-6.2A24 24 0 0 0 0 24c0 3.87.93 7.53 2.53 10.78l7.98-6.19Z"/><path fill="#34A853" d="M24 48c6.45 0 11.86-2.12 15.81-5.78l-7.74-6C29.93 37.69 27.2 38.5 24 38.5c-6.28 0-11.6-4.25-13.5-9.91l-7.97 6.19C6.48 42.61 14.6 48 24 48Z"/></svg>Google</button></>}
      <p className="auth-switch">{authMode === 'register' ? 'Already have an account?' : authMode === 'reset' ? 'Remembered your password?' : 'New to EasyStart-Pay?'} <button type="button" onClick={() => setAuthMode(authMode === 'register' || authMode === 'reset' ? 'signin' : 'register')}>{authMode === 'register' || authMode === 'reset' ? 'Sign in' : 'Create account'}</button></p>
      <p className="auth-secure"><ShieldCheck size={15}/> Secured with Firebase Authentication</p>
    </form>
  </Modal>;
}
