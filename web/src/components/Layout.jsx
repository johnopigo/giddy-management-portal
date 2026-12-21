import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useSession } from '../session.jsx';
import { hasTenantPermission, hasAnyUnitPermission, isITAdministrator } from '../lib/permissions.js';
import { NotificationBell, useNotifications } from './Notifications.jsx';
import { Icon } from './Icon.jsx';

function buildNav(me) {
  const hasClass = (c) => me.scope.some((s) => s.access[c]);
  const canSeeUsers = hasTenantPermission(me, 'users.read');
  const canApprove = hasAnyUnitPermission(me, 'grants.approve');
  const canAudit = hasAnyUnitPermission(me, 'audit.read') || hasTenantPermission(me, 'audit.read_security');
  const items = [
    { group: 'Overview', to: '/', label: 'Dashboard', icon: 'dashboard', show: true, end: true },
    { group: 'Overview', to: '/messages', label: 'Messages', icon: 'mail', show: true },
    { group: 'Overview', to: '/reports', label: 'Reports', icon: 'reports', show: hasClass('FIN') && hasAnyUnitPermission(me, 'accounting.read') },
    { group: 'Front of house', to: '/front-desk', label: 'Front desk', icon: 'frontDesk', show: me.scope.some((s) => s.unit_type === 'apartments' && s.access.OPS) },
    { group: 'Front of house', to: '/appointments', label: 'Appointments', icon: 'calendar', show: me.scope.some((s) => ['spa', 'content_studio'].includes(s.unit_type) && s.access.OPS) },
    { group: 'Front of house', to: '/content-house', label: 'Content Haus', icon: 'sparkle', show: me.scope.some((s) => s.unit_type === 'content_studio' && (s.access.FIN || s.access.CFG)) },
    { group: 'Front of house', to: '/till', label: 'Till', icon: 'till', show: me.scope.some((s) => s.access.FIN === 'write') },
    { group: 'Front of house', to: '/sales', label: 'Sales', icon: 'sales', show: hasClass('FIN') },
    { group: 'Front of house', to: '/customers', label: 'Customers', icon: 'customers', show: hasClass('OPS') },
    { group: 'Stock', to: '/inventory', label: 'Inventory', icon: 'inventory', show: hasClass('OPS') },
    { group: 'Stock', to: '/recipes', label: 'Recipes', icon: 'recipes', show: hasClass('OPS') },
    { group: 'Stock', to: '/production', label: 'Production', icon: 'production', show: hasClass('OPS') },
    { group: 'Stock', to: '/requests', label: 'Item requests', icon: 'requests', show: hasClass('OPS') },
    { group: 'Stock', to: '/transfers', label: 'Transfers', icon: 'transfers', show: hasClass('OPS') },
    { group: 'Stock', to: '/catalog', label: 'Catalogue', icon: 'catalogue', show: hasClass('OPS') || hasClass('CFG') },
    { group: 'Money', to: '/procurement', label: 'Purchasing', icon: 'purchasing', show: hasClass('FIN') },
    { group: 'Money', to: '/suppliers', label: 'Suppliers', icon: 'suppliers', show: hasClass('FIN') || hasClass('CFG') },
    { group: 'Money', to: '/expenses', label: isITAdministrator(me) ? 'Expenses' : 'Record expenses', icon: 'receipt', show: hasAnyUnitPermission(me, 'expenses.record') },
    { group: 'Money', to: '/books', label: 'Accounting', icon: 'books', show: hasAnyUnitPermission(me, 'accounting.read') },
    { group: 'Money', to: '/partnership', label: 'Partnership', icon: 'partnership', show: me.scope.some((s) => s.management_model === 'partnership' && s.access.FIN) },
    { group: 'Administration', to: '/organisation', label: 'Organisation', icon: 'organisation', show: true },
    { group: 'Administration', to: '/users', label: 'Users & roles', icon: 'users', show: canSeeUsers },
    { group: 'Administration', to: '/approvals', label: 'Approvals', icon: 'approvals', show: canApprove },
    { group: 'Administration', to: '/audit', label: 'Audit log', icon: 'audit', show: canAudit },
  ];
  return items.filter((i) => i.show || isITAdministrator(me));
}

export function navItemsFor(me) {
  return buildNav(me);
}

