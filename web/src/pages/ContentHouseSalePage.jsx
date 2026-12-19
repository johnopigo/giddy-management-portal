import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { useSession } from '../session.jsx';
import { Badge, ErrorNote, formatDateTime } from '../components/ui.jsx';
import { formatMoney, formatQty } from '../components/UnitPicker.jsx';
import { Icon } from '../components/Icon.jsx';
import { localTime } from '../lib/time.js';
import { refundPct } from '../lib/contentHouse.js';
import { CHANNEL, METHOD, REFUND_STATUS, RefundDecision, SALE_STATUS, TZ } from './ContentHousePage.jsx';

// One Content House sale: the printable receipt, taking the balance (desk or Paystack QR),
// asking for a refund, deciding refunds, and cancelling.

const naira = (n) => formatMoney(n).replace('NGN', '₦');
const ENTRY = { payment: 'Paid', refund: 'Refunded', writeoff: 'Written off' };

export function ContentHouseSalePage() {
  const { unitId, id } = useParams();
  const [params, setParams] = useSearchParams();
  const { me } = useSession();
  const s = useLoad(() => api.get(`/api/content-house/${unitId}/sales/${id}`), [unitId, id]);
  const x = s.data;
  if (!x) return <><Link to="/content-house" className="no-print">← Sales point</Link><ErrorNote error={s.error} /></>;

  const paid = Number(x.paid);
  const refunded = Number(x.refunded);
  const due = Number(x.balance_due);
  const backgrounds = x.lines.filter((l) => l.line_type === 'background');
  const extras = x.lines.filter((l) => l.line_type !== 'background');
  const pending = x.refunds.filter((r) => r.status === 'pending');
  const canPay = x.rights.can_take_payment && x.status === 'open' && due > 0;
  const autoPaystack = params.has('paystack');

  return (
    <>
      <div className="row wrap no-print">
        <Link to="/content-house?tab=dashboard">← Sales point</Link>
        <Link to="/content-house?tab=sales">All sales</Link>
        <span className="grow" />
        <button className="primary" onClick={() => window.print()}><Icon name="receipt" size={16} /> Print receipt</button>
      </div>

      <div className="ch-sale-view">
        <section className="card receipt-paper ch-receipt">
          <div className="center-text">
            <strong>{x.legal_name || 'ORA LIFESTYLE AND HOSPITALITY LIMITED'}</strong>
            <div>{x.unit_name}</div>
            <div className="small">{x.sale_number} · {formatDateTime(x.created_at)}</div>
            <div className="small">Served by {x.created_by_name}</div>
            <div className="small">Customer: {x.customer_name}{x.customer_phone ? ` · ${x.customer_phone}` : ''}</div>
            {x.status === 'cancelled' && <div className="void-stamp">CANCELLED</div>}
          </div>
          <table className="receipt-lines">
            <tbody>
              {backgrounds.map((l) => (
                <tr key={l.id}>
                  <td>{l.description}
                    <div className="small muted">
                      {l.starts_at && `${localTime(l.starts_at, TZ)}–${localTime(l.ends_at, TZ)} · `}{formatQty(l.qty)} h × {naira(l.unit_price)}
                    </div>
                  </td>
                  <td className="num">{naira(l.amount)}</td>
                </tr>
              ))}
              {extras.map((l) => (
                <tr key={l.id}>
                  <td>{l.description}{Number(l.qty) !== 1 && <div className="small muted">{formatQty(l.qty)} × {naira(l.unit_price)}</div>}</td>
                  <td className="num">{naira(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="totals">
            {Number(x.discount_amount) > 0 && <div><span>{x.package_name ?? 'Package'} −{Number(x.discount_pct)}%</span><span>−{naira(x.discount_amount)}</span></div>}
            {Number(x.vat_amount) > 0 && <div><span>VAT {Number(x.vat_pct)}%</span><span>{naira(x.vat_amount)}</span></div>}
            <div className="grand"><span>Total</span><span>{naira(x.total)}</span></div>
            {x.entries.map((e) => (
              <div key={e.id} className={e.entry_type === 'payment' ? '' : 'muted'}>
                <span>{ENTRY[e.entry_type]}{e.method ? ` · ${METHOD[e.method]}${CHANNEL[e.channel] ?? ''}` : ''}{e.reference ? ` (${e.reference})` : ''}</span>
                <span>{e.entry_type === 'payment' ? '' : '−'}{naira(e.amount)}</span>
              </div>
            ))}
            {x.status !== 'cancelled' && <div className={due > 0 ? 'due' : ''}><span>Balance due</span><span>{naira(due)}</span></div>}
          </div>
          {x.receiptFooter && <p className="center-text small">{x.receiptFooter}</p>}
          <p className="center-text small muted">Not a VAT invoice.</p>
        </section>

        <div className="ch-sale-actions no-print">
          <section className="card">
            <div className="row spread">
              <h2>{x.sale_number}</h2>
              <Badge tone={SALE_STATUS[x.status][1]}>{SALE_STATUS[x.status][0]}</Badge>
            </div>
            <div className="ch-kv">
              <span>Total</span><strong>{naira(x.total)}</strong>
              <span>Paid</span><strong>{naira(paid)}</strong>
              {refunded > 0 && <><span>Refunded</span><strong>{naira(refunded)}</strong></>}
              {Number(x.written_off) > 0 && <><span>Written off</span><strong>{naira(x.written_off)}</strong></>}
              <span>Balance due</span><strong className={due > 0 ? 'bad-text' : ''}>{naira(due)}</strong>
            </div>
            {x.notes && <p className="small"><strong>Notes:</strong> {x.notes}</p>}
            {x.status === 'cancelled' && <p className="small muted">Cancelled by {x.cancelled_by_name} on {formatDateTime(x.cancelled_at)}: {x.cancel_reason}</p>}
            {backgrounds.length > 0 && (
              <>
                <h3>Bookings</h3>
                <ul className="plain-list">
                  {backgrounds.map((l) => (
                    <li key={l.id}>
                      {l.appointment_id
                        ? <Link to={`/appointments/${unitId}/${l.appointment_id}`}>{l.booking_ref}</Link>
                        : <span className="muted">—</span>} · {l.description.split(' · ')[0]}{' '}
                      <Badge tone={l.appointment_status === 'cancelled' ? 'bad' : 'neutral'}>{l.appointment_status ?? 'none'}</Badge>
                    </li>
                  ))}
                </ul>
                <p className="muted small">Each background is held as its own booking, so nobody else can book it for those hours.</p>
              </>
            )}
          </section>

          {canPay && <TakePayment unitId={unitId} sale={x} due={due} autoPaystack={autoPaystack}
            onDone={() => { if (autoPaystack) setParams({}); s.reload(); }} />}

          {x.requests.length > 0 && (
            <section className="card">
              <h3>Paystack links</h3>
              <ul className="plain-list small">
                {x.requests.map((r) => (
                  <li key={r.reference}>
                    {naira(r.amount)} · {formatDateTime(r.created_at)} ·{' '}
                    <Badge tone={r.status === 'paid' ? 'good' : r.status === 'pending' ? 'warn' : 'neutral'}>{r.status}</Badge>
                    {r.problem && <div className="warn-text">{r.problem}</div>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(x.refunds.length > 0 || (x.rights.can_take_payment && paid - refunded > 0 && x.status !== 'cancelled')) && (
            <section className="card">
              <h3>Refunds</h3>
              {x.refunds.map((r) => (
                <div key={r.id} className="ch-refund">
                  <div className="row spread">
                    <span><strong>{naira(r.amount)}</strong> · {METHOD[r.method]}{r.release_bookings ? ' · releases the bookings' : ''}</span>
                    <Badge tone={REFUND_STATUS[r.status][1]}>{REFUND_STATUS[r.status][0]}</Badge>
                  </div>
                  <div className="small muted">{r.reason} · asked by {r.requested_by_name}, {formatDateTime(r.requested_at)}</div>
                  {r.status === 'pending'
                    ? <RefundDecision unitId={unitId} refund={r} rights={{ can_approve_refunds: x.rights.can_approve || x.rights.is_owner, is_owner: x.rights.is_owner }} onDone={s.reload} meId={me.user.id} />
                    : <div className="small">{r.status === 'approved' ? 'Approved' : 'Rejected'} by {r.decided_by_name}, {formatDateTime(r.decided_at)}{r.decision_note ? `: ${r.decision_note}` : ''}</div>}
                </div>
              ))}
              {x.rights.can_take_payment && paid - refunded > 0 && x.status !== 'cancelled' && (
                <RefundRequest unitId={unitId} sale={x} pending={pending} onDone={s.reload} />
              )}
            </section>
          )}

          {x.status !== 'cancelled' && x.rights.can_take_payment && <CancelSale unitId={unitId} sale={x} onDone={s.reload} />}
        </div>
      </div>
    </>
  );
}

function TakePayment({ unitId, sale, due, autoPaystack, onDone }) {
  const [method, setMethod] = useState(autoPaystack ? 'paystack' : 'cash');
  const [amount, setAmount] = useState(String(autoPaystack && Number(new URLSearchParams(window.location.search).get('paystack')) > 0
    ? Math.min(due, Number(new URLSearchParams(window.location.search).get('paystack'))) : due));
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [link, setLink] = useState(null);
  const started = useRef(false);

  const desk = async () => {
    setError(null);
    setBusy(true);
    try {
      await api.post(`/api/content-house/${unitId}/sales/${sale.id}/payments`, {
        method: method === 'bank_pos' ? 'card' : method, channel: method === 'bank_pos' ? 'bank_pos' : 'desk',
        amount: Number(amount), reference: reference || null,
      });
      setReference('');
      onDone();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  const paystack = async () => {
    setError(null);
    setBusy(true);
    try {
      const r = await api.post(`/api/content-house/${unitId}/sales/${sale.id}/paystack`, { amount: Number(amount) });
      setLink({ ...r, qr: await QRCode.toDataURL(r.url, { margin: 1, width: 260 }), status: 'pending' });
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  useEffect(() => {
    if (autoPaystack && !started.current) { started.current = true; paystack(); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // While the QR is up, ask the server every 5 seconds whether Paystack has the money.
  useEffect(() => {
    if (!link || link.status !== 'pending') return undefined;
    const t = setInterval(async () => {
      try {
        const r = await api.post(`/api/content-house/${unitId}/sales/${sale.id}/paystack/${link.reference}/check`);
        if (r.status !== 'pending') { setLink((l) => ({ ...l, status: r.status })); if (r.status === 'paid') onDone(); }
      } catch { /* keep trying */ }
    }, 5000);
    return () => clearInterval(t);
  }, [link, unitId, sale.id, onDone]);

  const share = link && `https://wa.me/?text=${encodeURIComponent(`ORÄ Content House ${sale.sale_number}: pay ${naira(link.amount)} here ${link.url}`)}`;

  return (
    <section className="card">
      <h3>Take payment</h3>
      {!link && (
        <>
          <div className="pay-methods">
            {[['cash', 'Cash', 'cash'], ['transfer', 'Transfer', 'books'], ['bank_pos', 'Bank POS', 'till'], ['paystack', 'Paystack QR', 'wallet']].map(([k, l, icon]) => (
              <button key={k} className={`pay-method ${method === k ? 'on' : ''}`} onClick={() => setMethod(k)} aria-pressed={method === k}>
                <Icon name={icon} size={18} />{l}
              </button>
            ))}
          </div>
          <label>Amount <input type="number" min="0" step="100" max={due} value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
          {['transfer', 'bank_pos'].includes(method) && (
            <label>{method === 'bank_pos' ? 'POS slip reference (required)' : 'Transfer reference'}
              <input value={reference} onChange={(e) => setReference(e.target.value)} />
            </label>
          )}
          <ErrorNote error={error} />
          {method === 'paystack'
            ? <button className="primary full-btn" disabled={busy || !(Number(amount) > 0)} onClick={paystack}>{busy ? 'Creating link…' : `Show QR for ${naira(Number(amount) || 0)}`}</button>
            : <button className="primary full-btn" disabled={busy || !(Number(amount) > 0)} onClick={desk}>{busy ? 'Saving…' : `Record ${naira(Number(amount) || 0)}`}</button>}
        </>
      )}
      {link && (
        <div className="ch-qr">
          {link.status === 'pending' && (
            <>
              <p className="small">Ask the customer to scan with their phone camera and pay {naira(link.amount)} by card, transfer or USSD.</p>
              <img src={link.qr} alt="Paystack payment QR code" width="260" height="260" />
              <div className="row wrap center">
                <button className="secondary small-btn" onClick={() => navigator.clipboard?.writeText(link.url)}>Copy link</button>
                <a className="button secondary small-btn" href={share} target="_blank" rel="noreferrer">Send on WhatsApp</a>
              </div>
              <p className="muted small">Waiting for Paystack… this updates by itself.{link.gateway === 'test' ? ' (Test mode: no real money moves.)' : ''}</p>
            </>
          )}
          {link.status === 'paid' && <p className="good-text"><Icon name="check" size={18} /> Paystack confirmed the payment.</p>}
          {['failed', 'expired', 'abandoned'].includes(link.status) && (
            <><p className="bad-text">The payment did not go through ({link.status}).</p><button className="secondary" onClick={() => setLink(null)}>Try again</button></>
          )}
          {link.status === 'pending' && <button className="secondary small-btn" onClick={() => setLink(null)}>Use another method</button>}
        </div>
      )}
    </section>
  );
}

function RefundRequest({ unitId, sale, pending, onDone }) {
  const paid = Number(sale.paid);
  const left = paid - Number(sale.refunded) - pending.reduce((a, r) => a + Number(r.amount), 0);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [reason, setReason] = useState('');
  const [release, setRelease] = useState(false);
  const [error, setError] = useState(null);
  const pct = refundPct({ paid, refunded: sale.refunded, amount });

  const submit = async () => {
    setError(null);
    try {
      await api.post(`/api/content-house/${unitId}/sales/${sale.id}/refunds`, { amount: Number(amount), method, reason, releaseBookings: release });
      setOpen(false); setAmount(''); setReason(''); setRelease(false);
      onDone();
    } catch (err) { setError(err); }
  };

  if (left <= 0) return null;
  if (!open) return <button className="secondary" onClick={() => setOpen(true)}>Ask for a refund</button>;
  return (
    <div className="ch-refund-form">
      <p className="muted small">Up to {naira(left)} can be refunded. A manager or supervisor approves up to 50% of what was paid; above that, the System Owner.</p>
      <div className="row wrap">
        <label>Amount <input type="number" min="0" max={left} value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label>Pay back by
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="cash">Cash</option><option value="transfer">Bank transfer</option><option value="card">Card (refund in Paystack or the bank POS)</option>
          </select>
        </label>
      </div>
      {Number(amount) > 0 && <p className={`small ${pct > 50 ? 'warn-text' : 'muted'}`}>That is {pct}% of what was paid{pct > 50 ? ': only the System Owner can approve it.' : '.'}</p>}
      <label>Reason <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Power cut, session cut short" /></label>
      <label className="check"><input type="checkbox" checked={release} onChange={(e) => setRelease(e.target.checked)} /> Also release the bookings (the customer is not using the time)</label>
      <ErrorNote error={error} />
      <div className="row">
        <button className="primary" disabled={!(Number(amount) > 0) || reason.trim().length < 3} onClick={submit}>Send for approval</button>
        <button className="secondary" onClick={() => setOpen(false)}>Close</button>
      </div>
    </div>
  );
}

function CancelSale({ unitId, sale, onDone }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [keepPaid, setKeepPaid] = useState(false);
  const [error, setError] = useState(null);
  const paidNet = Number(sale.paid) - Number(sale.refunded);
  const submit = async () => {
    setError(null);
    try {
      await api.post(`/api/content-house/${unitId}/sales/${sale.id}/cancel`, { reason, keepPaid });
      onDone();
    } catch (err) { setError(err); }
  };
  return (
    <section className="card">
      {!open && <button className="danger" onClick={() => setOpen(true)}>Cancel this sale</button>}
      {open && (
        <>
          <h3>Cancel this sale</h3>
          <p className="muted small">
            The bookings are released and anything still owed is written off.
            {paidNet > 0 && ' The customer has paid: to give money back, ask for a refund first. Otherwise tick below to keep it as a cancellation fee (for example a no-show).'}
          </p>
          <input placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
          {paidNet > 0 && <label className="check"><input type="checkbox" checked={keepPaid} onChange={(e) => setKeepPaid(e.target.checked)} /> Keep the {naira(paidNet)} paid as a cancellation fee</label>}
          <ErrorNote error={error} />
          <div className="row">
            <button className="danger" disabled={reason.trim().length < 3} onClick={submit}>Cancel sale</button>
            <button className="secondary" onClick={() => setOpen(false)}>Keep it</button>
          </div>
        </>
      )}
    </section>
  );
}
