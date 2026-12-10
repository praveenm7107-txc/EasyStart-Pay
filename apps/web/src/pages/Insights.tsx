import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';
import { ArrowDownLeft, ArrowRight, ArrowUpRight, BarChart3, CheckCircle2, Clock3, Download, TrendingUp } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatUnits } from 'ethers';
import type { TransactionRecord } from '@easystart/shared';
import { useAuth } from '../contexts/AuthContext';
import { dateLabel, formatToken, shortAddress, useDashboard, useTransactions, useWallets } from '../lib/data';
import { cardEntrance, EASE_EDITORIAL, sectionStagger, SlidingTabPill } from '../components/Motion';
import { AccountLoading, EmptyState, IconBox, PageHeading, SignInPrompt } from '../components/Primitives';

type Timeframe = '7d' | '30d' | 'all';

function exportInsightsCsv(items: TransactionRecord[]) {
  const rows = [
    ['ID', 'Date', 'Direction', 'Sender', 'Recipient', 'Amount (ETH)', 'Status', 'Description'],
    ...items.map((t) => [t.id, t.createdAt, t.direction ?? '', t.sender, t.recipient, formatUnits(t.amountBaseUnits, 18), t.status, t.description]),
  ];
  const csv = rows.map((row) => row.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'easystart-insights.csv';
  link.click();
  URL.revokeObjectURL(url);
}

export function InsightsPage() {
  const { user, loading: authLoading } = useAuth();
  const { data: dashboard } = useDashboard();
  const { data: txData, isLoading } = useTransactions();
  const { data: wallets } = useWallets();
  const [timeframe, setTimeframe] = useState<Timeframe>('30d');

  const items = useMemo(() => txData?.items ?? [], [txData]);
  const filtered = useMemo(() => {
    if (timeframe === 'all') return items;
    const cutoff = Date.now() - (timeframe === '7d' ? 7 : 30) * 86_400_000;
    return items.filter((t) => Date.parse(t.createdAt) >= cutoff);
  }, [items, timeframe]);

  const metrics = useMemo(() => {
    let incoming = 0n, outgoing = 0n, confirmedCount = 0, pendingCount = 0, failedCount = 0;
    const daily = new Map<string, { day: string; incoming: number; outgoing: number }>();
    const counterparties = new Map<string, { address: string; volume: bigint; count: number; direction: 'in' | 'out' }>();

    for (const t of filtered) {
      if (t.status === 'confirmed') confirmedCount++;
      else if (['created', 'risk_check', 'awaiting_signature', 'signing', 'submitted', 'confirming'].includes(t.status)) pendingCount++;
      else failedCount++;

      if (t.status !== 'confirmed' || t.tokenAddress !== null) continue;
      const amt = BigInt(t.amountBaseUnits);
      const isOut = t.direction === 'out';
      if (isOut) outgoing += amt; else incoming += amt;

      const day = t.createdAt.slice(0, 10);
      const bucket = daily.get(day) ?? { day, incoming: 0, outgoing: 0 };
      const ethNum = Number(formatUnits(amt, 18));
      if (isOut) bucket.outgoing += ethNum; else bucket.incoming += ethNum;
      daily.set(day, bucket);

      const addr = isOut ? t.recipient : t.sender;
      const key = `${t.direction}:${addr.toLowerCase()}`;
      const existing = counterparties.get(key) ?? { address: addr, volume: 0n, count: 0, direction: isOut ? 'out' : 'in' };
      existing.volume += amt;
      existing.count += 1;
      counterparties.set(key, existing);
    }

    const totalVolume = incoming + outgoing;
    const net = incoming - outgoing;
    const avgConfirmed = confirmedCount > 0 ? totalVolume / BigInt(confirmedCount) : 0n;
    const successRate = filtered.length > 0 ? Math.round((confirmedCount / filtered.length) * 100) : 0;

    return {
      incoming,
      outgoing,
      totalVolume,
      net,
      avgConfirmed,
      confirmedCount,
      pendingCount,
      failedCount,
      successRate,
      chart: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day)),
      topCounterparties: [...counterparties.values()].sort((a, b) => (b.volume > a.volume ? 1 : -1)).slice(0, 5),
    };
  }, [filtered]);

  if (authLoading) return <><PageHeading eyebrow="ANALYTICS" title="Insights" description="Track payment volume, success rates, and counterparties."/><AccountLoading/></>;
  if (!user) return <><PageHeading eyebrow="ANALYTICS" title="Insights" description="Track payment volume, success rates, and counterparties."/><SignInPrompt title="Your payment insights live here" text="Sign in to analyze real cashflow, transaction status rates, and top counterparties."/></>;

  const totalCount = filtered.length;
  const pct = (count: number) => (totalCount ? Math.round((count / totalCount) * 100) : 0);

  return (
    <>
      <PageHeading
        eyebrow="ANALYTICS & CASHFLOW"
        title="Insights"
        description="Real-time breakdown of your verified payment activity."
        action={
          <>
            <div className="insights-timeframe" role="group" aria-label="Timeframe filter">
              {(['7d', '30d', 'all'] as const).map((tf) => (
                <button key={tf} type="button" className={timeframe === tf ? 'active' : ''} onClick={() => setTimeframe(tf)}>
                  {timeframe === tf && <SlidingTabPill layoutId="insights-tf-pill" className="segment-active-pill"/>}
                  {tf === '7d' ? '7 days' : tf === '30d' ? '30 days' : 'All time'}
                </button>
              ))}
            </div>
            <button className="button button-outline" onClick={() => exportInsightsCsv(filtered)} disabled={!filtered.length}>
              <Download size={15}/> Export CSV
            </button>
          </>
        }
      />

      <motion.div className="insights-kpi-grid" variants={sectionStagger} initial="hidden" animate="visible">
        <motion.section variants={cardEntrance} className="panel metric-card">
          <div className="metric-head"><IconBox icon={TrendingUp} tone="blue"/><span className="metric-unit">CONFIRMED</span></div>
          <span className="metric-name">Total volume</span>
          <strong>{formatToken(metrics.totalVolume.toString())} <small>ETH</small></strong>
          <span className="metric-caption"><span className="subtle-dot blue-dot"/> {metrics.confirmedCount} confirmed</span>
        </motion.section>
        <motion.section variants={cardEntrance} className="panel metric-card">
          <div className="metric-head"><IconBox icon={ArrowDownLeft} tone="mint"/><span className="metric-unit">INFLOWS</span></div>
          <span className="metric-name">Received</span>
          <strong>{formatToken(metrics.incoming.toString())} <small>ETH</small></strong>
          <span className="metric-caption"><span className="subtle-dot mint-dot"/> Outgoing: {formatToken(metrics.outgoing.toString())} ETH</span>
        </motion.section>
        <motion.section variants={cardEntrance} className="panel metric-card">
          <div className="metric-head"><IconBox icon={CheckCircle2} tone="purple"/><span className="metric-unit">RELIABILITY</span></div>
          <span className="metric-name">Completion rate</span>
          <strong>{totalCount ? `${metrics.successRate}%` : '—'}</strong>
          <span className="metric-caption">{totalCount ? `${metrics.confirmedCount} of ${totalCount} transactions` : 'No records yet'}</span>
        </motion.section>
        <motion.section variants={cardEntrance} className="panel metric-card">
          <div className="metric-head"><IconBox icon={Clock3} tone="orange"/><span className="metric-unit">AVERAGE</span></div>
          <span className="metric-name">Avg. transfer</span>
          <strong>{metrics.confirmedCount ? formatToken(metrics.avgConfirmed.toString()) : '—'} <small>ETH</small></strong>
          <span className="metric-caption">{wallets?.length ?? 0} verified wallet{(wallets?.length ?? 0) === 1 ? '' : 's'}</span>
        </motion.section>
      </motion.div>

      <div className="dashboard-grid">
        <section className="panel flow-panel">
          <div className="panel-head">
            <div><h2>Daily volume</h2><p>Confirmed incoming vs outgoing ETH by day</p></div>
            <span className="select-look">{timeframe === 'all' ? 'All time' : `Last ${timeframe === '7d' ? '7' : '30'} days`}</span>
          </div>
          <div className="chart-legend">
            <span><i className="legend-dot incoming-dot"/> Money in</span>
            <span><i className="legend-dot outgoing-dot"/> Money out</span>
            <small>Balance: {formatToken(dashboard?.balanceBaseUnits)} ETH</small>
          </div>
          {isLoading ? (
            <div className="skeleton-block" aria-label="Loading insights"/>
          ) : metrics.chart.length > 0 ? (
            <div className="chart-wrap">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={metrics.chart} margin={{ top: 12, right: 8, bottom: 0, left: -12 }}>
                  <CartesianGrid stroke="rgba(142, 184, 191, 0.22)" strokeDasharray="3 4" vertical={false}/>
                  <XAxis dataKey="day" tickFormatter={(v: string) => v.slice(5)} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted)', fontSize: 11 }}/>
                  <YAxis tickLine={false} axisLine={false} tick={{ fill: 'var(--muted)', fontSize: 11 }}/>
                  <Tooltip contentStyle={{ backgroundColor: 'var(--panel-solid)', borderColor: 'var(--line-strong)', borderRadius: '14px', fontSize: '12px', color: 'var(--heading)', boxShadow: 'var(--shadow)' }} formatter={(v: number) => [`${v} ETH`, '']} labelFormatter={(v) => dateLabel(String(v))}/>
                  <Bar dataKey="incoming" name="Incoming" fill="#2EC4B6" radius={[6, 6, 0, 0]} animationDuration={600}/>
                  <Bar dataKey="outgoing" name="Outgoing" fill="#FF9F1C" radius={[6, 6, 0, 0]} animationDuration={600}/>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState icon={BarChart3} title="No records found" text="Confirmed payments in this timeframe will populate your daily cashflow chart." action={<Link className="button button-outline" to="/payments">Make a payment <ArrowRight size={15}/></Link>}/>
          )}
        </section>

        <div className="side-stack">
          <section className="panel section-card">
            <div className="panel-head"><div><h2>Status breakdown</h2><p>Distribution across {totalCount} transaction{totalCount === 1 ? '' : 's'}</p></div></div>
            <div className="insights-bars">
              <div className="insights-bar-item">
                <div><span>Confirmed</span><strong>{metrics.confirmedCount} ({pct(metrics.confirmedCount)}%)</strong></div>
                <div className="progress-track"><motion.span className="bar-success" initial={{ width: 0 }} animate={{ width: `${pct(metrics.confirmedCount)}%` }} transition={{ duration: 0.65, ease: EASE_EDITORIAL }}/></div>
              </div>
              <div className="insights-bar-item">
                <div><span>In progress / pending</span><strong>{metrics.pendingCount} ({pct(metrics.pendingCount)}%)</strong></div>
                <div className="progress-track"><motion.span className="bar-warning" initial={{ width: 0 }} animate={{ width: `${pct(metrics.pendingCount)}%` }} transition={{ duration: 0.65, ease: EASE_EDITORIAL }}/></div>
              </div>
              <div className="insights-bar-item">
                <div><span>Failed / cancelled</span><strong>{metrics.failedCount} ({pct(metrics.failedCount)}%)</strong></div>
                <div className="progress-track"><motion.span className="bar-error" initial={{ width: 0 }} animate={{ width: `${pct(metrics.failedCount)}%` }} transition={{ duration: 0.65, ease: EASE_EDITORIAL }}/></div>
              </div>
            </div>
          </section>

          <section className="panel section-card">
            <div className="panel-head"><div><h2>Top counterparties</h2><p>Highest confirmed ETH volume</p></div></div>
            {metrics.topCounterparties.length ? (
              <div className="detail-list spacer-top">
                {metrics.topCounterparties.map((cp) => (
                  <div className="detail-row" key={`${cp.direction}-${cp.address}`}>
                    <span className="cp-label">
                      {cp.direction === 'in' ? <ArrowDownLeft size={14}/> : <ArrowUpRight size={14}/>}
                      {shortAddress(cp.address)} · {cp.count}x
                    </span>
                    <strong>{formatToken(cp.volume.toString())} ETH</strong>
                  </div>
                ))}
              </div>
            ) : (
              <p className="settings-note">No counterparty records found for this timeframe.</p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
