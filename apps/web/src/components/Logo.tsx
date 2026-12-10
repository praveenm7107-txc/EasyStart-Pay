export function Logo({ compact = false }: { compact?: boolean }) {
  return <span className="logo-lockup"><span className="logo-mark" aria-hidden="true"><svg viewBox="0 0 36 36" fill="none"><path d="M9.5 11.5c0-1.9 1.6-3.5 3.5-3.5h13a2.6 2.6 0 0 1 0 5.2H14.8v2.6h8.2a2.5 2.5 0 0 1 0 5h-8.2v2.4H26a2.6 2.6 0 0 1 0 5.2H13a3.5 3.5 0 0 1-3.5-3.5v-13.4Z" fill="white"/><rect x="21" y="15.8" width="6" height="5" rx="2.5" fill="#FFBF69"/></svg></span>{!compact && <span className="logo-text">EasyStart-<span>Pay</span><small>PAYMENTS, SIMPLIFIED</small></span>}</span>;
}
