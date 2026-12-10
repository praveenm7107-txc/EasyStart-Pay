import { useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock3, Copy, FileText, Plus, Printer, QrCode, Search, Send, Trash2 } from 'lucide-react';
import { parseUnits } from 'ethers';
import { QRCodeSVG } from 'qrcode.react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import type { InvoiceRecord, InvoiceStatus } from '@easystart/shared';
import { useAuth } from '../contexts/AuthContext';
import { useWallet } from '../contexts/WalletContext';
import { api } from '../lib/api';
import { dateLabel, formatToken, useWallets } from '../lib/data';
import { Modal } from '../components/Modal';
import { cardEntrance, rowEntrance, sectionStagger } from '../components/Motion';
import { AccountLoading, EmptyState, IconBox, PageHeading, SignInPrompt } from '../components/Primitives';

const formSchema = z.object({
  clientName: z.string().trim().min(1, 'Enter a client name').max(120),
  clientEmail: z.string().trim().email('Enter a valid email').or(z.literal('')),
  amount: z.string().trim().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/, 'Enter a valid ETH amount'),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a due date'),
  description: z.string().trim().max(200),
  sendImmediately: z.boolean().default(true),
});
type FormValues = z.input<typeof formSchema>;

const defaultDueDate = () => new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);

export function InvoicesPage() {
  const { user, loading: authLoading } = useAuth();
  const wallet = useWallet();
  const { data: wallets } = useWallets();
  const client = useQueryClient();

  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<InvoiceRecord | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | InvoiceStatus>('all');
  const [search, setSearch] = useState('');
  const idemRef = useRef<{ key: string; body: string } | null>(null);

  const query = useQuery({
    queryKey: ['invoices', user?.uid],
    queryFn: () => api<{ items: InvoiceRecord[] }>('/invoices'),
    enabled: !!user,
    retry: false,
  });

  const { register, handleSubmit, reset, formState: { errors } } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { clientName: '', clientEmail: '', amount: '', dueDate: defaultDueDate(), description: '', sendImmediately: true },
  });

  const create = useMutation({
    mutationFn: async (values: FormValues) => {
      const parsed = formSchema.parse(values);
      const amount = parseUnits(parsed.amount, 18);
      if (amount <= 0n) throw new Error('Amount must be greater than zero.');
      if (parsed.sendImmediately && !wallets?.length && wallet.networkMode === 'ethereum') {
        await wallet.connectWallet();
      }
      const body = JSON.stringify({
        clientName: parsed.clientName,
        clientEmail: parsed.clientEmail,
        amountBaseUnits: amount.toString(),
        description: parsed.description,
        dueDate: parsed.dueDate,
        sendImmediately: parsed.sendImmediately,
      });
      if (idemRef.current?.body !== body) idemRef.current = { key: crypto.randomUUID(), body };
      return api<InvoiceRecord>('/invoices', { method: 'POST', headers: { 'Idempotency-Key': idemRef.current.key }, body });
    },
    onSuccess: async (invoice) => {
      idemRef.current = null;
      reset({ clientName: '', clientEmail: '', amount: '', dueDate: defaultDueDate(), description: '', sendImmediately: true });
      setCreateOpen(false);
      setSelected(invoice);
      await Promise.all([client.invalidateQueries({ queryKey: ['invoices'] }), client.invalidateQueries({ queryKey: ['payment-links'] })]);
      toast.success(invoice.paymentRequestId ? 'Invoice created with payment link.' : 'Invoice saved as draft.');
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Could not create invoice.'),
  });

  const sendDraft = useMutation({
    mutationFn: async (id: string) => {
      if (!wallets?.length && wallet.networkMode === 'ethereum') await wallet.connectWallet();
      return api<InvoiceRecord>(`/invoices/${encodeURIComponent(id)}/send`, { method: 'POST', body: '{}' });
    },
    onSuccess: async (updated) => {
      setSelected(updated);
      await Promise.all([client.invalidateQueries({ queryKey: ['invoices'] }), client.invalidateQueries({ queryKey: ['payment-links'] })]);
      toast.success('Payment link generated and invoice marked sent.');
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Could not send invoice.'),
  });

  const cancelInvoice = useMutation({
    mutationFn: (id: string) => api(`/invoices/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' }),
    onSuccess: async () => {
      setSelected(null);
      await Promise.all([client.invalidateQueries({ queryKey: ['invoices'] }), client.invalidateQueries({ queryKey: ['payment-links'] })]);
      toast.success('Invoice cancelled.');
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Could not cancel invoice.'),
  });

  const items = useMemo(() => query.data?.items ?? [], [query.data]);
  const totals = useMemo(() => {
    let total = 0n, paid = 0n, outstanding = 0n, drafts = 0;
    for (const inv of items) {
      const amt = BigInt(inv.amountBaseUnits);
      if (inv.status !== 'cancelled') total += amt;
      if (inv.status === 'paid') paid += amt;
      if (inv.status === 'sent' || inv.status === 'overdue') outstanding += amt;
      if (inv.status === 'draft') drafts++;
    }
    return { total, paid, outstanding, drafts };
  }, [items]);

  const filtered = useMemo(
    () => items.filter((inv) =>
      (statusFilter === 'all' || inv.status === statusFilter) &&
      [inv.invoiceNumber, inv.clientName, inv.clientEmail, inv.description].some((v) => v.toLowerCase().includes(search.trim().toLowerCase())),
    ),
    [items, statusFilter, search],
  );

  if (authLoading) return <><PageHeading eyebrow="BILLING" title="Invoices" description="Create, track, and collect ETH invoices."/><AccountLoading/></>;
  if (!user) return <><PageHeading eyebrow="BILLING" title="Invoices" description="Create, track, and collect ETH invoices."/><SignInPrompt title="Organize your billing" text="Sign in to create invoices with shareable payment links and automatic status tracking."/></>;

  const payUrl = selected?.paymentRequestId ? `${window.location.origin}/pay/${selected.paymentRequestId}` : '';

  return (
    <>
      <PageHeading
        eyebrow="BILLING & COLLECTIONS"
        title="Invoices"
        description="Create itemized invoices and track payments end-to-end."
        action={<button className="button button-primary" onClick={() => setCreateOpen(true)}><Plus size={16}/> Create invoice</button>}
      />

      <motion.div className="insights-kpi-grid" variants={sectionStagger} initial="hidden" animate="visible">
        <motion.section variants={cardEntrance} className="panel metric-card">
          <div className="metric-head"><IconBox icon={FileText} tone="blue"/><span className="metric-unit">TOTAL</span></div>
          <span className="metric-name">Total invoiced</span>
          <strong>{formatToken(totals.total.toString())} <small>ETH</small></strong>
          <span className="metric-caption">{items.length} invoice{items.length === 1 ? '' : 's'}</span>
        </motion.section>
        <motion.section variants={cardEntrance} className="panel metric-card">
          <div className="metric-head"><IconBox icon={CheckCircle2} tone="mint"/><span className="metric-unit">SETTLED</span></div>
          <span className="metric-name">Paid</span>
          <strong>{formatToken(totals.paid.toString())} <small>ETH</small></strong>
          <span className="metric-caption">Verified payments</span>
        </motion.section>
        <motion.section variants={cardEntrance} className="panel metric-card">
          <div className="metric-head"><IconBox icon={Clock3} tone="orange"/><span className="metric-unit">OPEN</span></div>
          <span className="metric-name">Outstanding</span>
          <strong>{formatToken(totals.outstanding.toString())} <small>ETH</small></strong>
          <span className="metric-caption">Awaiting payment</span>
        </motion.section>
        <motion.section variants={cardEntrance} className="panel metric-card">
          <div className="metric-head"><IconBox icon={Send} tone="purple"/><span className="metric-unit">DRAFTS</span></div>
          <span className="metric-name">Draft invoices</span>
          <strong>{totals.drafts}</strong>
          <span className="metric-caption">Ready to send</span>
        </motion.section>
      </motion.div>

      <section className="panel activity-panel spacer-top">
        <div className="activity-toolbar">
          <div>
            <h2>Your invoices</h2>
            <p>Each sent invoice links directly to a verified payment request.</p>
          </div>
          <div className="activity-filters">
            <div className="filter-search">
              <Search size={15}/>
              <input placeholder="Search client or #" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search invoices"/>
            </div>
            <div className="filter-select">
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as 'all' | InvoiceStatus)} aria-label="Filter invoices by status">
                <option value="all">All statuses</option>
                <option value="draft">Draft</option>
                <option value="sent">Sent</option>
                <option value="paid">Paid</option>
                <option value="overdue">Overdue</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
          </div>
        </div>

        {query.isLoading ? (
          <div className="skeleton-block" aria-label="Loading invoices"/>
        ) : filtered.length ? (
          <motion.div className="payment-link-list" style={{ padding: '0 22px 12px' }} variants={sectionStagger} initial="hidden" animate="visible">
            {filtered.map((inv) => (
              <motion.div className="payment-link-item" key={inv.id} variants={rowEntrance}>
                <span className="icon-box icon-blue"><FileText size={18}/></span>
                <span className="link-item-copy">
                  <strong>{inv.invoiceNumber} · {inv.clientName}</strong>
                  <small>{formatToken(inv.amountBaseUnits)} ETH · Due {dateLabel(inv.dueDate)}{inv.description ? ` · ${inv.description}` : ''}</small>
                </span>
                <span className={`status-pill status-${inv.status === 'paid' ? 'confirmed' : inv.status === 'overdue' || inv.status === 'cancelled' ? 'failed' : 'submitted'}`}>
                  <span/>{inv.status}
                </span>
                {inv.status === 'draft' && (
                  <button className="copy-button" disabled={sendDraft.isPending} onClick={() => sendDraft.mutate(inv.id)}>
                    <Send size={14}/> Send
                  </button>
                )}
                <button className="icon-button" aria-label="View invoice" onClick={() => setSelected(inv)}>
                  <QrCode size={17}/>
                </button>
                {(inv.status === 'draft' || inv.status === 'sent' || inv.status === 'overdue') && (
                  <button className="icon-button" aria-label="Cancel invoice" disabled={cancelInvoice.isPending} onClick={() => cancelInvoice.mutate(inv.id)}>
                    <Trash2 size={16}/>
                  </button>
                )}
              </motion.div>
            ))}
          </motion.div>
        ) : (
          <EmptyState
            icon={FileText}
            title={items.length ? 'No matching invoices' : 'No invoices yet'}
            text={items.length ? 'Try another search or status filter.' : 'Create your first invoice and generate a payment link in one click.'}
            action={!items.length && <button className="button button-outline" onClick={() => setCreateOpen(true)}>Create invoice</button>}
          />
        )}
      </section>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create invoice" description="Bill a client in ETH with an optional instant payment link.">
        <form className="auth-form" onSubmit={handleSubmit((values) => create.mutate(values))}>
          <label className="field"><span>Client name</span><input placeholder="Acme Corp" {...register('clientName')}/>{errors.clientName && <small className="field-error">{errors.clientName.message}</small>}</label>
          <label className="field"><span>Client email <em>optional</em></span><input type="email" placeholder="billing@acme.com" {...register('clientEmail')}/>{errors.clientEmail && <small className="field-error">{errors.clientEmail.message}</small>}</label>
          <label className="field"><span>Amount (ETH)</span><input inputMode="decimal" placeholder="0.25" {...register('amount')}/>{errors.amount && <small className="field-error">{errors.amount.message}</small>}</label>
          <label className="field"><span>Due date</span><input type="date" {...register('dueDate')}/>{errors.dueDate && <small className="field-error">{errors.dueDate.message}</small>}</label>
          <label className="field"><span>Description <em>optional</em></span><input placeholder="Design & engineering services" maxLength={200} {...register('description')}/></label>
          <label className="detail-row" style={{ marginBottom: 16 }}>
            <span>Generate shareable payment link immediately</span>
            <input type="checkbox" {...register('sendImmediately')}/>
          </label>
          <button className="button button-primary button-full" disabled={create.isPending}>
            {create.isPending ? 'Saving…' : 'Save invoice'}
          </button>
        </form>
      </Modal>

      <Modal open={!!selected} onClose={() => setSelected(null)} title={selected ? `${selected.invoiceNumber} · ${selected.clientName}` : 'Invoice'} description="Invoice details and collection link.">
        {selected && (
          <div className="qr-modal-body">
            {payUrl && (
              <>
                <div className="qr-frame"><QRCodeSVG value={payUrl} size={160} level="M"/></div>
                <p className="address-code">{payUrl}</p>
              </>
            )}
            <div className="detail-list">
              <div className="detail-row"><span>Client</span><strong>{selected.clientName}</strong></div>
              {selected.clientEmail && <div className="detail-row"><span>Email</span><strong>{selected.clientEmail}</strong></div>}
              <div className="detail-row"><span>Amount</span><strong>{formatToken(selected.amountBaseUnits, 18, 18)} ETH</strong></div>
              <div className="detail-row"><span>Due date</span><strong>{dateLabel(selected.dueDate)}</strong></div>
              <div className="detail-row"><span>Status</span><strong style={{ textTransform: 'capitalize' }}>{selected.status}</strong></div>
            </div>
            <div className="card-actions">
              {payUrl ? (
                <button className="button button-primary button-full" onClick={() => { void navigator.clipboard.writeText(payUrl).then(() => toast.success('Payment link copied.')); }}>
                  <Copy size={15}/> Copy payment link
                </button>
              ) : selected.status === 'draft' ? (
                <button className="button button-primary button-full" disabled={sendDraft.isPending} onClick={() => sendDraft.mutate(selected.id)}>
                  <Send size={15}/> Generate payment link & mark sent
                </button>
              ) : null}
              <button className="button button-outline button-full" onClick={() => window.print()}>
                <Printer size={15}/> Print / save as PDF
              </button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
