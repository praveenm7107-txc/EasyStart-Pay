import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, FileSearch, RefreshCw, ShieldCheck } from 'lucide-react';
import type { Role } from '@easystart/shared';
import { useAuth } from '../contexts/AuthContext';
import { api } from '../lib/api';
import { AccountLoading, EmptyState, PageHeading, SignInPrompt } from '../components/Primitives';
import { ReviewProgress } from '../components/ReviewProgress';

type Identity = { uid: string; roles: Role[] };
type RiskAlert = { id: string; paymentId: string | null; score: number | null; category: string | null; reasons: string[]; createdAt: string | null };
type Observation = { id: string; paymentId: string | null; transactionHash: string | null; blockNumber: number | null; outcome: string | null; canonical: boolean; observedAt: string | null };
type Conflict = { id: string; paymentId: string | null; reason: string | null; lastObservedAt: string | null };
type Indexer = { id: string; processorAddress: string | null; chainId: number | null; startBlock: number | null; nextBlock: number | null; halted: boolean; haltReason: string | null; lastCompletedAt: string | null; lastReorgAt: string | null };
type Report = { riskAlerts: RiskAlert[]; observations: Observation[]; conflicts: Conflict[]; indexers: Indexer[]; limited: Record<'riskAlerts' | 'observations' | 'conflicts' | 'indexers', boolean> };

const displayTime = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Time unavailable';
const label = (value: string | null) => value ? value.replaceAll('_', ' ') : 'Unknown';
const paymentLabel = (id: string | null) => id ? `Payment ${id}` : 'No linked payment';