/** The public booking pages, opened in a new tab and copied in one tap (to send to customers). */
function PublicLinks({ me }) {
  const [copied, setCopied] = useState(null);
  const slug = me.user.public_slug;
  if (!slug) return null;
  const origin = window.location.origin;
  const links = [
    { key: 'studio', label: 'Content Haus booking page', href: `${origin}/studio`, show: true },
    { key: 'chat', label: 'Content Haus chat (for ads)', href: `${origin}/chat`, show: true },
    { key: 'all', label: 'All booking pages', href: `${origin}/book/${slug}`, show: true },
  ].filter((l) => l.show);
  const copy = async (l) => {
    try {
      await navigator.clipboard.writeText(l.href);
    } catch {
      window.prompt('Copy this link', l.href);
    }
    setCopied(l.key);
    setTimeout(() => setCopied((c) => (c === l.key ? null : c)), 1800);
  };
  return (
    <div className="nav-group nav-public">
      <div className="nav-group-label">Booking pages (public)</div>
      {links.map((l) => (
        <div className="nav-public-row" key={l.key}>
          <a href={l.href} target="_blank" rel="noreferrer" title={`Open ${l.href}`}>
            <Icon name="globe" size={19} />
            <span>{l.label}</span>
            <Icon name="external" size={14} />
          </a>
          <button type="button" className={`nav-copy${copied === l.key ? ' done' : ''}`} onClick={() => copy(l)}
            aria-label={`Copy the ${l.label} link`} title="Copy link to send to customers">
            <Icon name={copied === l.key ? 'check' : 'copy'} size={15} />
            <span>{copied === l.key ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      ))}
    </div>
  );
}

function titleFor(pathname, items) {
  if (pathname === '/') return 'Dashboard';
  if (pathname.startsWith('/account/password')) return 'Change password';
  const match = items.filter((i) => i.to !== '/' && pathname.startsWith(i.to)).sort((a, b) => b.to.length - a.to.length)[0];
  return match?.label ?? 'ORA Lifestyle and Hospitality Ltd.';
}

function initials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
}

function UserMenu({ me, signOut }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const role = me.assignments?.find((a) => a.status === 'active')?.role_name;
  return (
    <div className="user-menu" ref={ref}>
      <button className="user-chip" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu">
        <span className="avatar">{initials(me.user.full_name)}</span>
        <span className="user-chip-text">
          <strong>{me.user.full_name}</strong>
          <span>{role ?? me.user.tenant_name}</span>
        </span>
        <Icon name="chevronDown" size={16} />
      </button>
      {open && (
        <div className="menu-panel" role="menu">
          <div className="menu-head">
            <strong>{me.user.full_name}</strong>
            <span className="muted small">{me.user.email}</span>
          </div>
          <NavLink to="/account/password" className="menu-item" role="menuitem" onClick={() => setOpen(false)}>
            <Icon name="key" size={18} /> Change password
          </NavLink>
          <button className="menu-item" role="menuitem" onClick={signOut}>
            <Icon name="logout" size={18} /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

export function Layout({ children }) {
  const { me, signOut } = useSession();
  const location = useLocation();
  const [drawer, setDrawer] = useState(false);
  const { data: feed } = useNotifications();
  const unreadMessages = feed?.unreadMessages ?? 0;
  const items = buildNav(me);
  const groups = [...new Set(items.map((i) => i.group))];

  useEffect(() => { setDrawer(false); }, [location.pathname]);

  return (
    <div className={`shell ${drawer ? 'drawer-open' : ''}`}>
      <aside className="sidebar no-print" aria-label="Main navigation">
        <div className="sidebar-brand">
          <img className="brand-logo sidebar-logo" src="/ora-logo.png" alt="ORÄ" />
          <div className="brand-text">
            <div className="brand-name">ORA Lifestyle and Hospitality Ltd.</div>
            <div className="brand-tenant">Management portal</div>
          </div>
          <button className="icon-btn drawer-close" onClick={() => setDrawer(false)} aria-label="Close menu"><Icon name="close" /></button>
        </div>
        <nav className="sidebar-nav">
          <PublicLinks me={me} />
          {groups.map((g) => (
            <div className="nav-group" key={g}>
              <div className="nav-group-label">{g}</div>
              {items.filter((i) => i.group === g).map((i) => (
                <NavLink key={i.to} to={i.to} end={i.end}>
                  <Icon name={i.icon} size={19} />
                  <span>{i.label}</span>
                  {i.to === '/messages' && unreadMessages > 0 && (
                    <span className="nav-badge" aria-label={`${unreadMessages} unread conversation${unreadMessages === 1 ? '' : 's'}`}
                      title={`${unreadMessages} conversation${unreadMessages === 1 ? '' : 's'} with new messages`}>
                      {unreadMessages > 99 ? '99+' : unreadMessages}
                    </span>
                  )}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <button className="nav-like" onClick={signOut}><Icon name="logout" size={19} /><span>Sign out</span></button>
        </div>
      </aside>
      <div className="drawer-scrim no-print" onClick={() => setDrawer(false)} />
      <div className="main">
        <header className="topbar no-print">
          <button className="icon-btn menu-toggle" onClick={() => setDrawer(true)}
            aria-label={unreadMessages > 0 ? `Open menu, ${unreadMessages} unread conversation${unreadMessages === 1 ? '' : 's'}` : 'Open menu'}>
            <Icon name="menu" />
            {unreadMessages > 0 && <span className="menu-dot" aria-hidden="true" />}
          </button>
          <div className="topbar-title">{titleFor(location.pathname, items)}</div>
          <div className="topbar-actions">
            <NotificationBell />
            <UserMenu me={me} signOut={signOut} />
          </div>
        </header>
        <main className="content">{children}</main>
        <footer className="app-foot no-print">
          <span>© {new Date().getFullYear()} ORA Lifestyle and Hospitality Ltd.</span>
          <span>Management portal</span>
        </footer>
      </div>
    </div>
  );
}
