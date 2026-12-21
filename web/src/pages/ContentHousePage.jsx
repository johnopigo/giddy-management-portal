import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { useSession } from '../session.jsx';
import { Badge, ErrorNote, PageHeader, formatDateTime } from '../components/ui.jsx';
import { Tabs, UnitPicker, formatMoney, formatQty, useSelectedUnit } from '../components/UnitPicker.jsx';
import { GuestPicker } from '../components/GuestPicker.jsx';
import { Icon } from '../components/Icon.jsx';
import { addDays, hmToMinutes, localDate, localTime, longDate, todayIn, zonedIso } from '../lib/time.js';
import { saleTotals } from '../lib/contentHouse.js';

// ORÄ Content Haus: the sales point (dashboard, new sale, sales, refunds, daily report) and the
// managers' pricelist. Every rule is enforced again by the API and the database.

export const TZ = 'Africa/Lagos';
export const SALE_STATUS = { open: ['Balance due', 'warn'], paid: ['Paid', 'good'], cancelled: ['Cancelled', 'bad'] };
export const REFUND_STATUS = { pending: ['Waiting for approval', 'warn'], approved: ['Approved', 'good'], rejected: ['Rejected', 'bad'] };
export const METHOD = { cash: 'Cash', card: 'Card', transfer: 'Bank transfer' };
export const CHANNEL = { desk: '', bank_pos: ' (bank POS)', paystack: ' (Paystack)' };
const naira = (n) => formatMoney(n).replace('NGN', '₦').replace(/\.00$/, '');

export function useContentHouseUnits() {
  const { me } = useSession();
  return me.scope.filter((s) => s.unit_type === 'content_studio' && (s.access.FIN || s.access.CFG));
}

export function ContentHousePage() {
  const units = useContentHouseUnits();
  const [unitId, setUnitId] = useSelectedUnit(units, 'contentHouse.unit');
  const [params, setParams] = useSearchParams();
  const rights = useLoad(() => (unitId ? api.get(`/api/content-house/${unitId}/rights`) : Promise.resolve(null)), [unitId]);
  const r = rights.data;
  const tabs = r ? [
    ...(r.can_see_sales ? [['dashboard', 'Sales point']] : []),
    ...(r.can_sell ? [['new', 'New sale']] : []),
    ...(r.can_see_sales ? [['sales', 'Sales'], ['refunds', 'Refunds'], ['report', 'Daily report']] : []),
    ['pricelist', 'Pricelist'],
  ] : [];
  const tab = tabs.some(([k]) => k === params.get('tab')) ? params.get('tab') : tabs[0]?.[0];
  const go = (t, extra = {}) => setParams({ tab: t, ...extra });

  if (units.length === 0) return <><PageHeader title="Content Haus" /><div className="card muted">You have no access to the Content Haus.</div></>;
  return (
    <>
      <PageHeader title="ORÄ Content Haus" subtitle="Sell sets by the session, packages and extras; take payment; give receipts. Online bookings appear here too."
        actions={<UnitPicker units={units} value={unitId} onChange={setUnitId} />} />
      <ErrorNote error={rights.error} />
      {r && <Tabs tabs={tabs} value={tab} onChange={(t) => go(t)} />}
      {r && tab === 'dashboard' && <Dashboard unitId={unitId} rights={r} go={go} />}
      {r && tab === 'new' && <NewSale unitId={unitId} rights={r} params={params} />}
      {r && tab === 'sales' && <SalesList unitId={unitId} />}
      {r && tab === 'refunds' && <RefundsList unitId={unitId} rights={r} />}
      {r && tab === 'report' && <DailyReport unitId={unitId} />}
      {r && tab === 'pricelist' && <Pricelist unitId={unitId} />}
    </>
  );
}

// ------------------------------------------------------------------ dashboard
function StatCard({ icon, tone, label, value, foot }) {
  return (
    <div className="stat-card">
      <div className="stat-top"><span className={`tile-icon tone-${tone}`}><Icon name={icon} size={22} /></span><span className="stat-label">{label}</span></div>
      <div className="stat-value">{value}</div>
      <div className={`stat-foot tone-text-${tone}`}>{foot}</div>
    </div>
  );
}

