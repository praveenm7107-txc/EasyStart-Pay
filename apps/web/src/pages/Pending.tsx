import { useLocation } from 'react-router-dom';
import { PageHeading, FeatureStatus } from '../components/Primitives';
const features: Record<string, { title: string; description: string; detail: string }> = {
  payments: { title: 'Send & request', description: 'Move money with clarity and confidence.', detail: 'The payment engine is being integrated. No payment can be sent or marked as successful from this screen yet.' },
  links: { title: 'Payment links', description: 'A simpler way to request a payment.', detail: 'Verified payment requests and shareable links are being integrated. A link will never be marked paid without independent verification.' },
  invoices: { title: 'Invoices', description: 'Keep your billing organized in one place.', detail: 'Invoice creation and payment reconciliation are in development.' },
  analytics: { title: 'Insights', description: 'A clearer view of your financial activity.', detail: 'Detailed analytics are in development. Your overview already displays confirmed native ETH activity when your account is configured.' },
  assistant: { title: 'AI assistant', description: 'A little help understanding your payments.', detail: 'The assistant is not configured yet. It will not execute or sign transactions on your behalf.' },
  business: { title: 'Merchant portal', description: 'Tools to help your business get paid.', detail: 'The merchant workspace is in development. Merchant data will be isolated by server-side authorization.' },
  notifications: { title: 'Notifications', description: 'Updates about your account and payments.', detail: 'In-app notifications are not connected yet. Check your transaction history for the current verified status.' },
};
export function PendingPage() { const key = useLocation().pathname.split('/')[1] || 'payments'; const feature = features[key] ?? features.payments; return <><PageHeading eyebrow="EASYSTART PAY" title={feature.title} description={feature.description}/><FeatureStatus title={`${feature.title} is on its way`} description={feature.detail}/></>; }
