import { useId, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, LoaderCircle } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { api, ApiError } from '../lib/api';

type CaseKind = 'risk' | 'observation' | 'conflict';
type ProgressAction = 'investigation_started' | 'evidence_requested' | 'escalated' | 'waiting_for_chain';
type ProgressEvent = { id: string; action: ProgressAction | null; actorUid: string | null; createdAt: string | null; targetVersion: string | null };
type History = { events: ProgressEvent[]; limited: boolean; currentTargetVersion: string | null; targetOpen: boolean; count: number | null; maxEvents: number };
const actions: Record<ProgressAction, string> = {
  investigation_started: 'Investigation started',
  evidence_requested: 'Evidence requested',
  escalated: 'Escalated to another reviewer',
  waiting_for_chain: 'Waiting for chain data',
};
const time = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Time unavailable';

/** A progress marker is not a financial decision and cannot resolve or unlock a case. */
export function ReviewProgress({ kind, caseId }: { kind: CaseKind; caseId: string }) {
  const { user, reauthenticate } = useAuth();
  const unique = useId();
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<ProgressAction>('investigation_started');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [messageKind, setMessageKind] = useState<'status' | 'alert'>('status');
  const [needsReauth, setNeedsReauth] = useState(false);
  const [password, setPassword] = useState('');
  const [reauthBusy, setReauthBusy] = useState(false);
  const inFlight = useRef(false);
  // Preserve a key across an uncertain network response while this panel stays mounted.
  const keys = useRef<Partial<Record<ProgressAction, string>>>({});
  const endpoint = `/admin/reconciliation/${kind}/${encodeURIComponent(caseId)}/events`;
  const history = useQuery({ queryKey: ['review-progress', user?.uid, kind, caseId], queryFn: () => api<History>(endpoint), enabled: open && !!user, retry: false, gcTime: 0 });
  const passwordProvider = !!user?.providerData.some((p) => p.providerId === 'password');
  const supportedReauth = passwordProvider || !!user?.providerData.some((p) => p.providerId === 'google.com');
  const available = !!history.data?.targetOpen && history.data.count !== null && history.data.count < history.data.maxEvents;

  async function record(e: FormEvent) {
    e.preventDefault();
    if (!available || inFlight.current) return;
    inFlight.current = true; setBusy(true); setMessage('');
    const selected = action, key = keys.current[selected] ?? crypto.randomUUID();
    keys.current[selected] = key;
    try {
      await api(endpoint, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ action: selected }) });
      delete keys.current[selected]; setNeedsReauth(false); setMessageKind('status');
      setMessage('Investigation update recorded. No payment, alert or request lock was changed.');
      await history.refetch();
    } catch (error) {
      setMessageKind('alert');
      if (error instanceof ApiError && error.code === 'RECENT_AUTH_REQUIRED') {
        setNeedsReauth(true); setMessage('Reauthenticate, then record the update again.');
      } else if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) {
        setMessage('The recording outcome is uncertain. Refresh activity before retrying; this same selection uses the same key while this case stays mounted. If you navigate away or reload, check activity before recording again.');
      } else setMessage(error instanceof Error ? error.message : 'Could not record the update.');
    } finally { inFlight.current = false; setBusy(false); }
  }
  async function confirmIdentity(e: FormEvent) {
    e.preventDefault(); setReauthBusy(true); setMessage('');
    try {
      await reauthenticate(passwordProvider ? password : undefined);
      setPassword(''); setNeedsReauth(false); setMessageKind('status'); setMessage('Identity confirmed. Record the update when ready.');
    } catch { setMessageKind('alert'); setMessage('Could not reauthenticate. Check your credentials or sign in again.'); }
    finally { setReauthBusy(false); }
  }

  return <div className="review-progress">
    <button type="button" className="review-toggle" aria-expanded={open} aria-controls={unique} onClick={() => setOpen((value) => !value)}>
      Investigation activity {open ? <ChevronUp size={14}/> : <ChevronDown size={14}/>}<span className="sr-only"> for {kind} {caseId}</span>
    </button>
    {open && <div id={unique} className="review-panel">
      <p className="review-explainer">Record work performed outside the app. Markers send no requests or notifications and do not approve payments, resolve alerts or unlock requests.</p>
      {history.isPending ? <p role="status">Loading activity…</p> : null}
      {history.error && <p className="form-message" role="alert">{history.error instanceof Error ? history.error.message : 'Activity is unavailable.'}</p>}
      {history.data && <>
        <div className="review-meta"><span>{history.data.count === null ? 'Activity count unavailable' : `${history.data.count} of ${history.data.maxEvents} markers`}</span><button type="button" onClick={() => void history.refetch()} disabled={history.isFetching}>Refresh activity</button></div>
        {history.data.events.length ? <ul className="review-history">{history.data.events.map((event) => <li key={event.id}>
          <strong>{event.action && Object.hasOwn(actions, event.action) ? actions[event.action] : 'Unknown update'}</strong>
          <small>{time(event.createdAt)} · Staff {event.actorUid || 'unavailable'}</small>
          {event.targetVersion && history.data!.currentTargetVersion && event.targetVersion !== history.data!.currentTargetVersion && <small className="review-changed">Item changed since this update; review the current record.</small>}
        </li>)}</ul> : <p>No investigation updates recorded.</p>}
        {history.data.limited && <p>Only the latest 20 updates are shown.</p>}
        {!history.data.targetOpen && <p className="review-changed">This item is no longer in the exception queue. Refresh the report.</p>}
        {history.data.count !== null && history.data.count >= history.data.maxEvents && <p className="review-changed">The update limit is reached. Escalate outside this application.</p>}
        <form onSubmit={(event) => void record(event)} className="review-form">
          <label htmlFor={`${unique}-action`}>Investigation update</label>
          <select id={`${unique}-action`} value={action} onChange={(event) => setAction(event.target.value as ProgressAction)} disabled={busy || !available}>
            {Object.entries(actions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <button className="button button-outline" type="submit" disabled={busy || !available || needsReauth}>{busy ? <><LoaderCircle size={14}/> Recording…</> : 'Record update'}</button>
        </form>
      </>}
      {needsReauth && (supportedReauth ? <form onSubmit={(event) => void confirmIdentity(event)} className="review-reauth">
        <p>For security, this action requires authentication within the last five minutes.</p>
        {passwordProvider && <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)}/></label>}
        <button className="button button-outline" type="submit" disabled={reauthBusy}>{reauthBusy ? 'Checking…' : passwordProvider ? 'Confirm identity' : 'Reauthenticate with Google'}</button>
      </form> : <p className="review-changed">This sign-in method cannot reauthenticate here yet. Sign out and sign in again.</p>)}
      {message && <p className={messageKind === 'alert' ? 'form-message' : 'review-success'} role={messageKind}>{message}</p>}
    </div>}
  </div>;
}
