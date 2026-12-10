/** Never log bearer-like QR request IDs or account/wallet/transaction identifiers. */
export function safeRequestPath(url: string): string {
  const path = url.split('?')[0] || '/';
  const parts = path.split('/');
  const collection = parts[3];
  if (parts[1] === 'api' && parts[2] === 'v1' && parts[4]) {
    if (['qr', 'payment-links', 'transactions'].includes(collection ?? '')) parts[4] = ':id';
    if (collection === 'payments' && parts[4] !== 'drafts') parts[4] = ':id';
    if (collection === 'wallets' && !['challenge', 'verify'].includes(parts[4] ?? '')) parts[4] = ':id';
    // Admin case paths may contain payment-derived identifiers, including on invalid URLs.
    if (collection === 'admin' && parts[4] === 'reconciliation' && parts.length > 5) return '/api/v1/admin/reconciliation/:case';
  }
  return parts.join('/');
}
