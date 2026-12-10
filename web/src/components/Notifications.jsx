import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { formatDateTime } from './ui.jsx';
import { Icon } from './Icon.jsx';

// One shared feed for the bell and the dashboard notice board. It loads when the app opens, when the
// user moves to another page, when the tab comes back into view, and after the user reads an item.
// There is no timer: an open but unused tab makes no requests, so the server and database can sleep.
const MIN_GAP_MS = 60_000; // page changes within a minute reuse the last list; opening the bell always reloads
let feed = { unread: 0, unreadMessages: 0, items: [] };
let lastLoad = 0;
let inFlight = null;
const listeners = new Set();

async function loadFeed(force = false) {
  if (inFlight) return inFlight;
  if (!force && Date.now() - lastLoad < MIN_GAP_MS) return;
  lastLoad = Date.now();
  inFlight = (async () => {
    try {
      feed = await api.get('/api/notifications');
      listeners.forEach((fn) => fn(feed));
    } catch { /* keep the last list */ }
    finally { inFlight = null; }
  })();
  return inFlight;
}

/** Reload the shared feed now (for example after a conversation was read), skipping the one-minute reuse. */
export function refreshFeed() {
  return loadFeed(true);
}

/** Shared notification feed: unread count and latest items. */
export function useNotifications() {
  const [data, setData] = useState(feed);
  const location = useLocation();
  useEffect(() => {
    listeners.add(setData);
    const onVisible = () => { if (document.visibilityState === 'visible') loadFeed(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { listeners.delete(setData); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  useEffect(() => { loadFeed(); }, [location.pathname]);
  return { data, load: () => loadFeed(true) };
}

/** Top-bar bell: unread count with a drop-down list. */
export function NotificationBell() {
  const { data, load } = useNotifications();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const openItem = async (n) => {
    if (!n.read_at) await api.post(`/api/notifications/${n.id}/read`).catch(() => {});
    setOpen(false);
    load();
    if (n.link) navigate(n.link);
  };

  return (
    <div className="bell" ref={ref}>
      <button className="icon-btn bell-button" onClick={() => { if (!open) load(); setOpen(!open); }} aria-label={`Notifications, ${data.unread} unread`} aria-expanded={open}>
        <Icon name="bell" />
        {data.unread > 0 && <span className="bell-count">{data.unread > 99 ? '99+' : data.unread}</span>}
      </button>
      {open && (
        <div className="bell-panel">
          <div className="row spread bell-head">
            <strong>Notifications</strong>
            {data.unread > 0 && <button className="link small" onClick={async () => { await api.post('/api/notifications/read-all'); load(); }}>Mark all read</button>}
          </div>
          {data.items.length === 0 && <p className="muted small">Nothing yet.</p>}
          {data.items.map((n) => (
            <button key={n.id} className={`bell-item ${n.read_at ? '' : 'unread'}`} onClick={() => openItem(n)}>
              <strong>{n.title}</strong>
              {n.body && <span className="small">{n.body}</span>}
              <span className="muted small">{n.business_unit_name ? `${n.business_unit_name} · ` : ''}{formatDateTime(n.created_at)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
