import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { createUserWithEmailAndPassword, EmailAuthProvider, GoogleAuthProvider, onAuthStateChanged, reauthenticateWithCredential, reauthenticateWithPopup, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signOut, updatePassword, updateProfile, type User } from 'firebase/auth';
import { api, setActiveApiWallet } from '../lib/api';
import { clearAutoWallet } from '../lib/contracts';
import { auth } from '../lib/firebase';

export type AuthMode = 'signin' | 'register' | 'reset';
type AuthContextValue = { user: User | null; loading: boolean; authMode: AuthMode | null; justRegisteredUid: string | null; clearJustRegistered: () => void; openAuth: (mode?: AuthMode) => void; closeAuth: () => void; setAuthMode: (mode: AuthMode) => void; signIn: (email: string, password: string) => Promise<void>; register: (name: string, email: string, password: string) => Promise<boolean>; google: () => Promise<void>; reset: (email: string) => Promise<void>; verifyEmail: () => Promise<void>; updateName: (name: string) => Promise<void>; changePassword: (currentPassword: string, newPassword: string) => Promise<void>; refreshUser: () => Promise<void>; reauthenticate: (password?: string) => Promise<void>; deleteAccount: (password?: string) => Promise<void>; logout: () => Promise<void> };
const Context = createContext<AuthContextValue | null>(null);
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [authMode, setMode] = useState<AuthMode | null>(null);
  const [justRegisteredUid, setJustRegisteredUid] = useState<string | null>(null);
  useEffect(() => onAuthStateChanged(auth, (next) => { setUser(next); setLoading(false); }), []);
  const value = useMemo<AuthContextValue>(() => ({
    user, loading, authMode, justRegisteredUid, clearJustRegistered: () => setJustRegisteredUid(null),
    openAuth: (mode = 'signin') => setMode(mode), closeAuth: () => setMode(null), setAuthMode: setMode,
    signIn: async (email, password) => { setJustRegisteredUid(null); await signInWithEmailAndPassword(auth, email, password); setMode(null); },
    register: async (name, email, password) => {
      const { user: created } = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(created, { displayName: name });
      setJustRegisteredUid(created.uid);
      let sent = true; try { await sendEmailVerification(created); } catch { sent = false; }
      setRevision((v) => v + 1); setMode(null); return sent;
    },
    google: async () => {
      const result = await signInWithPopup(auth, new GoogleAuthProvider());
      if (result.user.metadata.creationTime && result.user.metadata.creationTime === result.user.metadata.lastSignInTime) {
        setJustRegisteredUid(result.user.uid);
      }
      setMode(null);
    },
    reset: (email) => sendPasswordResetEmail(auth, email),
    verifyEmail: async () => { if (!auth.currentUser) throw new Error('Not signed in'); await sendEmailVerification(auth.currentUser); },
    updateName: async (name) => { if (!auth.currentUser) throw new Error('Not signed in'); await updateProfile(auth.currentUser, { displayName: name }); setRevision((v) => v + 1); },
    changePassword: async (currentPassword, newPassword) => {
      const current = auth.currentUser;
      if (!current || !current.email) throw new Error('Password sign-in is required to update your password.');
      await reauthenticateWithCredential(current, EmailAuthProvider.credential(current.email, currentPassword));
      await updatePassword(current, newPassword);
      await current.getIdToken(true);
      setRevision((v) => v + 1);
    },
    refreshUser: async () => { if (!auth.currentUser) throw new Error('Not signed in'); await auth.currentUser.reload(); await auth.currentUser.getIdToken(true); setRevision((v) => v + 1); },
    reauthenticate: async (password) => {
      if (!auth.currentUser) throw new Error('Not signed in');
      if (auth.currentUser.providerData.some((p) => p.providerId === 'password') && auth.currentUser.email) {
        if (!password) throw new Error('Enter your password to continue.');
        await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(auth.currentUser.email, password));
      } else if (auth.currentUser.providerData.some((p) => p.providerId === 'google.com')) await reauthenticateWithPopup(auth.currentUser, new GoogleAuthProvider());
      else {
        const lastSignInMs = auth.currentUser.metadata.lastSignInTime ? Date.parse(auth.currentUser.metadata.lastSignInTime) : 0;
        if (!lastSignInMs || Date.now() - lastSignInMs > 240_000) {
          throw new Error('Sign out and sign back in recently before continuing with this security action.');
        }
      }
      await auth.currentUser.getIdToken(true);
    },
    deleteAccount: async (password) => {
      const current = auth.currentUser;
      if (!current) throw new Error('Not signed in');
      const uid = current.uid;
      if (current.providerData.some((p) => p.providerId === 'password') && current.email) {
        if (!password) throw new Error('Enter your password to confirm account deletion.');
        await reauthenticateWithCredential(current, EmailAuthProvider.credential(current.email, password));
      } else if (current.providerData.some((p) => p.providerId === 'google.com')) {
        await reauthenticateWithPopup(current, new GoogleAuthProvider());
      } else {
        const lastSignInMs = current.metadata.lastSignInTime ? Date.parse(current.metadata.lastSignInTime) : 0;
        if (!lastSignInMs || Date.now() - lastSignInMs > 240_000) {
          throw new Error('Sign out and sign back in to confirm permanent account deletion.');
        }
      }
      await current.getIdToken(true);
      await api('/auth/account', { method: 'DELETE' });
      clearAutoWallet(uid);
      setActiveApiWallet(null);
      setJustRegisteredUid(null);
      queryClient.clear();
      try { await signOut(auth); } catch { /* Firebase Auth user was deleted server-side */ }
    },
    logout: () => signOut(auth),
  // revision forces consumers to observe Firebase profile mutations on the same User object.
  }), [user, loading, authMode, justRegisteredUid, revision, queryClient]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useAuth() { const value = useContext(Context); if (!value) throw new Error('AuthProvider missing'); return value; }