export function AdminPage() {
  const { user, loading: authLoading } = useAuth();
  const identity = useQuery({ queryKey: ['admin-identity', user?.uid], queryFn: () => api<Identity>('/auth/me'), enabled: !!user, retry: false, gcTime: 0 });
  const allowed = !!user && !!identity.data?.roles.some((role) => ['finance', 'security', 'super_admin'].includes(role));
  const report = useQuery({ queryKey: ['admin-reconciliation', user?.uid], queryFn: () => api<Report>('/admin/reconciliation'), enabled: allowed, retry: false, gcTime: 0 });
  const heading = <PageHeading eyebrow="AUTHORIZED OPERATIONS" title="Reconciliation" description="Review payment exceptions and chain-scanner checkpoints." action={allowed ? <button className="button button-outline" onClick={() => void report.refetch()} disabled={report.isFetching}><RefreshCw size={15}/> {report.isFetching ? 'Refreshing…' : 'Refresh'}</button> : undefined}/>;
  if (authLoading || (!!user && identity.isPending)) return <>{heading}<AccountLoading/></>;
  if (!user) return <>{heading}<SignInPrompt title="Authorized staff only" text="Sign in with an account granted an operational role to access the reconciliation view."/></>;
  if (identity.error) return <>{heading}<div className="inline-alert" role="alert">{identity.error instanceof Error ? identity.error.message : 'Unable to verify your access.'}</div></>;
  if (!allowed) return <>{heading}<div className="panel section-card"><EmptyState icon={ShieldCheck} title="Access restricted" text="This account does not have permission to view operational payment data."/></div></>;
  if (report.isPending) return <>{heading}<AccountLoading/></>;
  if (report.error || !report.data) return <>{heading}<div className="inline-alert" role="alert">{report.error instanceof Error ? report.error.message : 'Reconciliation data is unavailable.'}</div></>;
  const data = report.data;
  return <>{heading}
    <div className="inline-alert admin-disclaimer"><AlertTriangle size={17}/><span><strong>Experimental investigation view.</strong> An empty list does not prove that a payment is safe. Progress markers do not approve or resolve anything; request unlocking is not available here.</span></div>
    <div className="admin-grid">
      <section className="panel section-card admin-section"><div className="panel-head"><div><h2>Indexer checkpoints</h2><p>Last recorded cursor, not a live health guarantee.</p></div><span className="badge">{data.indexers.length} shown</span></div>
        {data.indexers.length ? <div className="admin-list">{data.indexers.map((item) => <article className="admin-row" key={item.id}><div className="admin-row-head"><strong>{item.halted ? 'Halted — operator review required' : 'Checkpoint recorded'}</strong><span className={`status-pill ${item.halted ? 'status-failed' : 'status-confirming'}`}>{item.halted ? 'halted' : 'recorded'}</span></div><p>Chain {item.chainId ?? '—'} · Next block {item.nextBlock ?? '—'} · Start block {item.startBlock ?? '—'}</p><p className="admin-mono">{item.processorAddress || 'Processor unavailable'}</p><small>Last completed: {displayTime(item.lastCompletedAt)}{item.lastReorgAt ? ` · Last reorg: ${displayTime(item.lastReorgAt)}` : ''}</small>{item.haltReason && <p>Reason: {label(item.haltReason)}</p>}</article>)}</div> : <EmptyState icon={FileSearch} title="No checkpoints recorded" text="The experimental scanner may be disabled or not configured."/>}{data.limited.indexers && <p className="settings-note">Only the first 10 indexer records are shown.</p>}</section>
      <section className="panel section-card admin-section"><div className="panel-head"><div><h2>Risk review</h2><p>Alerts waiting for a review workflow.</p></div><span className="badge">{data.riskAlerts.length} shown</span></div>
        {data.riskAlerts.length ? <div className="admin-list">{data.riskAlerts.map((item) => <article className="admin-row" key={item.id}><div className="admin-row-head"><strong>{label(item.category)} risk · {item.score ?? '—'}/100</strong><small>{displayTime(item.createdAt)}</small></div><p className="admin-mono">{paymentLabel(item.paymentId)}</p>{item.reasons.map((reason, index) => <p key={`${index}-${reason}`}>{reason}</p>)}<ReviewProgress kind="risk" caseId={item.id}/></article>)}</div> : <EmptyState icon={ShieldCheck} title="No risk alerts shown" text="No pending alerts were returned by the server."/>}{data.limited.riskAlerts && <p className="settings-note">Only the latest 50 alerts are shown.</p>}</section>
      <section className="panel section-card admin-section"><div className="panel-head"><div><h2>Chain observations</h2><p>Events that were not automatically resolved.</p></div><span className="badge">{data.observations.length} shown</span></div>
        {data.observations.length ? <div className="admin-list">{data.observations.map((item) => <article className="admin-row" key={item.id}><div className="admin-row-head"><strong>{label(item.outcome)}</strong><small>{item.canonical ? 'Canonical observation' : 'Orphaned observation'}</small></div><p className="admin-mono">{paymentLabel(item.paymentId)}</p><p className="admin-mono">{item.transactionHash || 'Transaction hash unavailable'}</p><small>Block {item.blockNumber ?? '—'} · {displayTime(item.observedAt)}</small><ReviewProgress kind="observation" caseId={item.id}/></article>)}</div> : <EmptyState icon={FileSearch} title="No exceptions shown" text="No matching event observations were returned by the server."/>}{data.limited.observations && <p className="settings-note">Only the latest 50 observations are shown.</p>}</section>
      <section className="panel section-card admin-section"><div className="panel-head"><div><h2>Request conflicts</h2><p>Request state was preserved for manual investigation.</p></div><span className="badge">{data.conflicts.length} shown</span></div>
        {data.conflicts.length ? <div className="admin-list">{data.conflicts.map((item) => <article className="admin-row" key={item.id}><div className="admin-row-head"><strong>{label(item.reason)}</strong><small>{displayTime(item.lastObservedAt)}</small></div><p className="admin-mono">{paymentLabel(item.paymentId)}</p><ReviewProgress kind="conflict" caseId={item.id}/></article>)}</div> : <EmptyState icon={ShieldCheck} title="No conflicts shown" text="No open request-state conflicts were returned by the server."/>}{data.limited.conflicts && <p className="settings-note">Only the latest 50 conflicts are shown.</p>}</section>
    </div>
  </>;
}
