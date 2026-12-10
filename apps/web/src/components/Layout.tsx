import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { NavLink, Outlet, Link, useLocation, useNavigate } from 'react-router-dom';
import { Activity, ArrowLeftRight, Bell, Blocks, Bot, ChevronDown, ChevronRight, CircleHelp, CreditCard, FileText, LayoutDashboard, Link2, LogIn, LogOut, Menu, Moon, Search, Settings, ShieldCheck, Sparkles, Sun, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { useWallet } from '../contexts/WalletContext';
import { Logo } from './Logo';
import { LiquidBackdrop } from './LiquidBackdrop';
import { AuthModal } from './AuthModal';
import { EASE_EDITORIAL, InlineTextSwap, PageEntrance } from './Motion';

const primary = [
  { to: '/overview', label: 'Overview', icon: LayoutDashboard },
  { to: '/wallet', label: 'My wallet', icon: Wallet },
  { to: '/payments', label: 'Send & request', icon: ArrowLeftRight },
  { to: '/activity', label: 'Transactions', icon: Activity },
  { to: '/links', label: 'Payment links', icon: Link2 },
  { to: '/invoices', label: 'Invoices', icon: FileText },
];
const secondary = [
  { to: '/analytics', label: 'Insights', icon: Blocks },
  { to: '/assistant', label: 'AI assistant', icon: Bot },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function Layout() {
  const [drawer, setDrawer] = useState(false);
  const [profileMenu, setProfileMenu] = useState(false);
  const [search, setSearch] = useState('');
  const profileWrapRef = useRef<HTMLDivElement>(null);
  const { user, openAuth, logout } = useAuth();
  const { theme, toggle } = useTheme();
  const { networkMode, toggleNetworkMode, disconnectWallet } = useWallet();
  const location = useLocation();
  const navigate = useNavigate();
  const name = user?.displayName?.split(' ')[0] || user?.email?.split('@')[0] || 'Guest';

  useEffect(() => { setProfileMenu(false); }, [location.pathname]);
  useEffect(() => {
    if (!profileMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (profileWrapRef.current && !profileWrapRef.current.contains(event.target as Node)) {
        setProfileMenu(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProfileMenu(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [profileMenu]);

  async function handleSignOut() {
    setProfileMenu(false);
    try { disconnectWallet(); await logout(); toast.success('Signed out securely.'); }
    catch { toast.error('Could not sign out. Please try again.'); }
  }

  function searchTransactions(e: FormEvent) {
    e.preventDefault();
    navigate(`/activity${search.trim() ? `?search=${encodeURIComponent(search.trim())}` : ''}`);
    setDrawer(false);
  }

  function renderMenu(surface: 'desktop' | 'mobile') {
    return <>
      <div className="sidebar-brand"><Link to="/overview" onClick={() => setDrawer(false)} aria-label="EasyStart-Pay overview"><Logo/></Link></div>
      <div className="workspace-switcher">
        <div className="workspace-badge" role="note">
          <span className="workspace-icon"><CreditCard size={16}/></span>
          <span className="workspace-copy"><strong>Personal account</strong><small><InlineTextSwap valueKey={`ws-${networkMode}`}>{networkMode === 'sepolia' ? 'Sepolia Wallet' : 'Ethereum workspace'}</InlineTextSwap></small></span>
        </div>
      </div>
      <div className="nav-scroll">
        <div className="nav-label">MENU</div>
        <nav aria-label="Main navigation">{primary.map(({ to, label, icon: Icon }) => <NavLink key={to} to={to} onClick={() => setDrawer(false)} className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}>{({ isActive }) => <>{isActive && <motion.span layoutId={`sidebar-pill-${surface}`} className="side-link-bg" transition={{ type: 'spring', stiffness: 420, damping: 34 }} aria-hidden="true"/>}<Icon size={19} strokeWidth={1.75}/><span>{label}</span>{to === '/overview' && <ChevronRight className="nav-chevron" size={15}/>}</>}</NavLink>)}</nav>
        <div className="nav-label nav-label-secondary">TOOLS & SETTINGS</div>
        <nav aria-label="Tools and settings">{secondary.map(({ to, label, icon: Icon }) => <NavLink key={to} to={to} onClick={() => setDrawer(false)} className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}>{({ isActive }) => <>{isActive && <motion.span layoutId={`sidebar-pill-${surface}`} className="side-link-bg" transition={{ type: 'spring', stiffness: 420, damping: 34 }} aria-hidden="true"/>}<Icon size={19} strokeWidth={1.75}/><span>{label}</span>{to === '/assistant' && <span className="nav-new">BETA</span>}</>}</NavLink>)}</nav>
      </div>
      <div className="sidebar-account"><span className="avatar avatar-small">{name.slice(0, 1).toUpperCase()}</span><span className="account-copy"><strong>{name}</strong><small>{user?.email ?? 'Not signed in'}</small></span></div>
    </>;
  }

  return <>
    <LiquidBackdrop/>
    <div className="app-layout">
      <aside className="sidebar desktop-sidebar">{renderMenu('desktop')}</aside>
      <AnimatePresence>{drawer && <motion.div className="drawer-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} onClick={() => setDrawer(false)}><motion.aside className="sidebar mobile-sidebar" initial={{ x: -256 }} animate={{ x: 0 }} exit={{ x: -256 }} transition={{ duration: 0.24, ease: EASE_EDITORIAL }} onClick={(e) => e.stopPropagation()}>{renderMenu('mobile')}</motion.aside></motion.div>}</AnimatePresence>
      <div className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-button mobile-menu-toggle" onClick={() => setDrawer(true)} aria-label="Open navigation"><Menu size={21}/></button>
            <form className="global-search" onSubmit={searchTransactions}><Search size={17}/><input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search transactions" placeholder="Search transactions..."/><kbd>↵</kbd></form>
          </div>
          <div className="topbar-right">
            <button type="button" className="network-pill network-toggle" onClick={toggleNetworkMode} title={networkMode === 'ethereum' ? 'Switch to Sepolia Wallet mode' : 'Switch to Ethereum mode'} aria-label={networkMode === 'ethereum' ? 'Switch to Sepolia Wallet mode' : 'Switch to Ethereum mode'}><span className="network-dot"/> <InlineTextSwap valueKey={`pill-${networkMode}`}>{networkMode === 'sepolia' ? 'Sepolia Wallet' : 'Ethereum'}</InlineTextSwap></button>
            <button type="button" className="top-icon" onClick={toggle} aria-label={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'} title={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}><motion.span key={theme} initial={{ rotate: -25, opacity: 0 }} animate={{ rotate: 0, opacity: 1 }} transition={{ duration: 0.2, ease: EASE_EDITORIAL }} style={{ display: 'inline-flex' }}>{theme === 'light' ? <Moon size={19}/> : <Sun size={19}/>}</motion.span></button>
            <Link className="top-icon" to="/notifications" aria-label="Notifications"><Bell size={19}/></Link>
            <span className="topbar-separator"/>
            <div className="profile-menu-wrap" ref={profileWrapRef}>
              <button type="button" className="top-profile" aria-haspopup="menu" aria-expanded={profileMenu} onClick={() => setProfileMenu((open) => !open)}>
                <span className="avatar">{name.slice(0, 1).toUpperCase()}</span>
                <span className="top-profile-name"><strong>{name}</strong><small>{user ? 'Personal account' : 'Guest account'}</small></span>
                <motion.span className="profile-chevron" animate={{ rotate: profileMenu ? 180 : 0 }} transition={{ duration: 0.2, ease: EASE_EDITORIAL }}><ChevronDown size={15}/></motion.span>
              </button>
              <AnimatePresence>{profileMenu && <motion.div className="profile-menu" role="menu" initial={{ opacity: 0, y: -6, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -4, scale: 0.97 }} transition={{ duration: 0.18, ease: EASE_EDITORIAL }}>
                <div className="profile-menu-head"><strong>{name}</strong><small>{user?.email || user?.phoneNumber || (user ? 'Personal account' : 'Not signed in')}</small></div>
                {user ? <>
                  <Link to="/wallet" role="menuitem" onClick={() => setProfileMenu(false)}><Wallet size={15}/> My wallet</Link>
                  <Link to="/settings" role="menuitem" onClick={() => setProfileMenu(false)}><Settings size={15}/> Settings</Link>
                  <button type="button" role="menuitem" className="profile-menu-danger" onClick={() => void handleSignOut()}><LogOut size={15}/> Sign out</button>
                </> : <>
                  <button type="button" role="menuitem" onClick={() => { setProfileMenu(false); openAuth('signin'); }}><LogIn size={15}/> Sign in</button>
                  <button type="button" role="menuitem" onClick={() => { setProfileMenu(false); openAuth('register'); }}><Sparkles size={15}/> Create account</button>
                  <Link to="/settings" role="menuitem" onClick={() => setProfileMenu(false)}><Settings size={15}/> Settings</Link>
                </>}
              </motion.div>}</AnimatePresence>
            </div>
          </div>
        </header>
        <main className="page-content"><PageEntrance routeKey={location.pathname}><Outlet/></PageEntrance></main>
        <footer className="app-footer"><span>© {new Date().getFullYear()} EasyStart-Pay</span><span><ShieldCheck size={14}/> {networkMode === 'sepolia' ? 'Sepolia Wallet mode' : 'Ethereum network'}</span><Link to="/settings"><CircleHelp size={14}/> Help & support</Link></footer>
      </div>
      <nav className="mobile-bottom" aria-label="Quick navigation"><NavLink to="/overview"><LayoutDashboard size={19}/><span>Home</span></NavLink><NavLink to="/wallet"><Wallet size={19}/><span>Wallet</span></NavLink><NavLink to="/payments"><ArrowLeftRight size={19}/><span>Pay</span></NavLink><NavLink to="/activity"><Activity size={19}/><span>Activity</span></NavLink><NavLink to="/settings"><Settings size={19}/><span>Settings</span></NavLink></nav>
      <AuthModal/>
    </div>
  </>;
}
