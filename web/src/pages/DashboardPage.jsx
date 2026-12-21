import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useSession } from '../session.jsx';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { todayIn } from '../lib/time.js';
import { AccessPill, Badge, formatDateTime } from '../components/ui.jsx';
import { DATA_CLASS_LABELS, UNIT_TYPE_LABELS, hasAnyUnitPermission } from '../lib/permissions.js';
import { Icon } from '../components/Icon.jsx';
import { navItemsFor } from '../components/Layout.jsx';
import { useNotifications } from '../components/Notifications.jsx';

const CLASSES = ['OPS', 'FIN', 'CFG', 'SEN'];
const SHORT_CLASS = { OPS: 'Operations', FIN: 'Finance', CFG: 'Setup', SEN: 'Client data' };
const TZ = 'Africa/Lagos';
const naira = (n) => (n === null || n === undefined ? '—' : new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 0 }).format(n));

function greeting() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: TZ }).format(new Date()));
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

export function DashboardPage() {
  const { me } = useSession();
  const active = me.assignments.filter((a) => a.status === 'active');
  const pending = me.assignments.filter((a) => a.status === 'pending_approval');
  const hasFin = me.scope.some((u) => u.access.FIN) && hasAnyUnitPermission(me, 'accounting.read');
  const today = todayIn(TZ);
  const summary = useLoad(() => (hasFin ? api.get(`/api/reports/summary?from=${today}&to=${today}`) : Promise.resolve(null)), [today, hasFin]);
  const quick = navItemsFor(me).filter((i) => i.to !== '/').slice(0, 9);
  const dateLabel = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ }).format(new Date());

  return (
    <div className="dash">
      <section className="hero">
        <div className="hero-text">
          <p className="hero-kicker">{greeting()},</p>
          <h1>{me.user.full_name}</h1>
          <p className="hero-sub">{dateLabel} · {me.user.tenant_name}</p>
        </div>
        <HeroArt />
      </section>

      <StatCards summary={summary.data} me={me} active={active} />

      <div className="dash-grid two">
        <section className="panel">
          <div className="panel-head"><h2>Your business units</h2>{hasFin && <Link to="/reports" className="panel-link">View reports</Link>}</div>
          {me.scope.length === 0 ? (
            <p className="muted">Your roles do not give access to business data in any unit.</p>
          ) : (
            <div className="table-wrap">
              <table className="clean">
                <thead>
                  <tr><th>Business unit</th><th>Managed by</th>{CLASSES.map((c) => <th key={c} title={DATA_CLASS_LABELS[c]}>{SHORT_CLASS[c]}</th>)}</tr>
                </thead>
                <tbody>
                  {me.scope.map((s) => (
                    <tr key={s.business_unit_id}>
                      <td><strong>{s.name}</strong><div className="muted small">{UNIT_TYPE_LABELS[s.unit_type]}</div></td>
                      <td><Badge tone={s.management_model === 'partnership' ? 'accent' : 'neutral'}>{s.management_model === 'partnership' ? 'Partnership' : 'Owner'}</Badge></td>
                      {CLASSES.map((c) => <td key={c}><AccessPill level={s.access[c]} /></td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <NoticeBoard />
      </div>

      <div className="dash-grid three">
        <MiniCalendar />
        <section className="panel">
          <div className="panel-head"><h2>Quick access</h2></div>
          <div className="quick-grid">
            {quick.map((q, i) => (
              <Link key={q.to} to={q.to} className="quick-tile">
                <span className={`tile-icon tone-${(i % 6) + 1}`}><Icon name={q.icon} size={22} /></span>
                <span>{q.label}</span>
              </Link>
            ))}
          </div>
        </section>
        <OccupancyPanel summary={summary.data} active={active} pending={pending} />
      </div>
    </div>
  );
}

// The ORA building as architectural line-art (crown sign on the left pillar), a transparent WebP (588×480, about 62 KB).
const ORA_BUILDING = '/ora-building.webp';

function HeroArt() {
  return <img className="hero-art hero-photo" src={ORA_BUILDING} alt="" aria-hidden="true" width="588" height="480" decoding="async" />;
}

function StatCards({ summary, me, active }) {
  const cards = [];
  if (summary) {
    const t = summary.totals;
    const occ = summary.occupancy?.[0];
    const appts = (summary.appointments ?? []).reduce((s, a) => s + a.completed + a.upcoming, 0);
    cards.push({ icon: 'wallet', tone: 1, label: 'Revenue today', value: naira(t.net), foot: 'Net of refunds' });
    cards.push({ icon: 'cash', tone: 2, label: 'Takings', value: naira(t.takings), foot: 'Payments received' });
    cards.push({ icon: 'receipt', tone: 5, label: 'Owed on open bills', value: naira(t.openBills), foot: 'Still to collect' });
    if (occ) cards.push({ icon: 'bed', tone: 3, label: 'Rooms tonight', value: `${occ.nightsSold} / ${occ.rooms}`, foot: 'Occupied rooms' });
    if ((summary.appointments ?? []).length > 0) cards.push({ icon: 'sparkle', tone: 4, label: 'Appointments', value: String(appts), foot: 'Booked for today' });
  } else {
    cards.push({ icon: 'briefcase', tone: 1, label: 'Active roles', value: String(active.length), foot: 'Assigned to you' });
    cards.push({ icon: 'organisation', tone: 2, label: 'Business units', value: String(me.scope.length), foot: 'You can access' });
    cards.push({ icon: 'shield', tone: 3, label: 'Write access', value: String(me.scope.filter((s) => Object.values(s.access).includes('write')).length), foot: 'Units you can update' });
  }
  return (
    <div className="stat-cards">
      {cards.map((c) => (
        <div className="stat-card" key={c.label}>
          <div className="stat-top">
            <span className={`tile-icon tone-${c.tone}`}><Icon name={c.icon} size={22} /></span>
            <span className="stat-label">{c.label}</span>
          </div>
          <div className="stat-value">{c.value}</div>
          <div className={`stat-foot tone-text-${c.tone}`}>{c.foot}</div>
        </div>
      ))}
    </div>
  );
}

function NoticeBoard() {
  const { data, load } = useNotifications();
  const navigate = useNavigate();
  const items = data.items.slice(0, 4);
  const open = async (n) => {
    if (!n.read_at) await api.post(`/api/notifications/${n.id}/read`).catch(() => {});
    load();
    if (n.link) navigate(n.link);
  };
  return (
    <section className="panel">
      <div className="panel-head"><h2>Notice board</h2>{data.unread > 0 && <span className="badge badge-accent">{data.unread} unread</span>}</div>
      {items.length === 0 && <div className="empty"><Icon name="bell" size={28} /><p className="muted small">No notices yet. Approvals, bookings and alerts will show here.</p></div>}
      <ul className="notice-list">
        {items.map((n) => (
          <li key={n.id}>
            <button className={`notice-row ${n.read_at ? '' : 'unread'}`} onClick={() => open(n)}>
              <span className="tile-icon tone-1 sm"><Icon name="bell" size={18} /></span>
              <span className="notice-body">
                <strong>{n.title}</strong>
                {n.body && <span className="muted small">{n.body}</span>}
                <span className="notice-date">{formatDateTime(n.created_at)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MiniCalendar() {
  const todayStr = todayIn(TZ);
  const [ty, tm, td] = todayStr.split('-').map(Number);
  const [view, setView] = useState({ y: ty, m: tm - 1 });
  const weeks = useMemo(() => {
    const first = new Date(Date.UTC(view.y, view.m, 1));
    const startDow = (first.getUTCDay() + 6) % 7; // Monday first
    const days = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
    const prevDays = new Date(Date.UTC(view.y, view.m, 0)).getUTCDate();
    const cells = [];
    for (let i = 0; i < startDow; i++) cells.push({ d: prevDays - startDow + 1 + i, out: true });
    for (let d = 1; d <= days; d++) cells.push({ d, out: false });
    while (cells.length % 7) cells.push({ d: cells.length - startDow - days + 1, out: true });
    const rows = [];
    for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
    return rows;
  }, [view]);
  const monthName = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(view.y, view.m, 1)));
  const step = (n) => setView((v) => { const d = new Date(Date.UTC(v.y, v.m + n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() }; });
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Calendar</h2>
        <div className="row">
          <button className="icon-btn sm" onClick={() => step(-1)} aria-label="Previous month"><Icon name="chevronLeft" size={16} /></button>
          <button className="icon-btn sm" onClick={() => step(1)} aria-label="Next month"><Icon name="chevronRight" size={16} /></button>
        </div>
      </div>
      <div className="cal-month">{monthName}</div>
      <table className="cal">
        <thead><tr>{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <th key={d}>{d}</th>)}</tr></thead>
        <tbody>
          {weeks.map((w, i) => (
            <tr key={i}>
              {w.map((c, j) => {
                const isToday = !c.out && view.y === ty && view.m === tm - 1 && c.d === td;
                return <td key={j} className={`${c.out ? 'out' : ''} ${j === 6 && !c.out ? 'sun' : ''}`}><span className={isToday ? 'today' : ''}>{c.d}</span></td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Donut({ segments, center, caption }) {
  const r = 52, c = 2 * Math.PI * r;
  let offset = 0;
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  return (
    <svg viewBox="0 0 140 140" className="donut" role="img" aria-label={caption}>
      <circle cx="70" cy="70" r={r} fill="none" stroke="var(--track)" strokeWidth="16" />
      {segments.map((s) => {
        const len = (s.value / total) * c;
        const el = <circle key={s.label} cx="70" cy="70" r={r} fill="none" stroke={s.color} strokeWidth="16" strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} transform="rotate(-90 70 70)" />;
        offset += len;
        return el;
      })}
      <text x="70" y="68" textAnchor="middle" className="donut-value">{center}</text>
      <text x="70" y="86" textAnchor="middle" className="donut-caption">{caption}</text>
    </svg>
  );
}

function OccupancyPanel({ summary, active, pending }) {
  const occ = summary?.occupancy?.[0];
  if (occ && occ.rooms > 0) {
    const free = Math.max(occ.rooms - occ.nightsSold, 0);
    const pct = Math.round((occ.nightsSold / occ.rooms) * 100);
    const segs = [
      { label: 'Occupied', value: occ.nightsSold, color: 'var(--c-blue)' },
      { label: 'Available', value: free, color: 'var(--c-green)' },
    ];
    return (
      <section className="panel">
        <div className="panel-head"><h2>Occupancy tonight</h2><Link to="/front-desk" className="panel-link">Front desk</Link></div>
        <div className="donut-wrap">
          <Donut segments={segs.filter((s) => s.value > 0)} center={`${pct}%`} caption="Occupied" />
          <ul className="donut-legend">
            {segs.map((s) => <li key={s.label}><span className="dot" style={{ background: s.color }} />{s.label}<strong>{s.value}</strong></li>)}
          </ul>
        </div>
      </section>
    );
  }
  return (
    <section className="panel">
      <div className="panel-head"><h2>Your roles</h2></div>
      {active.length === 0 && <p className="muted">You have no active roles yet.</p>}
      <ul className="role-list">
        {active.map((a) => (
          <li key={a.id}>
            <span className="tile-icon tone-3 sm"><Icon name="briefcase" size={18} /></span>
            <span><strong>{a.role_name}</strong><span className="muted small">{a.business_unit_name ?? 'All units (partnership units read-only)'}</span></span>
          </li>
        ))}
      </ul>
      {pending.length > 0 && <p className="muted small">Waiting for partner approval: {pending.map((a) => `${a.role_name} (${a.business_unit_name})`).join(', ')}</p>}
    </section>
  );
}