function WeekChart({ week }) {
  const max = Math.max(1, ...week.map((w) => w.net));
  return (
    <div className="ch-bars" role="img" aria-label="Takings for the last seven days">
      {week.map((w) => (
        <div key={w.day} className="ch-bar-col" title={`${w.day}: ${naira(w.net)}`}>
          <span className="ch-bar-val">{w.net > 0 ? naira(w.net) : ''}</span>
          <div className="ch-bar" style={{ height: `${Math.max(2, (w.net / max) * 100)}%` }} />
          <span className="ch-bar-day">{new Date(`${w.day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })}</span>
        </div>
      ))}
    </div>
  );
}

function Dashboard({ unitId, rights, go }) {
  const [date, setDate] = useState(todayIn(TZ));
  const d = useLoad(() => api.get(`/api/content-house/${unitId}/dashboard?date=${date}`), [unitId, date]);
  const recent = useLoad(() => api.get(`/api/content-house/${unitId}/sales?date=${date}`), [unitId, date]);
  const x = d.data;
  return (
    <div className="dash">
      <div className="row spread">
        <label className="inline-label">Day <input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <div className="row">
          {rights.can_sell && <button className="primary" onClick={() => go('new')}><Icon name="sparkle" size={16} /> New sale</button>}
        </div>
      </div>
      <ErrorNote error={d.error} />
      {x && (
        <div className="stat-cards">
          <StatCard icon="sales" tone="1" label="Sales" value={naira(x.sold)} foot={`${x.sales} sale${x.sales === 1 ? '' : 's'} · ${x.customers} customer${x.customers === 1 ? '' : 's'}${x.discounts > 0 ? ` · ${naira(x.discounts)} package discounts` : ''}`} />
          <StatCard icon="cash" tone="2" label="Collected" value={naira(x.collected - x.refunded)} foot={x.refunded > 0 ? `After ${naira(x.refunded)} refunded` : 'Cash, transfer, POS and Paystack'} />
          <StatCard icon="receipt" tone="5" label="Owed on open sales" value={naira(x.owed)} foot={`${x.openSales} open sale${x.openSales === 1 ? '' : 's'}`} />
          <StatCard icon="clock" tone="3" label="Hours booked" value={x.bookedHours} foot={`${x.bookings} background booking${x.bookings === 1 ? '' : 's'}`} />
          <StatCard icon="alert" tone="4" label="Refunds to approve" value={x.pendingRefunds} foot={x.pendingRefunds > 0 ? 'Waiting for a manager or supervisor' : 'None waiting'} />
        </div>
      )}
      <div className="ch-grid">
        <section className="card">
          <div className="row spread"><h2>Takings, last 7 days</h2><span className="muted small">Payments less refunds</span></div>
          {x && <WeekChart week={x.week} />}
        </section>
        <section className="card">
          <h2>Quick access</h2>
          <div className="quick-grid">
            {rights.can_sell && <button className="quick-tile as-button" onClick={() => go('new')}><span className="tile-icon tone-1"><Icon name="sparkle" /></span>New sale</button>}
            <button className="quick-tile as-button" onClick={() => go('sales')}><span className="tile-icon tone-2"><Icon name="receipt" /></span>Sales</button>
            <button className="quick-tile as-button" onClick={() => go('refunds')}><span className="tile-icon tone-5"><Icon name="wallet" /></span>Refunds</button>
            <button className="quick-tile as-button" onClick={() => go('report')}><span className="tile-icon tone-3"><Icon name="reports" /></span>Daily report</button>
            <button className="quick-tile as-button" onClick={() => go('pricelist')}><span className="tile-icon tone-4"><Icon name="catalogue" /></span>Pricelist</button>
            <Link className="quick-tile" to="/appointments"><span className="tile-icon tone-6"><Icon name="calendar" /></span>Appointments</Link>
          </div>
        </section>
      </div>
      <Board unitId={unitId} date={date} onPick={rights.can_sell ? (serviceId, hhmm) => go('new', { date, start: hhmm, bg: serviceId }) : null} />
      <section className="card">
        <h2>Sales on {longDate(date)}</h2>
        <SalesTable unitId={unitId} rows={recent.data} empty="No sales on this day yet." />
      </section>
    </div>
  );
}

/** Backgrounds × hours for a day: booked, blocked or free (tap a free hour to sell it). */
function Board({ unitId, date, onPick, selected = [], start, hours }) {
  const b = useLoad(() => api.get(`/api/content-house/${unitId}/board?date=${date}`), [unitId, date]);
  if (!b.data) return <ErrorNote error={b.error} />;
  const tz = b.data.timeZone ?? TZ;
  // Rows run over the opening hours (9am to 6pm by default), widened for any booking outside them.
  const hrs = b.data.backgrounds.flatMap((x) => x.hours);
  const booked = b.data.backgrounds.flatMap((x) => x.bookings).filter((x) => localDate(x.from, tz) === date);
  const opens = Math.min(...(hrs.length ? hrs.map((h) => hmToMinutes(h.opens)) : [9 * 60]),
    ...booked.map((x) => Math.floor(hmToMinutes(localTime(x.from, tz)) / 60) * 60));
  const closes = Math.max(...(hrs.length ? hrs.map((h) => hmToMinutes(h.closes)) : [18 * 60]),
    ...booked.map((x) => (localDate(x.to, tz) === date ? Math.ceil(hmToMinutes(localTime(x.to, tz)) / 60) * 60 : 24 * 60)));
  const slots = [];
  for (let m = opens; m < closes; m += 60) slots.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  const now = Date.now();
  const cell = (bg, hhmm) => {
    const from = new Date(zonedIso(date, hhmm, tz)).getTime();
    const to = from + 3600_000;
    const booking = bg.bookings.find((x) => new Date(x.from).getTime() < to && new Date(x.to).getTime() > from);
    if (booking) return { kind: 'booked', booking };
    if (bg.blocks.some((x) => new Date(x.from).getTime() < to && new Date(x.to).getTime() > from)) return { kind: 'blocked' };
    const m = hmToMinutes(hhmm);
    if (!bg.hours.some((h) => hmToMinutes(h.opens) <= m && m + 60 <= hmToMinutes(h.closes))) return { kind: 'closed' };
    if (to <= now) return { kind: 'past' };
    return { kind: 'free' };
  };
  const chosen = (bg, hhmm) => selected.includes(bg.service_id) && start
    && hmToMinutes(hhmm) >= hmToMinutes(start) && hmToMinutes(hhmm) < hmToMinutes(start) + hours * 60;
  return (
    <section className="card">
      <div className="row spread">
        <h2>Backgrounds on {longDate(date)}</h2>
        <div className="ch-legend small"><span className="ch-dot free" />Free<span className="ch-dot booked" />Booked<span className="ch-dot mine" />This sale</div>
      </div>
      <div className="table-wrap">
        <table className="ch-board">
          <thead><tr><th>Background</th>{slots.map((s) => <th key={s} className="num">{s}</th>)}</tr></thead>
          <tbody>
            {b.data.backgrounds.map((bg) => (
              <tr key={bg.service_id}>
                <td><strong>{bg.name}</strong><div className="muted small">{naira(bg.price)}/hr</div></td>
                {slots.map((s) => {
                  const c = cell(bg, s);
                  const mine = chosen(bg, s);
                  const label = c.kind === 'booked' ? `${c.booking.customer}${c.booking.saleNumber ? ` · ${c.booking.saleNumber}` : ''}` : c.kind;
                  return (
                    <td key={s} className={`ch-cell ${c.kind} ${mine ? 'mine' : ''}`} title={`${bg.name} ${s}: ${label}`}>
                      {c.kind === 'free' && onPick ? <button className="ch-free" onClick={() => onPick(bg.service_id, s)} aria-label={`Sell ${bg.name} at ${s}`} /> : null}
                      {c.kind === 'booked' && <span className="ch-who">{c.booking.customer.split(' ')[0]}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">Times in {tz === TZ ? 'Yenagoa (WAT)' : tz}. {localTime(Date.now(), tz)} now.</p>
    </section>
  );
}

// ------------------------------------------------------------------ new sale
function NewSale({ unitId, rights, params }) {
  const navigate = useNavigate();
  const p = useLoad(() => api.get(`/api/content-house/${unitId}/pricelist`), [unitId]);
  const [customer, setCustomer] = useState(null);
  const [date, setDate] = useState(params.get('date') ?? todayIn(TZ));
  const [start, setStart] = useState(params.get('start') ?? '');
  const [hours, setHours] = useState(1);
  const [chosen, setChosen] = useState(params.get('bg') ? [params.get('bg')] : []);
  const [usePackage, setUsePackage] = useState(true);
  const [qty, setQty] = useState({});
  const [source, setSource] = useState('walk_in');
  const [notes, setNotes] = useState('');
  const [payWith, setPayWith] = useState('cash');
  const [payAmount, setPayAmount] = useState('');
  const [payRef, setPayRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const pl = p.data;
  const backgrounds = pl?.backgrounds.filter((b) => b.is_active) ?? [];
  const extras = pl?.extras.filter((x) => x.is_active) ?? [];
  const pkg = pl?.packages.filter((x) => x.is_active).sort((a, b) => b.min_backgrounds - a.min_backgrounds)
    .find((x) => chosen.length >= x.min_backgrounds);
  const fullHouse = backgrounds.some(b => b.code === 'FULLHOUSE' && chosen.includes(b.service_id));
  const applied = !fullHouse && usePackage && pkg ? pkg : null;
  const totals = useMemo(() => saleTotals({
    backgrounds: backgrounds.filter((b) => chosen.includes(b.service_id)).map((b) => ({ name: b.name, price: Number(b.price), hours })),
    extras: extras.filter((x) => qty[x.id] > 0).map((x) => ({ name: x.name, price: Number(x.price), qty: qty[x.id] })),
    discountPct: fullHouse ? 10 : applied ? Number(applied.discount_pct) : 0, vatPct: pl?.settings.vatPct ?? 0,
  }), [backgrounds, extras, chosen, hours, qty, applied, pl, fullHouse]);

  useEffect(() => { setPayAmount(totals.total ? String(totals.total) : ''); }, [totals.total]);

  const startOptions = [];
  for (let m = 8 * 60; m <= 21 * 60; m += 30) startOptions.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  if (date === todayIn(TZ)) startOptions.unshift('now');

  const toggle = (id) => setChosen((c) => c.includes(id) ? c.filter(x => x !== id) : [...c,id]);
  const setExtra = (id, n) => setQty((q) => ({ ...q, [id]: Math.max(0, n) }));

  const startsAt = () => {
    if (start === 'now') {
      const d = new Date(Math.ceil(Date.now() / 300_000) * 300_000);
      return d.toISOString();
    }
    return zonedIso(date, start, TZ);
  };

  const submit = async () => {
    setError(null);
    if (!customer) return setError(new Error('Choose the customer first.'));
    if (chosen.length && !start) return setError(new Error('Choose the start time.'));
    const amount = Number(payAmount || 0);
    const payments = ['cash', 'transfer', 'bank_pos'].includes(payWith) && amount > 0
      ? [{ method: payWith === 'bank_pos' ? 'card' : payWith, channel: payWith === 'bank_pos' ? 'bank_pos' : 'desk', amount, reference: payRef || null }]
      : [];
    setBusy(true);
    try {
      const at = chosen.length ? startsAt() : null;
      const res = await api.post(`/api/content-house/${unitId}/sales`, {
        customerId: customer.id, packageId: applied?.id ?? null, source, notes: notes || null,
        backgrounds: chosen.map((serviceId) => ({ serviceId, startsAt: at, hours })),
        extras: extras.filter((x) => qty[x.id] > 0).map((x) => ({ extraId: x.id, qty: qty[x.id] })),
        payments,
      });
      navigate(`/content-house/${unitId}/sales/${res.id}${payWith === 'paystack' ? `?paystack=${amount || ''}` : ''}`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!pl) return <ErrorNote error={p.error} />;
  return (
    <div className="ch-sale">
      <div className="ch-sale-main">
        <section className="card">
          <h2><span className="step">1</span> Customer</h2>
          <GuestPicker guest={customer} onChange={setCustomer} />
          <div className="row wrap">
            <label>How they booked
              <select value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="walk_in">Walk-in</option><option value="phone">Phone / WhatsApp</option><option value="direct">Instagram / other</option>
              </select>
            </label>
          </div>
        </section>

        <section className="card">
          <h2><span className="step">2</span> Backgrounds and hours</h2>
          <div className="row wrap">
            <label>Day <input type="date" value={date} min={todayIn(TZ)} onChange={(e) => { setDate(e.target.value); if (start === 'now') setStart(''); }} /></label>
            <label>Start
              <select value={start} onChange={(e) => setStart(e.target.value)}>
                <option value="">Choose…</option>
                {startOptions.map((s) => <option key={s} value={s}>{s === 'now' ? 'Now' : s}</option>)}
              </select>
            </label>
            <label>Hours
              <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => <option key={h} value={h}>{h}</option>)}
              </select>
            </label>
          </div>
          <div className="ch-bg-grid">
            {backgrounds.map((b) => (
              <button key={b.service_id} className={`ch-bg ${chosen.includes(b.service_id) ? 'on' : ''}`} onClick={() => toggle(b.service_id)} disabled={!chosen.includes(b.service_id) && (fullHouse || (b.code === 'FULLHOUSE' && chosen.length > 0))} aria-pressed={chosen.includes(b.service_id)}>
                <span className="ch-bg-name">{b.name}</span>
                <span className="ch-bg-price">{b.code === 'FULLHOUSE' ? <><del>{naira(b.price)}</del> {naira(Number(b.price)*0.9)}</> : naira(b.price)}<span className="muted small"> /hr</span></span>
                {!b.price_confirmed && <Badge tone="warn">Placeholder price</Badge>}
                {chosen.includes(b.service_id) && <span className="ch-check"><Icon name="check" size={16} /></span>}
              </button>
            ))}
          </div>
          {pkg && (
            <label className="check">
              <input type="checkbox" checked={usePackage} onChange={(e) => setUsePackage(e.target.checked)} />
              {pkg.name}: {Number(pkg.discount_pct)}% off the backgrounds. All {chosen.length} are held for the same hours, so the customer can move between them.
            </label>
          )}
          {!pkg && chosen.length === 1 && <p className="muted small">Pick a second background to offer the multi-background package.</p>}
          <Board unitId={unitId} date={date} selected={chosen} start={start === 'now' ? localTime(Date.now(), TZ) : start} hours={hours}
            onPick={(serviceId, hhmm) => { setStart(hhmm); setChosen((c) => (c.includes(serviceId) ? c : [...c, serviceId])); }} />
        </section>

        <section className="card">
          <h2><span className="step">3</span> Extras</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Extra</th><th className="num">Price</th><th className="num">Quantity</th></tr></thead>
              <tbody>
                {extras.map((x) => (
                  <tr key={x.id}>
                    <td>{x.name} {x.is_test && <Badge tone="bad">Test item</Badge>} {!x.price_confirmed && <Badge tone="warn">Placeholder</Badge>}
                      <div className="muted small">{x.description}</div></td>
                    <td className="num">{naira(x.price)}{x.per_hour ? '/hr' : ''}</td>
                    <td className="num">
                      <div className="stepper">
                        <button className="secondary small-btn" onClick={() => setExtra(x.id, (qty[x.id] ?? 0) - 1)} aria-label={`Less ${x.name}`}>−</button>
                        <span>{qty[x.id] ?? 0}</span>
                        <button className="secondary small-btn" onClick={() => setExtra(x.id, (qty[x.id] ?? 0) + (x.per_hour && !qty[x.id] ? hours : 1))} aria-label={`More ${x.name}`}>+</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <label>Notes for the team <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" /></label>
        </section>
      </div>

      <aside className="ch-sale-side">
        <section className="card ch-summary">
          <h2>Summary</h2>
          {customer ? <p><strong>{customer.full_name}</strong> <span className="muted small">{customer.phone}</span></p> : <p className="muted">No customer yet</p>}
          {chosen.length > 0 && <p className="small muted">{longDate(date)} · {start === 'now' ? 'now' : start || 'time?'} · {hours} h</p>}
          <div className="totals">
            {totals.lines.map((l, i) => <div key={i}><span>{l.label}</span><span>{naira(l.amount)}</span></div>)}
            {totals.lines.length === 0 && <div className="muted small">Pick backgrounds or extras.</div>}
            {totals.discount > 0 && <div className="good-text"><span>{fullHouse ? 'Full House −10%' : `${applied.name} −${Number(applied.discount_pct)}%`}</span><span>−{naira(totals.discount)}</span></div>}
            {totals.vat > 0 && <div><span>VAT {pl.settings.vatPct}%</span><span>{naira(totals.vat)}</span></div>}
            <div className="grand"><span>Total</span><span>{naira(totals.total)}</span></div>
          </div>
          <h3>Payment</h3>
          <div className="pay-methods">
            {[['cash', 'Cash', 'cash'], ['transfer', 'Transfer', 'books'], ['bank_pos', 'Bank POS', 'till'], ['paystack', 'Paystack QR', 'wallet'], ['later', 'Pay later', 'clock']].map(([k, l, icon]) => (
              <button key={k} className={`pay-method ${payWith === k ? 'on' : ''}`} onClick={() => setPayWith(k)} aria-pressed={payWith === k}>
                <Icon name={icon} size={18} />{l}
              </button>
            ))}
          </div>
          {payWith !== 'later' && (
            <label>Amount now (full or a deposit)
              <input type="number" min="0" step="100" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
            </label>
          )}
          {['transfer', 'bank_pos'].includes(payWith) && (
            <label>{payWith === 'bank_pos' ? 'POS slip reference (required)' : 'Transfer reference'}
              <input value={payRef} onChange={(e) => setPayRef(e.target.value)} />
            </label>
          )}
          {payWith === 'paystack' && <p className="muted small">After saving, a Paystack QR code and link appear for the customer to pay by card, transfer or USSD on their phone.</p>}
          {rights.gateway === 'none' && payWith === 'paystack' && <p className="error small">Paystack is not set up on the server yet.</p>}
          <ErrorNote error={error} />
          <button className="primary full-btn" disabled={busy || !customer || totals.total <= 0} onClick={submit}>
            {busy ? 'Saving…' : `Complete sale · ${naira(totals.total)}`}
          </button>
        </section>
      </aside>
    </div>
  );
}

// ------------------------------------------------------------------ sales and refunds
export function SalesTable({ unitId, rows, empty }) {
  if (!rows) return null;
  if (rows.length === 0) return <p className="muted">{empty}</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Sale</th><th>Time</th><th>Customer</th><th>Backgrounds</th><th className="num">Total</th><th className="num">Paid</th><th className="num">Due</th><th>Status</th></tr></thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <td><Link to={`/content-house/${unitId}/sales/${s.id}`}><strong>{s.sale_number}</strong></Link>{s.package_name && <div className="muted small">{s.package_name}</div>}</td>
              <td className="small">{formatDateTime(s.created_at)}</td>
              <td>{s.customer_name}<div className="muted small">{s.customer_phone}</div></td>
              <td className="small">{s.backgrounds ?? <span className="muted">Extras only</span>}</td>
              <td className="num">{naira(s.total)}</td>
              <td className="num">{naira(Number(s.paid) - Number(s.refunded))}</td>
              <td className="num">{s.status === 'open' ? naira(s.balance_due) : '—'}</td>
              <td><Badge tone={SALE_STATUS[s.status][1]}>{SALE_STATUS[s.status][0]}</Badge>{s.refund_pending && <> <Badge tone="warn">Refund pending</Badge></>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SalesList({ unitId }) {
  const [date, setDate] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const list = useLoad(() => api.get(`/api/content-house/${unitId}/sales?${new URLSearchParams({ ...(date && { date }), ...(q.trim() && { q: q.trim() }), ...(status && { status }) })}`), [unitId, date, q, status]);
  return (
    <section className="card">
      <div className="row wrap">
        <label className="grow">Search <input placeholder="Sale number, customer or phone" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <label>Day <input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label>Status
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option><option value="open">Balance due</option><option value="paid">Paid</option><option value="cancelled">Cancelled</option>
          </select>
        </label>
      </div>
      <ErrorNote error={list.error} />
      <SalesTable unitId={unitId} rows={list.data} empty="No sales match." />
    </section>
  );
}

export function RefundDecision({ unitId, refund, rights, onDone, meId }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const decide = async (approve) => {
    setError(null);
    try {
      await api.post(`/api/content-house/${unitId}/refunds/${refund.id}/decide`, { approve, note: note || null });
      onDone();
    } catch (err) { setError(err); }
  };
  const own = refund.requested_by === meId && !rights.is_owner;
  if (!rights.can_approve_refunds || own) {
    return <span className="muted small">{own ? 'Another manager or supervisor approves your request.' : 'Waiting for a manager or supervisor.'}</span>;
  }
  const over = Number(refund.pct_of_paid) > 50 && !rights.is_owner;
  return (
    <div className="refund-decide">
      {over && <p className="small warn-text">This takes refunds on the sale to {Number(refund.pct_of_paid)}% of what was paid: above 50% only the System Owner can approve.</p>}
      <div className="row wrap">
        <input className="grow" placeholder="Note (required to reject)" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="primary small-btn" disabled={over} onClick={() => decide(true)}>Approve and pay out</button>
        <button className="danger small-btn" disabled={!note.trim()} onClick={() => decide(false)}>Reject</button>
      </div>
      <ErrorNote error={error} />
    </div>
  );
}

function RefundsList({ unitId, rights }) {
  const { me } = useSession();
  const list = useLoad(() => api.get(`/api/content-house/${unitId}/refunds`), [unitId]);
  return (
    <section className="card">
      <div className="row spread">
        <h2>Refunds</h2>
        <span className="muted small">Managers and supervisors approve up to 50% of what the customer paid; above that, the System Owner.</span>
      </div>
      <ErrorNote error={list.error} />
      {list.data?.length === 0 && <p className="muted">No refunds yet.</p>}
      {list.data?.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Sale</th><th>Requested</th><th className="num">Amount</th><th>Reason</th><th>Status</th><th>Decision</th></tr></thead>
            <tbody>
              {list.data.map((r) => (
                <tr key={r.id}>
                  <td><Link to={`/content-house/${unitId}/sales/${r.sale_id}`}>{r.sale_number}</Link><div className="muted small">{r.customer_name}</div></td>
                  <td className="small">{r.requested_by_name}<div className="muted">{formatDateTime(r.requested_at)}</div></td>
                  <td className="num">{naira(r.amount)}<div className="muted small">{METHOD[r.method]} · {Number(r.pct_of_paid ?? 0)}% of paid</div></td>
                  <td className="small">{r.reason}{r.release_bookings && <div><Badge tone="neutral">Releases the bookings</Badge></div>}</td>
                  <td><Badge tone={REFUND_STATUS[r.status][1]}>{REFUND_STATUS[r.status][0]}</Badge></td>
                  <td className="small">
                    {r.status === 'pending'
                      ? <RefundDecision unitId={unitId} refund={r} rights={rights} onDone={list.reload} meId={me.user.id} />
                      : <>{r.decided_by_name} · {formatDateTime(r.decided_at)}{r.decision_note && <div className="muted">{r.decision_note}</div>}</>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ daily report
function DailyReport({ unitId }) {
  const [date, setDate] = useState(todayIn(TZ));
  const r = useLoad(() => api.get(`/api/content-house/${unitId}/report?date=${date}`), [unitId, date]);
  const x = r.data;
  return (
    <>
      <div className="row no-print">
        <button className="secondary small-btn" onClick={() => setDate(addDays(date, -1))} aria-label="Previous day"><Icon name="chevronLeft" size={16} /></button>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <button className="secondary small-btn" onClick={() => setDate(addDays(date, 1))} aria-label="Next day"><Icon name="chevronRight" size={16} /></button>
        <button className="primary" onClick={() => window.print()}>Print report</button>
      </div>
      <ErrorNote error={r.error} />
      {x && (
        <div className="report-print">
          <h2 className="print-only">ORÄ Content Haus · daily sales report · {longDate(date)}</h2>
          <div className="stat-cards">
            <StatCard icon="sales" tone="1" label="Sold (after discounts)" value={naira(x.totals.sold)} foot={`${x.totals.sales} sales · ${x.totals.cancelled} cancelled`} />
            <StatCard icon="sparkle" tone="2" label="Package discounts" value={naira(x.totals.discounts)} foot={`List value ${naira(x.totals.list_value)}`} />
            <StatCard icon="cash" tone="6" label="Collected" value={naira(x.totals.collected)} foot="All methods" />
            <StatCard icon="wallet" tone="5" label="Refunded" value={naira(x.totals.refunded)} foot={`Net takings ${naira(x.totals.net)}`} />
          </div>
          <div className="ch-grid">
            <section className="card">
              <h2>Takings by method</h2>
              <table>
                <thead><tr><th>Method</th><th className="num">Count</th><th className="num">Amount</th></tr></thead>
                <tbody>
                  {x.byMethod.map((m, i) => (
                    <tr key={i}><td>{m.entry_type === 'refund' ? 'Refund · ' : ''}{METHOD[m.method]}{CHANNEL[m.channel]}</td><td className="num">{m.n}</td>
                      <td className="num">{m.entry_type === 'refund' ? '−' : ''}{naira(m.amount)}</td></tr>
                  ))}
                  {x.byMethod.length === 0 && <tr><td colSpan={3} className="muted">No money taken.</td></tr>}
                </tbody>
              </table>
            </section>
            <section className="card">
              <h2>Cash-up by staff</h2>
              <table>
                <thead><tr><th>Staff</th><th className="num">Cash</th><th className="num">Card</th><th className="num">Transfer</th><th className="num">Refunds</th></tr></thead>
                <tbody>
                  {x.byStaff.map((s) => <tr key={s.staff}><td>{s.staff}</td><td className="num">{naira(s.cash)}</td><td className="num">{naira(s.card)}</td><td className="num">{naira(s.transfer)}</td><td className="num">{naira(s.refunds)}</td></tr>)}
                  {x.byStaff.length === 0 && <tr><td colSpan={5} className="muted">Nothing yet.</td></tr>}
                </tbody>
              </table>
            </section>
            <section className="card">
              <h2>Backgrounds sold</h2>
              <table>
                <thead><tr><th>Background</th><th className="num">Bookings</th><th className="num">Hours</th><th className="num">List value</th></tr></thead>
                <tbody>
                  {x.byBackground.map((b) => <tr key={b.name}><td>{b.name}</td><td className="num">{b.bookings}</td><td className="num">{formatQty(b.hours)}</td><td className="num">{naira(b.amount)}</td></tr>)}
                  {x.byBackground.length === 0 && <tr><td colSpan={4} className="muted">None.</td></tr>}
                </tbody>
              </table>
            </section>
            <section className="card">
              <h2>Extras sold</h2>
              <table>
                <thead><tr><th>Extra</th><th className="num">Qty</th><th className="num">Amount</th></tr></thead>
                <tbody>
                  {x.byExtra.map((b) => <tr key={b.name}><td>{b.name}</td><td className="num">{formatQty(b.qty)}</td><td className="num">{naira(b.amount)}</td></tr>)}
                  {x.byExtra.length === 0 && <tr><td colSpan={3} className="muted">None.</td></tr>}
                </tbody>
              </table>
            </section>
          </div>
          {x.refunds.length > 0 && (
            <section className="card">
              <h2>Refunds</h2>
              <table>
                <thead><tr><th>Sale</th><th className="num">Amount</th><th>Reason</th><th>Asked by</th><th>Decided by</th><th>Status</th></tr></thead>
                <tbody>
                  {x.refunds.map((f, i) => <tr key={i}><td>{f.sale_number}</td><td className="num">{naira(f.amount)} <span className="muted small">({Number(f.pct_of_paid ?? 0)}%)</span></td><td>{f.reason}</td><td>{f.requested_by_name}</td><td>{f.decided_by_name ?? '—'}</td><td><Badge tone={REFUND_STATUS[f.status][1]}>{REFUND_STATUS[f.status][0]}</Badge></td></tr>)}
                </tbody>
              </table>
            </section>
          )}
          <section className="card">
            <h2>Sales</h2>
            <table>
              <thead><tr><th>Sale</th><th>Time</th><th>Customer</th><th className="num">Total</th><th className="num">Paid</th><th className="num">Due</th><th>Status</th></tr></thead>
              <tbody>
                {x.sales.map((s) => <tr key={s.id}><td><Link to={`/content-house/${unitId}/sales/${s.id}`}>{s.sale_number}</Link></td><td className="small">{formatDateTime(s.created_at)}</td><td>{s.customer_name}</td><td className="num">{naira(s.total)}</td><td className="num">{naira(s.paid)}</td><td className="num">{s.status === 'open' ? naira(s.balance_due) : '—'}</td><td><Badge tone={SALE_STATUS[s.status][1]}>{SALE_STATUS[s.status][0]}</Badge></td></tr>)}
                {x.sales.length === 0 && <tr><td colSpan={7} className="muted">No sales on this day.</td></tr>}
              </tbody>
            </table>
          </section>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ pricelist (managers)
function Field({ value, onSave, type = 'text', width, disabled, label }) {
  const [v, setV] = useState(value ?? '');
  useEffect(() => { setV(value ?? ''); }, [value]);
  const dirty = String(v) !== String(value ?? '');
  return (
    <input aria-label={label} className={dirty ? 'dirty' : ''} style={width ? { width } : undefined} type={type} value={v} disabled={disabled}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { if (dirty) onSave(type === 'number' ? Number(v) : v); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
  );
}

// The chat page for ads (/chat): the studio's WhatsApp number, one link per platform to put in the
// ads, and how many people tapped "Chat with us on WhatsApp" from each.
const CHAT_PLATFORMS = [
  ['tiktok', 'TikTok'], ['facebook', 'Facebook'], ['instagram', 'Instagram'], ['youtube', 'YouTube'],
  ['snapchat', 'Snapchat'], ['x', 'X (Twitter)'], ['google', 'Google'], ['whatsapp', 'WhatsApp status'],
  ['other', 'Other links'], ['direct', 'No platform in the link'],
];
function ChatAds({ unitId, settings, edit, save }) {
  const taps = useLoad(() => api.get(`/api/content-house/${unitId}/chat-taps?days=30`), [unitId]);
  const [copied, setCopied] = useState(null);
  const base = `${window.location.origin}/chat`;
  const linkFor = (key) => (key === 'direct' ? base : key === 'other' ? null : `${base}?from=${key}`);
  const copy = async (key) => {
    const href = linkFor(key);
    try { await navigator.clipboard.writeText(href); } catch { window.prompt('Copy this link', href); }
    setCopied(key);
    setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
  };
  const by = Object.fromEntries((taps.data?.sources ?? []).map((t) => [t.source, t]));
  const sum = (k) => (taps.data?.sources ?? []).reduce((n, t) => n + t[k], 0);
  return (
    <section className="card">
      <h2>WhatsApp chat page for ads</h2>
      <p className="muted small">
        Put these links in your TikTok, Facebook, Instagram and other ads. The page opens a WhatsApp chat with the number
        below, with a message that says which ad the customer saw. Agree the details on WhatsApp, then send the booking
        page link. Only the number of taps is counted: nothing about the customer is kept.
      </p>
      <div className="row wrap">
        <label>WhatsApp number
          <Field label="WhatsApp number" width="190px" value={settings.chatWhatsapp ?? ''} disabled={!edit}
            onSave={(chatWhatsapp) => save('/settings', { chatWhatsapp }, 'put')} />
        </label>
        <a className="button secondary small-btn" href={base} target="_blank" rel="noreferrer">Open the chat page <Icon name="external" size={14} /></a>
      </div>
      {!settings.chatWhatsapp && <div className="notice">No WhatsApp number yet: the page has no chat button until you add one.</div>}
      <ErrorNote error={taps.error} />
      <div className="table-wrap">
        <table>
          <thead><tr><th>Platform</th><th>Link for the ad</th><th className="num">Taps today</th><th className="num">Last 30 days</th><th className="num">All time</th></tr></thead>
          <tbody>
            {CHAT_PLATFORMS.map(([key, label]) => (
              <tr key={key}>
                <td>{label}</td>
                <td>{linkFor(key) ? (
                  <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                    <code className="small">{linkFor(key).replace(/^https?:\/\//, '')}</code>
                    <button type="button" className="secondary small-btn" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
                      onClick={() => copy(key)} aria-label={`Copy the ${label} link`}>
                      <Icon name={copied === key ? 'check' : 'copy'} size={14} /> {copied === key ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                ) : <span className="muted small">any other ?from=</span>}</td>
                <td className="num">{by[key]?.today ?? 0}</td>
                <td className="num">{by[key]?.recent ?? 0}</td>
                <td className="num">{by[key]?.total ?? 0}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th colSpan={2}>Total</th><th className="num">{sum('today')}</th><th className="num">{sum('recent')}</th><th className="num">{sum('total')}</th></tr></tfoot>
        </table>
      </div>
    </section>
  );
}

function Pricelist({ unitId }) {
  const p = useLoad(() => api.get(`/api/content-house/${unitId}/pricelist`), [unitId]);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(null);
  const [newBg, setNewBg] = useState({ code: '', name: '', price: '' });
  const [newExtra, setNewExtra] = useState({ code: '', name: '', price: '', perHour: false });
  const [newPkg, setNewPkg] = useState({ code: '', name: '', discountPct: '5', minBackgrounds: '2' });
  if (!p.data) return <ErrorNote error={p.error} />;
  const { backgrounds, extras, packages, settings, unit } = p.data;
  const edit = unit.can_edit;
  const save = async (url, body, method = 'patch') => {
    setError(null);
    try {
      await api[method](`/api/content-house/${unitId}${url}`, body);
      setSaved(new Date());
      p.reload();
      return true;
    } catch (err) { setError(err); return false; }
  };
  const placeholders = backgrounds.filter((b) => !b.price_confirmed).length + extras.filter((x) => !x.price_confirmed).length;
  const today = new Date().toISOString().slice(0, 10);
  const promoOver = settings.promoUntil && settings.promoUntil < today;
  return (
    <>
      <div className="row spread">
        <p className="muted small">{edit ? 'Change a value and press Enter (or click away) to save it. Every change is in the audit log.' : 'Managers set these prices. You can read them.'}</p>
        {saved && <span className="good-text small"><Icon name="check" size={14} /> Saved {saved.toLocaleTimeString('en-GB', { timeStyle: 'short' })}</span>}
      </div>
      {placeholders > 0 && (
        <div className="notice">{placeholders} price{placeholders === 1 ? ' is a placeholder' : 's are placeholders'} and not yet checked.
          {edit ? ' Saving a price, or pressing Confirm, marks it as checked.' : ''}</div>
      )}
      {promoOver && (
        <div className="notice">The promo prices ended on {settings.promoUntil}. Set the new prices below, then clear or move the promo end date.</div>
      )}
      <ErrorNote error={error} />
      <section className="card">
        <h2>Public booking page</h2>
        <div className="row wrap">
          <label>Promo ends
            <Field label="Promo end date" type="date" width="160px" value={settings.promoUntil ?? ''} disabled={!edit}
              onSave={(v) => save('/settings', { promoUntil: v || null }, 'put')} />
          </label>
          <label className="grow">Promo label
            <Field label="Promo label" value={settings.promoLabel} disabled={!edit} onSave={(promoLabel) => save('/settings', { promoLabel }, 'put')} />
          </label>
          <label>Deposit %
            <Field label="Deposit percent" type="number" width="90px" value={settings.depositPct} disabled={!edit} onSave={(depositPct) => save('/settings', { depositPct }, 'put')} />
          </label>
        </div>
        <p className="muted small">
          Customers pay the deposit through Paystack when they book online; the balance is taken at the desk. The promo note shows on the page until the end date.
          {settings.onlineEnabled ? '' : ' Online booking is switched off for this studio.'}
        </p>
      </section>
      <ChatAds unitId={unitId} settings={settings} edit={edit} save={save} />
      <section className="card">
        <h2>Sets (per 60-minute session)</h2>
        <p className="muted small">Each set is booked on its own, so different customers can use different sets at the same time. Flip, Flip II and Flip &amp; Flip II share one space, so the two sides are never sold to two customers for the same hour. Photo: a path such as /content-haus/sets/flip.jpg or an https link. Colour: the page's accent for that set (#rrggbb).</p>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Code</th><th>Name</th><th className="num">Price / session</th><th className="num">Min</th><th className="num">Max</th><th>Photo and colour</th><th>On sale</th><th>Website</th><th /></tr></thead>
            <tbody>
              {backgrounds.map((b) => (
                <tr key={b.service_id} className={b.is_active ? '' : 'dim'}>
                  <td className="small">{b.code}</td>
                  <td><Field label={`${b.code} name`} value={b.name} disabled={!edit} onSave={(name) => save(`/backgrounds/${b.service_id}`, { name })} /></td>
                  <td className="num"><Field label={`${b.code} price`} type="number" width="110px" value={Number(b.price)} disabled={!edit} onSave={(price) => save(`/backgrounds/${b.service_id}`, { price })} /></td>
                  <td className="num"><Field label={`${b.code} minimum hours`} type="number" width="64px" value={b.min_hours} disabled={!edit} onSave={(minHours) => save(`/backgrounds/${b.service_id}`, { minHours })} /></td>
                  <td className="num"><Field label={`${b.code} maximum hours`} type="number" width="64px" value={b.max_hours} disabled={!edit} onSave={(maxHours) => save(`/backgrounds/${b.service_id}`, { maxHours })} /></td>
                  <td>
                    <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                      {b.photo_url && <img src={b.photo_url} alt="" style={{ width: 28, height: 36, objectFit: 'cover', borderRadius: '14px 14px 3px 3px', outline: `2px solid ${b.accent ?? 'transparent'}` }} />}
                      <Field label={`${b.code} photo`} width="190px" value={b.photo_url ?? ''} disabled={!edit} onSave={(photoUrl) => save(`/backgrounds/${b.service_id}`, { photoUrl: photoUrl || null })} />
                      <Field label={`${b.code} colour`} width="86px" value={b.accent ?? ''} disabled={!edit} onSave={(accent) => save(`/backgrounds/${b.service_id}`, { accent: accent || null })} />
                    </div>
                  </td>
                  <td><input type="checkbox" aria-label={`${b.name} on sale`} checked={b.is_active} disabled={!edit} onChange={(e) => save(`/backgrounds/${b.service_id}`, { isActive: e.target.checked })} /></td>
                  <td><input type="checkbox" aria-label={`${b.name} bookable online`} checked={b.online_bookable} disabled={!edit} onChange={(e) => save(`/backgrounds/${b.service_id}`, { onlineBookable: e.target.checked })} /></td>
                  <td>{!b.price_confirmed && (edit
                    ? <button className="secondary small-btn" onClick={() => save(`/backgrounds/${b.service_id}`, { confirm: true })}>Confirm</button>
                    : <Badge tone="warn">Placeholder</Badge>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {edit && (
          <div className="row wrap add-row">
            <input placeholder="Code (e.g. BG7)" value={newBg.code} onChange={(e) => setNewBg({ ...newBg, code: e.target.value })} style={{ width: 130 }} />
            <input className="grow" placeholder="New set name" value={newBg.name} onChange={(e) => setNewBg({ ...newBg, name: e.target.value })} />
            <input type="number" placeholder="Price / session" value={newBg.price} onChange={(e) => setNewBg({ ...newBg, price: e.target.value })} style={{ width: 140 }} />
            <button className="secondary" disabled={!newBg.code || !newBg.name || newBg.price === ''}
              onClick={async () => { if (await save('/backgrounds', { code: newBg.code, name: newBg.name, price: Number(newBg.price) }, 'post')) setNewBg({ code: '', name: '', price: '' }); }}>Add set</button>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Packages</h2>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Code</th><th>Name</th><th className="num">Discount %</th><th className="num">Min backgrounds</th><th>On sale</th></tr></thead>
            <tbody>
              {packages.map((x) => (
                <tr key={x.id} className={x.is_active ? '' : 'dim'}>
                  <td className="small">{x.code}</td>
                  <td><Field label={`${x.code} name`} value={x.name} disabled={!edit} onSave={(name) => save(`/packages/${x.id}`, { name })} /><div className="muted small">{x.description}</div></td>
                  <td className="num"><Field label={`${x.code} discount`} type="number" width="80px" value={Number(x.discount_pct)} disabled={!edit} onSave={(discountPct) => save(`/packages/${x.id}`, { discountPct })} /></td>
                  <td className="num"><Field label={`${x.code} minimum backgrounds`} type="number" width="70px" value={x.min_backgrounds} disabled={!edit} onSave={(minBackgrounds) => save(`/packages/${x.id}`, { minBackgrounds })} /></td>
                  <td><input type="checkbox" aria-label={`${x.name} on sale`} checked={x.is_active} disabled={!edit} onChange={(e) => save(`/packages/${x.id}`, { isActive: e.target.checked })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {edit && (
          <div className="row wrap add-row">
            <input placeholder="Code" value={newPkg.code} onChange={(e) => setNewPkg({ ...newPkg, code: e.target.value })} style={{ width: 110 }} />
            <input className="grow" placeholder="Package name (e.g. Whole house)" value={newPkg.name} onChange={(e) => setNewPkg({ ...newPkg, name: e.target.value })} />
            <input type="number" placeholder="% off" value={newPkg.discountPct} onChange={(e) => setNewPkg({ ...newPkg, discountPct: e.target.value })} style={{ width: 90 }} />
            <input type="number" placeholder="Min backgrounds" value={newPkg.minBackgrounds} onChange={(e) => setNewPkg({ ...newPkg, minBackgrounds: e.target.value })} style={{ width: 130 }} />
            <button className="secondary" disabled={!newPkg.code || !newPkg.name}
              onClick={async () => { if (await save('/packages', { code: newPkg.code, name: newPkg.name, discountPct: Number(newPkg.discountPct), minBackgrounds: Number(newPkg.minBackgrounds) }, 'post')) setNewPkg({ code: '', name: '', discountPct: '5', minBackgrounds: '2' }); }}>Add package</button>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Extras</h2>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Code</th><th>Name</th><th className="num">Price</th><th>Per hour</th><th>On sale</th><th /></tr></thead>
            <tbody>
              {extras.map((x) => (
                <tr key={x.id} className={x.is_active ? '' : 'dim'}>
                  <td className="small">{x.code}</td>
                  <td><Field label={`${x.code} name`} value={x.name} disabled={!edit} onSave={(name) => save(`/extras/${x.id}`, { name })} />
                    {x.is_test && <div className="small bad-text">Test item for the live Paystack check. Untick "On sale" after the test.</div>}</td>
                  <td className="num"><Field label={`${x.code} price`} type="number" width="110px" value={Number(x.price)} disabled={!edit} onSave={(price) => save(`/extras/${x.id}`, { price })} /></td>
                  <td><input type="checkbox" aria-label={`${x.name} per hour`} checked={x.per_hour} disabled={!edit} onChange={(e) => save(`/extras/${x.id}`, { perHour: e.target.checked })} /></td>
                  <td><input type="checkbox" aria-label={`${x.name} on sale`} checked={x.is_active} disabled={!edit} onChange={(e) => save(`/extras/${x.id}`, { isActive: e.target.checked })} /></td>
                  <td>{!x.price_confirmed && (edit
                    ? <button className="secondary small-btn" onClick={() => save(`/extras/${x.id}`, { confirm: true })}>Confirm</button>
                    : <Badge tone="warn">Placeholder</Badge>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {edit && (
          <div className="row wrap add-row">
            <input placeholder="Code" value={newExtra.code} onChange={(e) => setNewExtra({ ...newExtra, code: e.target.value })} style={{ width: 110 }} />
            <input className="grow" placeholder="New extra" value={newExtra.name} onChange={(e) => setNewExtra({ ...newExtra, name: e.target.value })} />
            <input type="number" placeholder="Price" value={newExtra.price} onChange={(e) => setNewExtra({ ...newExtra, price: e.target.value })} style={{ width: 120 }} />
            <label className="check inline"><input type="checkbox" checked={newExtra.perHour} onChange={(e) => setNewExtra({ ...newExtra, perHour: e.target.checked })} /> per hour</label>
            <button className="secondary" disabled={!newExtra.code || !newExtra.name || newExtra.price === ''}
              onClick={async () => { if (await save('/extras', { code: newExtra.code, name: newExtra.name, price: Number(newExtra.price), perHour: newExtra.perHour }, 'post')) setNewExtra({ code: '', name: '', price: '', perHour: false }); }}>Add extra</button>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Tax and receipt</h2>
        <div className="row wrap">
          <label>VAT %
            <Field label="VAT percent" type="number" width="90px" value={settings.vatPct} disabled={!edit} onSave={(vatPct) => save('/settings', { vatPct }, 'put')} />
          </label>
          <label className="grow">Receipt footer
            <Field label="Receipt footer" value={settings.receiptFooter} disabled={!edit} onSave={(receiptFooter) => save('/settings', { receiptFooter }, 'put')} />
          </label>
        </div>
        <p className="muted small">ORA is not VAT-registered yet, so VAT stays at 0. Refunds: managers and supervisors approve up to {settings.refundCapPct}% of what the customer paid; above that only the System Owner.</p>
      </section>
    </>
  );
}
