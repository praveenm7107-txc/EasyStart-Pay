import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { motion } from 'framer-motion';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowRight, Bot, Copy, Link2, Send, ShieldCheck, Sparkles, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import type { PaymentRequestRecord, TransactionRecord } from '@easystart/shared';
import { useAuth } from '../contexts/AuthContext';
import { useWallet } from '../contexts/WalletContext';
import { api } from '../lib/api';
import { dateLabel, formatToken, shortAddress, useDashboard, useTransactions, useWallets } from '../lib/data';
import { EASE_EDITORIAL } from '../components/Motion';
import { AccountLoading, PageHeading, SignInPrompt } from '../components/Primitives';

type ChatMessage = {
  id: string;
  role: 'assistant' | 'user';
  text: string;
  actions?: Array<{ label: string; to: string }>;
};

const QUICK_PROMPTS = [
  'Summarize my transaction history',
  'Check pending or failed payments',
  'Analyze my spending & counterparties',
  'Check my wallet & payment links',
];

function summarizeTransactions(items: TransactionRecord[], balanceBaseUnits: string | null | undefined) {
  if (!items.length) {
    return {
      text: 'No record found. You do not have any transactions in your history yet. Once you send or receive ETH, I will summarize your cashflow, statuses, and counterparties here.',
      actions: [
        { label: 'Send a payment', to: '/payments?tab=send' },
        { label: 'Create payment link', to: '/links' },
      ],
    };
  }

  let incoming = 0n, outgoing = 0n, confirmed = 0, pending = 0, failed = 0;
  const recipientTotals = new Map<string, bigint>();
  let largest: TransactionRecord | null = null;

  for (const t of items) {
    if (t.status === 'confirmed') confirmed++;
    else if (['created', 'risk_check', 'awaiting_signature', 'signing', 'submitted', 'confirming'].includes(t.status)) pending++;
    else failed++;

    if (t.status === 'confirmed' && t.tokenAddress === null) {
      const amt = BigInt(t.amountBaseUnits);
      if (t.direction === 'out') {
        outgoing += amt;
        recipientTotals.set(t.recipient, (recipientTotals.get(t.recipient) ?? 0n) + amt);
      } else {
        incoming += amt;
      }
      if (!largest || amt > BigInt(largest.amountBaseUnits)) largest = t;
    }
  }

  const latest = items[0]!;
  const topRecipient = [...recipientTotals.entries()].sort((a, b) => (b[1] > a[1] ? 1 : -1))[0];
  const lines = [
    `Found ${items.length} transaction record${items.length === 1 ? '' : 's'} (${confirmed} confirmed, ${pending} pending, ${failed} failed/cancelled).`,
    `• Confirmed inflows: ${formatToken(incoming.toString())} ETH`,
    `• Confirmed outflows: ${formatToken(outgoing.toString())} ETH`,
    balanceBaseUnits != null ? `• Current wallet balance: ${formatToken(balanceBaseUnits)} ETH` : null,
    `• Latest activity: ${latest.direction === 'in' ? 'Received' : 'Sent'} ${formatToken(latest.amountBaseUnits)} ETH (${latest.status.replaceAll('_', ' ')}) on ${dateLabel(latest.createdAt)}`,
    largest ? `• Largest confirmed transfer: ${formatToken(largest.amountBaseUnits)} ETH (${shortAddress(largest.direction === 'out' ? largest.recipient : largest.sender)})` : null,
    topRecipient ? `• Top recipient: ${shortAddress(topRecipient[0])} (${formatToken(topRecipient[1].toString())} ETH)` : null,
  ].filter(Boolean);

  return {
    text: lines.join('\n'),
    actions: [
      { label: 'View all activity', to: '/activity' },
      { label: 'Open Insights', to: '/analytics' },
    ],
  };
}

