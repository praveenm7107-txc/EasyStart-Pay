import { MotionConfig } from 'framer-motion';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Overview } from './pages/Overview';
import { WalletPage } from './pages/Wallet';
import { ActivityPage, TransactionDetailPage } from './pages/Activity';
import { SettingsPage } from './pages/Settings';
import { PendingPage } from './pages/Pending';
import { PaymentLinksPage } from './pages/Links';
import { PaymentsPage, PublicPayPage } from './pages/Payments';
import { InsightsPage } from './pages/Insights';
import { AssistantPage } from './pages/Assistant';
import { InvoicesPage } from './pages/Invoices';

export function App() {
  return <MotionConfig reducedMotion="user"><Routes><Route element={<Layout/>}><Route index element={<Navigate to="/overview" replace/>}/><Route path="overview" element={<Overview/>}/><Route path="wallet" element={<WalletPage/>}/><Route path="activity" element={<ActivityPage/>}/><Route path="activity/:id" element={<TransactionDetailPage/>}/><Route path="settings" element={<SettingsPage/>}/><Route path="links" element={<PaymentLinksPage/>}/><Route path="payments" element={<PaymentsPage/>}/><Route path="pay/:id" element={<PublicPayPage/>}/><Route path="invoices" element={<InvoicesPage/>}/><Route path="analytics" element={<InsightsPage/>}/><Route path="assistant" element={<AssistantPage/>}/>{['notifications'].map((path) => <Route key={path} path={path} element={<PendingPage/>}/>) }<Route path="*" element={<Navigate to="/overview" replace/>}/></Route></Routes></MotionConfig>;
}
