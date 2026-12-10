import type { LucideIcon } from 'lucide-react';
import { motion } from 'framer-motion';
import { ArrowRight, LockKeyhole } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { AnimatedEyebrow, AnimatedHeadline, AnimatedSubtitle, EASE_EDITORIAL } from './Motion';

export function PageHeading({ eyebrow, title, description, action }: { eyebrow?: string; title: string; description: string; action?: React.ReactNode }) {
  return (
    <div className="page-heading">
      <div>
        {eyebrow && <AnimatedEyebrow>{eyebrow}</AnimatedEyebrow>}
        <AnimatedHeadline text={title}/>
        <AnimatedSubtitle>{description}</AnimatedSubtitle>
      </div>
      {action && (
        <motion.div
          className="heading-action"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.36, delay: 0.1, ease: EASE_EDITORIAL }}
        >
          {action}
        </motion.div>
      )}
    </div>
  );
}
export function IconBox({ icon: Icon, tone = 'blue', size = 20 }: { icon: LucideIcon; tone?: 'blue' | 'mint' | 'purple' | 'orange' | 'slate' | 'pink'; size?: number }) { return <span className={`icon-box icon-${tone}`}><Icon size={size} strokeWidth={1.8}/></span>; }
export function EmptyState({ icon: Icon, title, text, action }: { icon: LucideIcon; title: string; text: string; action?: React.ReactNode }) {
  return (
    <motion.div
      className="empty-state"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.34, ease: EASE_EDITORIAL }}
    >
      <span className="empty-icon"><Icon size={22} strokeWidth={1.6}/></span>
      <strong>{title}</strong>
      <p>{text}</p>
      {action}
    </motion.div>
  );
}
export function AccountLoading() {
  return <div className="panel section-card" role="status" aria-label="Loading account"><div className="skeleton-block"/><p className="settings-note">Checking your session…</p></div>;
}
export function SignInPrompt({ title = 'Your account, all in one place', text = 'Sign in to access your secure EasyStart-Pay workspace.' }: { title?: string; text?: string }) {
  const { openAuth } = useAuth();
  return (
    <motion.div
      className="panel gated-panel"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.36, ease: EASE_EDITORIAL }}
    >
      <span className="gate-icon"><LockKeyhole size={23}/></span>
      <h2>{title}</h2>
      <p>{text}</p>
      <button className="button button-primary" onClick={() => openAuth()}>Sign in to continue <ArrowRight size={16}/></button>
      <span className="gate-footnote">New here? <button onClick={() => openAuth('register')}>Create an account</button></span>
    </motion.div>
  );
}
export function FeatureStatus({ title, description }: { title: string; description: string }) {
  return <div className="panel feature-status"><span className="status-symbol">✦</span><div className="eyebrow">IN DEVELOPMENT</div><h2>{title}</h2><p>{description}</p><Link className="button button-outline" to="/overview">Back to overview <ArrowRight size={15}/></Link></div>;
}