export function AssistantPage() {
  const { user, loading: authLoading } = useAuth();
  const wallet = useWallet();
  const { data: dashboard, isLoading: dashLoading } = useDashboard();
  const { data: txData, isLoading: txLoading } = useTransactions();
  const { data: wallets } = useWallets();
  const linksQuery = useQuery({
    queryKey: ['payment-links', user?.uid],
    queryFn: () => api<{ items: PaymentRequestRecord[]; limited: boolean }>('/payment-links'),
    enabled: !!user,
    retry: false,
  });

  const items = useMemo(() => txData?.items ?? [], [txData]);
  const links = useMemo(() => linksQuery.data?.items ?? [], [linksQuery.data]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');

  useEffect(() => {
    if (!user || txLoading || dashLoading) return;
    const summary = summarizeTransactions(items, dashboard?.balanceBaseUnits);
    setMessages([{ id: 'initial-summary', role: 'assistant', text: summary.text, actions: summary.actions }]);
  }, [user, txLoading, dashLoading, items, dashboard?.balanceBaseUnits]);

  function answerQuestion(question: string): { text: string; actions?: Array<{ label: string; to: string }> } {
    const q = question.trim().toLowerCase();

    if (/pending|fail|stuck|cancel|recover|error/.test(q)) {
      const flagged = items.filter((t) => ['created', 'risk_check', 'awaiting_signature', 'signing', 'submitted', 'confirming', 'failed', 'rejected', 'cancelled', 'expired'].includes(t.status));
      if (!flagged.length) {
        return { text: items.length ? 'No pending or failed records found. All recorded transactions are confirmed.' : 'No record found. You do not have any transactions yet.' };
      }
      const preview = flagged.slice(0, 5).map((t) => `• ${dateLabel(t.createdAt)}: ${formatToken(t.amountBaseUnits)} ETH to ${shortAddress(t.recipient)} — ${t.status.replaceAll('_', ' ')}`).join('\n');
      return {
        text: `Found ${flagged.length} non-confirmed record${flagged.length === 1 ? '' : 's'}:\n${preview}`,
        actions: [{ label: 'Review in Activity', to: '/activity' }],
      };
    }

    if (/wallet|balance|link|qr|request/.test(q)) {
      const primary = wallets?.find((w) => w.isPrimary) ?? wallets?.[0] ?? null;
      const openLinks = links.filter((l) => l.status === 'open').length;
      const paidLinks = links.filter((l) => l.status === 'paid').length;
      if (!primary && !links.length) {
        return { text: 'No wallet or payment link records found yet.', actions: [{ label: 'Open Wallet', to: '/wallet' }] };
      }
      return {
        text: [
          primary ? `Primary wallet: ${shortAddress(primary.address)} (${wallet.networkMode === 'sepolia' ? 'Sepolia Wallet' : 'Ethereum'})` : 'No primary wallet linked yet.',
          `Current balance: ${formatToken(dashboard?.balanceBaseUnits)} ETH`,
          `Payment links: ${links.length} total (${openLinks} open, ${paidLinks} paid).`,
        ].join('\n'),
        actions: [
          { label: 'Manage wallet', to: '/wallet' },
          { label: 'Manage payment links', to: '/links' },
        ],
      };
    }

    if (/spend|spending|counterpart|recipient|top|inflow|outflow|how much/.test(q)) {
      if (!items.length) return { text: 'No record found. Send or receive a transaction first to analyze spending and counterparties.' };
      const summary = summarizeTransactions(items, dashboard?.balanceBaseUnits);
      return { text: summary.text, actions: [{ label: 'View Insights charts', to: '/analytics' }] };
    }

    if (/summar|history|all|overview|recent|transaction/.test(q)) {
      return summarizeTransactions(items, dashboard?.balanceBaseUnits);
    }

    // Address / hash / keyword search across real transactions
    const matches = items.filter((t) =>
      [t.id, t.sender, t.recipient, t.description, t.transactionHash ?? '', t.status].some((field) => field.toLowerCase().includes(q)),
    );
    if (!matches.length) {
      return {
        text: items.length
          ? `No matching record found for "${question.trim()}". Try searching an address, status, description, or ask me to summarize your history.`
          : 'No record found. Your transaction history is currently empty.',
      };
    }
    return {
      text: `Found ${matches.length} matching record${matches.length === 1 ? '' : 's'}:\n${matches.slice(0, 5).map((t) => `• ${dateLabel(t.createdAt)}: ${t.direction === 'in' ? '+' : '-'}${formatToken(t.amountBaseUnits)} ETH (${t.status.replaceAll('_', ' ')}) — ${shortAddress(t.direction === 'in' ? t.sender : t.recipient)}`).join('\n')}`,
      actions: [{ label: 'Inspect in Activity', to: `/activity?search=${encodeURIComponent(question.trim())}` }],
    };
  }

  function sendPrompt(promptText: string) {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    const reply = answerQuestion(trimmed);
    setMessages((prev) => [
      ...prev,
      { id: crypto.randomUUID(), role: 'user', text: trimmed },
      { id: crypto.randomUUID(), role: 'assistant', text: reply.text, actions: reply.actions },
    ]);
    setInput('');
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    sendPrompt(input);
  }

  if (authLoading) return <><PageHeading eyebrow="AI ASSISTANT" title="AI assistant" description="Analyze your real transaction history and account health."/><AccountLoading/></>;
  if (!user) return <><PageHeading eyebrow="AI ASSISTANT" title="AI assistant" description="Analyze your real transaction history and account health."/><SignInPrompt title="Your smart payment assistant" text="Sign in to summarize transaction history, inspect pending payments, and check wallet health."/></>;

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');

  return (
    <>
      <PageHeading
        eyebrow="INTELLIGENT SUMMARY"
        title="AI assistant"
        description="Read-only analysis grounded strictly in your verified account records."
        action={
          lastAssistant ? (
            <button
              className="button button-outline"
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(lastAssistant.text).then(() => toast.success('Summary copied.')).catch(() => toast.error('Could not copy summary.'));
              }}
            >
              <Copy size={15}/> Copy latest summary
            </button>
          ) : undefined
        }
      />

      <div className="content-grid">
        <section className="panel section-card assistant-card">
          <div className="panel-head">
            <div className="assistant-head-copy">
              <span className="icon-box icon-blue"><Bot size={19}/></span>
              <div>
                <h2>Activity & wallet assistant</h2>
                <p>Summarizes your transaction history and searches real records.</p>
              </div>
            </div>
            <span className="badge"><Sparkles size={12}/> Read-only</span>
          </div>

          <div className="assistant-prompts">
            {QUICK_PROMPTS.map((prompt) => (
              <button key={prompt} type="button" className="prompt-chip" onClick={() => sendPrompt(prompt)}>
                {prompt}
              </button>
            ))}
          </div>

          <div className="assistant-thread" aria-live="polite">
            {txLoading || dashLoading ? (
              <div className="skeleton-block" aria-label="Analyzing transaction history"/>
            ) : (
              messages.map((msg) => (
                <motion.div
                  key={msg.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.24, ease: EASE_EDITORIAL }}
                  className={`chat-bubble chat-${msg.role}`}
                >
                  <pre className="chat-text">{msg.text}</pre>
                  {msg.actions && msg.actions.length > 0 && (
                    <div className="chat-actions">
                      {msg.actions.map((act) => (
                        <Link key={act.to + act.label} to={act.to} className="copy-button">
                          {act.label} <ArrowRight size={13}/>
                        </Link>
                      ))}
                    </div>
                  )}
                </motion.div>
              ))
            )}
          </div>

          <form className="assistant-input-bar" onSubmit={handleSubmit}>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about your transactions, failed payments, balance, or paste an address…"
              aria-label="Ask the AI assistant"
            />
            <button className="button button-primary" type="submit" disabled={!input.trim()}>
              Ask <Send size={14}/>
            </button>
          </form>
        </section>

        <div className="side-stack">
          <section className="panel section-card">
            <h2>Live context loaded</h2>
            <div className="detail-list spacer-top">
              <div className="detail-row"><span>Transactions indexed</span><strong>{items.length}</strong></div>
              <div className="detail-row"><span>Wallet balance</span><strong>{formatToken(dashboard?.balanceBaseUnits)} ETH</strong></div>
              <div className="detail-row"><span>Payment links</span><strong>{links.length}</strong></div>
              <div className="detail-row"><span>Active mode</span><strong>{wallet.networkMode === 'sepolia' ? 'Sepolia Wallet' : 'Ethereum'}</strong></div>
            </div>
          </section>

          <section className="panel section-card">
            <h2>What it can do</h2>
            <div className="security-list">
              <div><Sparkles size={17}/><span><strong>Instant summaries</strong><small>Reports inflows, outflows, net activity, or “No record found” when empty.</small></span></div>
              <div><Wallet size={17}/><span><strong>Wallet & link checks</strong><small>Verifies active balance and open/paid payment requests.</small></span></div>
              <div><Link2 size={17}/><span><strong>Record search</strong><small>Filters real transactions by address, hash, status, or description.</small></span></div>
            </div>
            <p className="settings-note"><ShieldCheck size={13}/> The assistant never moves funds or signs transactions.</p>
          </section>
        </div>
      </div>
    </>
  );
}
