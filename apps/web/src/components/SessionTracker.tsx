import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { useAuth } from '../contexts/AuthContext';
import { api } from '../lib/api';
import { deviceId } from '../lib/device';

export function SessionTracker() {
  const { user } = useAuth();
  const lastSessionUid = useRef<string | null>(null);
  const uid = user?.uid ?? null;
  const emailVerified = user?.emailVerified ?? false;
  const displayName = user?.displayName ?? null;
  useEffect(() => {
    if (!uid) { lastSessionUid.current = null; return; }
    void api('/users/me').catch(() => { /* surfaced via dashboard/settings if backend is unavailable */ });
    if (lastSessionUid.current === uid) return;
    lastSessionUid.current = uid;
    void api('/auth/sessions', { method: 'POST', body: JSON.stringify({ deviceId: deviceId() }) }).catch((error) => {
      toast.error(error instanceof Error ? `Device activity unavailable: ${error.message}` : 'Device activity could not be recorded.');
    });
  }, [uid, emailVerified, displayName]);
  return null;
}
