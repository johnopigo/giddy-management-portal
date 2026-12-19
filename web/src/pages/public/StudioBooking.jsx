import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { addDays, localDate, localTime } from '../../lib/time.js';
import './studio.css';

// The ORÄ Content Haus public booking page: pick a set (the whole page takes on its photo and
// colour), a day and a run of 60-minute sessions, add more sets if you like, and pay the deposit
// through Paystack. The studio takes the balance on the day.

const TZ = 'Africa/Lagos';
const FALLBACK_ACCENT = '#8a6a3a';
const naira = (n) => `₦${Math.round(Number(n) || 0).toLocaleString('en-NG')}`;
const nairaExact = (n) => `₦${Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;

/** '10am', '1pm' for an instant in the studio's time zone. */
function hourLabel(instant, tz = TZ) {
  const [h, m] = localTime(instant, tz).split(':').map(Number);
  const s = h % 12 === 0 ? 12 : h % 12;
  return `${s}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
}
const dayParts = (date) => {
  const d = new Date(`${date}T12:00:00Z`);
  return {
    dow: d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }),
    num: d.getUTCDate(),
    mon: d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }),
    long: d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }),
  };
};
const plusHours = (iso, h) => new Date(new Date(iso).getTime() + h * 3600_000).toISOString();

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return [138, 106, 58];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The display font, loaded only for the public studio pages. */
function useDisplayFont() {
  useEffect(() => {
    if (document.getElementById('chs-font')) return;
    const l = document.createElement('link');
    l.id = 'chs-font';
    l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;1,500&display=swap';
    document.head.appendChild(l);
  }, []);
}

/** Counts smoothly to a new number (respects reduced motion). */
function useTween(value, ms = 450) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setShown(value); from.current = value; return undefined; }
    const start = performance.now();
    const a = from.current;
    let raf;
    const step = (t) => {
      const k = Math.min(1, (t - start) / ms);
      const v = a + (value - a) * (1 - (1 - k) ** 3);
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step); else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); from.current = value; };
  }, [value, ms]);
  return shown;
}

const Logo = () => (
  <div className="chs-logo">
    <img src="/ora-logo.png" alt="ORÄ" />
    <span>Content Haus</span>
  </div>
);

/** The page's photo backdrop: crossfades between sets. */
function Backdrop({ photo }) {
  const [layers, setLayers] = useState(() => (photo ? [{ key: photo, photo }] : []));
  useEffect(() => {
    if (!photo) return;
    setLayers((l) => (l[l.length - 1]?.photo === photo ? l : [...l.slice(-1), { key: `${photo}-${Date.now()}`, photo }]));
  }, [photo]);
  return (
    <div className="chs-bg" aria-hidden="true">
      {layers.map((l, i) => <div key={l.key} className={`chs-bg-layer${i === layers.length - 1 ? ' on' : ''}`} style={{ backgroundImage: `url("${l.photo}")` }} />)}
      <div className="chs-veil" />
      <div className="chs-grain" />
    </div>
  );
}

function Themed({ accent, photo, children, className = '' }) {
  const [r, g, b] = hexToRgb(accent ?? FALLBACK_ACCENT);
  return (
    <div className={`chs ${className}`} style={{ '--accent': `rgb(${r} ${g} ${b})`, '--accent-rgb': `${r} ${g} ${b}` }}>
      <Backdrop photo={photo} />
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ the arch (hero photo)
function Arch({ set, onPrev, onNext }) {
  const ref = useRef(null);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const move = (e) => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || e.pointerType === 'touch') return;
    const r = ref.current.getBoundingClientRect();
    setTilt({ x: ((e.clientX - r.left) / r.width - 0.5) * 2, y: ((e.clientY - r.top) / r.height - 0.5) * 2 });
  };
  return (
    <figure className="chs-arch" ref={ref} onPointerMove={move} onPointerLeave={() => setTilt({ x: 0, y: 0 })}
      style={{ '--tx': tilt.x, '--ty': tilt.y }}>
      <div className="chs-arch-frame">
        {set.photo && <img key={set.photo} src={set.photo} alt={`${set.name} set at ORÄ Content Haus`} />}
        <div className="chs-arch-shine" />
      </div>
      <button type="button" className="chs-nav prev" onClick={onPrev} aria-label="Previous set">‹</button>
      <button type="button" className="chs-nav next" onClick={onNext} aria-label="Next set">›</button>
    </figure>
  );
}

function Story({ set, promo }) {
  return (
    <div className="chs-story" key={set.id}>
      <div className="chs-setno">Set No. {String(set.number).padStart(2, '0')}</div>
      <h1 className="chs-name">{set.name}</h1>
      <p className="chs-desc">{set.description}</p>
      <div className="chs-price">
        {set.options.length > 1
          ? set.options.map((o) => <span key={o.serviceId}><b>{naira(o.price)}</b> {o.label.toLowerCase()}</span>)
          : <span><b>{naira(set.fromPrice)}</b> per 60-minute session</span>}
      </div>
      {promo && <div className="chs-promo-note">{promo.label}, until {dayParts(promo.until).num} {dayParts(promo.until).mon}</div>}
    </div>
  );
}

function Filmstrip({ sets, index, onPick, avail }) {
  const strip = useRef(null);
  useEffect(() => {
    const el = strip.current?.querySelector('.on');
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }, [index]);
  return (
    <nav className="chs-strip" ref={strip} aria-label="Sets">
      {sets.map((s, i) => {
        const day = avail?.[s.id];
        const full = day && day.every((x) => !x.free);
        return (
          <button type="button" key={s.id} className={`chs-thumb${i === index ? ' on' : ''}`} onClick={() => onPick(i)}
            aria-current={i === index ? 'true' : undefined} style={{ '--thumb-accent': s.accent ?? FALLBACK_ACCENT }}>
            <span className="chs-thumb-img" style={{ backgroundImage: s.photo ? `url("${s.photo}")` : undefined }} />
            <span className="chs-thumb-name">{s.name}</span>
            <span className="chs-thumb-price">{full ? 'Fully booked' : `${s.options.length > 1 ? 'from ' : ''}${naira(s.fromPrice)}`}</span>
          </button>
        );
      })}
    </nav>
  );
}

// ------------------------------------------------------------------ the booking card
function dayInStrip(today, d, maxDays) {
  return d >= today && d <= addDays(today, Math.min(13, maxDays));
}

function DateStrip({ today, value, onChange, maxDays }) {
  const days = useMemo(() => Array.from({ length: Math.min(14, maxDays + 1) }, (_, i) => addDays(today, i)), [today, maxDays]);
  return (
    <div className="chs-dates" role="radiogroup" aria-label="Day">
      {days.map((d, i) => {
        const p = dayParts(d);
        return (
          <button type="button" role="radio" aria-checked={d === value} key={d} className={`chs-date${d === value ? ' on' : ''}`} onClick={() => onChange(d)}>
            <span>{i === 0 ? 'Today' : i === 1 ? 'Tmrw' : p.dow}</span><b>{p.num}</b><span>{p.mon}</span>
          </button>
        );
      })}
    </div>
  );
}

function TimeGrid({ slots, start, hours, onPick, inPlan, tz }) {
  if (!slots) return <div className="chs-times loading" aria-busy="true">{Array.from({ length: 11 }, (_, i) => <span key={i} className="chs-time skeleton" />)}</div>;
  if (slots.length === 0) return <p className="chs-muted">Closed on this day.</p>;
  const now = Date.now();
  const startIdx = slots.findIndex((s) => s.startsAt === start);
  return (
    <div className="chs-times" role="group" aria-label="Start time">
      {slots.map((s, i) => {
        const planned = inPlan(s.startsAt);
        const past = new Date(s.startsAt).getTime() <= now;
        const taken = !s.free || planned;
        const selected = startIdx >= 0 && i >= startIdx && i < startIdx + hours;
        return (
          <button type="button" key={s.startsAt} disabled={(taken || past) && !selected}
            className={`chs-time${selected ? ' on' : ''}${selected && i === startIdx ? ' first' : ''}${selected && i === startIdx + hours - 1 ? ' last' : ''}${taken ? ' taken' : ''}`}
            onClick={() => onPick(i)} aria-pressed={selected}
            title={planned ? 'Already in your booking' : taken ? 'Taken' : past ? 'Past' : undefined}>
            {hourLabel(s.startsAt, tz)}
            {(taken || past) && !selected && <small>{planned ? 'yours' : past ? 'past' : 'taken'}</small>}
          </button>
        );
      })}
    </div>
  );
}

function Money({ value, exact }) {
  const v = useTween(Number(value) || 0);
  return <>{exact ? nairaExact(Math.round(v)) : naira(v)}</>;
}

function priceOf(items, sets, pkg, depositPct) {
  const lines = items.map((it) => {
    const set = sets.find((s) => s.id === it.setId);
    const opt = set?.options.find((o) => o.serviceId === it.serviceId);
    return { ...it, set, opt, amount: (opt?.price ?? 0) * it.hours };
  });
  const sub = lines.reduce((t, l) => t + l.amount, 0);
  const sameHours = new Set(items.map((i) => `${i.startsAt}|${i.hours}`)).size === 1;
  const distinct = new Set(items.map((i) => i.serviceId)).size;
  const discount = pkg && items.length && sameHours && distinct >= pkg.minSets ? Math.round(sub * pkg.discountPct) / 100 : 0;
  const total = sub - discount;
  const deposit = Math.min(total, Math.ceil(total * depositPct / 100));
  return { lines, sub, discount, total, deposit, balance: total - deposit };
}

// ------------------------------------------------------------------ the page
export function StudioBooking() {
  useDisplayFont();
  const { slug } = useParams();
  const [params] = useSearchParams();
  const [site, setSite] = useState(null);
  const [error, setError] = useState(null);
  const [index, setIndex] = useState(0);
  const [option, setOption] = useState({});
  const [date, setDate] = useState(null);
  const [avail, setAvail] = useState({});
  const [start, setStart] = useState(null);
  const [hours, setHours] = useState(1);
  const [plan, setPlan] = useState([]);
  const [step, setStep] = useState('pick');
  const [guest, setGuest] = useState({ fullName: '', phone: '', email: '' });
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState(null);
  const [sheet, setSheet] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    api.get(`/api/public/${slug}/studio${params.get('unit') ? `?unitId=${params.get('unit')}` : ''}`)
      .then((s) => {
        setSite(s);
        setDate(s.today);
        const want = params.get('set')?.toLowerCase();
        const i = want ? s.sets.findIndex((x) => x.name.toLowerCase().replace(/^the /, '').replace(/\s+/g, '-') === want.replace(/^the-/, '')) : -1;
        if (i >= 0) setIndex(i);
      })
      .catch(setError);
  }, [slug, params]);

  const loadDay = useCallback((d) => {
    if (!site || !d) return;
    setAvail((a) => ({ ...a, [d]: a[d] ?? null }));
    api.get(`/api/public/${slug}/studio/availability?unitId=${site.unit.id}&date=${d}`)
      .then((r) => setAvail((a) => ({ ...a, [d]: r.sets })))
      .catch((err) => { setAvail((a) => ({ ...a, [d]: {} })); setFormError(err); });
  }, [site, slug]);
  useEffect(() => { loadDay(date); }, [date, loadDay]);

  const sets = site?.sets ?? [];
  const set = sets[index];
  const go = useCallback((i) => {
    if (!sets.length) return;
    setIndex((i + sets.length) % sets.length);
    setStart(null);
    setHours(1);
  }, [sets.length]);

  // Arrow keys move between sets (not while typing).
  useEffect(() => {
    const onKey = (e) => {
      if (step !== 'pick' || /input|textarea|select/i.test(e.target.tagName)) return;
      if (e.key === 'ArrowRight') go(index + 1);
      if (e.key === 'ArrowLeft') go(index - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, index, step]);

  // Swipe between sets on the photo (phones).
  const touch = useRef(null);
  const swipe = {
    onTouchStart: (e) => { touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; },
    onTouchEnd: (e) => {
      if (!touch.current) return;
      const dx = e.changedTouches[0].clientX - touch.current.x;
      const dy = e.changedTouches[0].clientY - touch.current.y;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(index + (dx < 0 ? 1 : -1));
      touch.current = null;
    },
  };

  if (error) {
    return (
      <Themed accent={FALLBACK_ACCENT} photo="/content-haus/sets/ivory.jpg" className="chs-center">
        <header className="chs-top"><Logo /></header>
        <div className="chs-card chs-message"><h1>Booking is closed right now</h1><p>{error.message}</p></div>
      </Themed>
    );
  }
  if (!site || !set) {
    return <Themed accent={FALLBACK_ACCENT} photo={null} className="chs-center"><div className="chs-loading" aria-live="polite">Opening the studio…</div></Themed>;
  }

  const tz = site.unit.timeZone ?? TZ;
  const serviceId = option[set.id] ?? set.options[0].serviceId;
  const opt = set.options.find((o) => o.serviceId === serviceId);
  const daySlots = avail[date]?.[set.id] ?? (avail[date] === null || avail[date] === undefined ? null : []);
  const inPlan = (iso) => plan.some((p) => p.setId === set.id && new Date(iso) >= new Date(p.startsAt) && new Date(iso) < new Date(plusHours(p.startsAt, p.hours)));
  const usable = (i) => daySlots?.[i] && daySlots[i].free && !inPlan(daySlots[i].startsAt) && new Date(daySlots[i].startsAt).getTime() > Date.now();
  const startIdx = daySlots?.findIndex((s) => s.startsAt === start) ?? -1;
  const maxRun = (() => {
    if (startIdx < 0) return 0;
    let n = 0;
    while (usable(startIdx + n) && n < (opt?.maxHours ?? 11)) n += 1;
    return n;
  })();

  const pick = (i) => {
    // Tap a free hour to start there; tap a later hour in the same free run to stretch to it.
    if (startIdx >= 0 && i > startIdx && i < startIdx + maxRun) { setHours(i - startIdx + 1); return; }
    if (startIdx >= 0 && i >= startIdx && i < startIdx + hours) { setStart(null); setHours(1); return; }
    if (usable(i)) { setStart(daySlots[i].startsAt); setHours(1); }
  };
  const current = start ? { setId: set.id, serviceId, startsAt: start, hours, date } : null;
  const items = current ? [...plan, current] : plan;
  const price = priceOf(items, sets, site.package, site.depositPct);
  const addCurrent = () => {
    if (!current) return;
    setPlan((p) => [...p, current]);
    setStart(null);
    setHours(1);
  };
  const remove = (k) => setPlan((p) => p.filter((_, i) => i !== k));

  const submit = async (e) => {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      const r = await api.post(`/api/public/${slug}/studio/bookings`, {
        unitId: site.unit.id, notes: notes || null, guest,
        items: items.map(({ serviceId: s, startsAt, hours: h }) => ({ serviceId: s, startsAt, hours: h })),
      });
      if (r.paymentUrl?.startsWith(window.location.origin)) navigate(r.paymentUrl.slice(window.location.origin.length));
      else if (r.paymentUrl) window.location.assign(r.paymentUrl);
      else navigate(`/book/studio-booking/${r.token}`);
    } catch (err) {
      setFormError(err);
      if (err.status === 409) { setStep('pick'); setAvail({}); loadDay(date); }
    } finally {
      setBusy(false);
    }
  };

  const summaryLine = current
    ? `${dayParts(date).long} · ${hourLabel(start, tz)} – ${hourLabel(plusHours(start, hours), tz)}`
    : null;

  const card = (
    <div className="chs-card chs-split" aria-label="Book a session">
      {step === 'pick' ? (
        <>
         <div className="chs-card-body">
          <div className="chs-card-head">
            <div>
              <div className="chs-eyebrow">Book a session</div>
              <div className="chs-card-title">{set.name}</div>
            </div>
            <div className="chs-card-price"><b>{naira(opt.price)}</b><span>per session</span></div>
          </div>
          {set.options.length > 1 && (
            <div className="chs-seg" role="radiogroup" aria-label={`${set.name} option`}>
              {set.options.map((o) => (
                <button type="button" role="radio" aria-checked={o.serviceId === serviceId} key={o.serviceId}
                  className={o.serviceId === serviceId ? 'on' : ''} onClick={() => setOption({ ...option, [set.id]: o.serviceId })}>
                  {o.label}<small>{naira(o.price)}</small>
                </button>
              ))}
            </div>
          )}
          {set.options.length > 1 && <p className="chs-hint">One customer per session: the other side is never sold to someone else.</p>}

          <div className="chs-label row">
            <span>Day</span>
            <label className="chs-other-date">
              {dayInStrip(site.today, date, site.maxDaysAhead) ? 'Other date' : `${dayParts(date).dow} ${dayParts(date).num} ${dayParts(date).mon}`}
              <input type="date" min={site.today} max={addDays(site.today, site.maxDaysAhead)} value={date} aria-label="Pick another day"
                onChange={(e) => { if (e.target.value) { setDate(e.target.value); setStart(null); setHours(1); } }} />
            </label>
          </div>
          <DateStrip today={site.today} value={date} maxDays={site.maxDaysAhead} onChange={(d) => { setDate(d); setStart(null); setHours(1); }} />

          <div className="chs-label row">
            <span>Time {!current && <em>60-min sessions</em>}</span>
            {current && (
              <span className="chs-stepper" aria-label="Sessions">
                <button type="button" onClick={() => setHours(Math.max(1, hours - 1))} disabled={hours <= 1} aria-label="One session fewer">–</button>
                <b aria-live="polite">{hours} {hours === 1 ? 'session' : 'sessions'}</b>
                <button type="button" onClick={() => setHours(Math.min(maxRun, hours + 1))} disabled={hours >= maxRun} aria-label="One more session">+</button>
              </span>
            )}
          </div>
          <TimeGrid slots={daySlots} start={start} hours={hours} onPick={pick} inPlan={inPlan} tz={tz} />
          {current
            ? <p className="chs-picked">{summaryLine}</p>
            : <p className="chs-hint">Tap a start time. Tap a later time to book several sessions in a row.</p>}

          {plan.length > 0 && (
            <ul className="chs-plan" aria-label="Your booking">
              {plan.map((p, k) => {
                const s = sets.find((x) => x.id === p.setId);
                const o = s?.options.find((x) => x.serviceId === p.serviceId);
                return (
                  <li key={`${p.serviceId}-${p.startsAt}`} style={{ '--thumb-accent': s?.accent ?? FALLBACK_ACCENT }}>
                    <span className="chs-plan-img" style={{ backgroundImage: s?.photo ? `url("${s.photo}")` : undefined }} />
                    <span className="chs-plan-text">
                      <b>{s?.name}{s?.options.length > 1 ? ` · ${o?.label}` : ''}</b>
                      <small>{dayParts(p.date).dow} {dayParts(p.date).num} {dayParts(p.date).mon} · {hourLabel(p.startsAt, tz)} – {hourLabel(plusHours(p.startsAt, p.hours), tz)}</small>
                    </span>
                    <span className="chs-plan-amt">{naira((o?.price ?? 0) * p.hours)}</span>
                    <button type="button" className="chs-x" onClick={() => remove(k)} aria-label={`Remove ${s?.name}`}>×</button>
                  </li>
                );
              })}
            </ul>
          )}

          {site.package && <p className="chs-fine">Booking {site.package.minSets}+ sets for the same hours? You get {site.package.discountPct}% off.</p>}
         </div>
         <div className="chs-card-foot">
          {items.length > 0 && (
            <div className="chs-totals" aria-live="polite">
              {price.discount > 0 && <div className="chs-row good"><span>Multi-set package ({site.package.discountPct}% off)</span><span>−{nairaExact(price.discount)}</span></div>}
              <div className="chs-row"><span>Total</span><span><Money value={price.total} exact /></span></div>
              <div className="chs-row big"><span>Pay now <em>{site.depositPct}% deposit</em></span><span><Money value={price.deposit} exact /></span></div>
              <div className="chs-row muted"><span>Balance at the studio</span><span><Money value={price.balance} exact /></span></div>
            </div>
          )}
          {formError && <div className="chs-error" role="alert">{formError.message}</div>}
          <div className="chs-actions">
            <button type="button" className="chs-btn ghost" disabled={!current} onClick={addCurrent}
              title="Keep this and choose another set or time">＋ Add another set</button>
            <button type="button" className="chs-btn" disabled={items.length === 0} onClick={() => { setFormError(null); setStep('details'); setSheet(true); }}>
              Continue
            </button>
          </div>
         </div>
        </>
      ) : (
        <form onSubmit={submit} className="chs-form">
         <div className="chs-card-body chs-form-body">
          <button type="button" className="chs-back" onClick={() => setStep('pick')}>‹ Back</button>
          <div className="chs-eyebrow">Your details</div>
          <div className="chs-card-title">Almost there</div>
          <ul className="chs-plan compact">
            {price.lines.map((l) => (
              <li key={`${l.serviceId}-${l.startsAt}`} style={{ '--thumb-accent': l.set?.accent ?? FALLBACK_ACCENT }}>
                <span className="chs-plan-img" style={{ backgroundImage: l.set?.photo ? `url("${l.set.photo}")` : undefined }} />
                <span className="chs-plan-text">
                  <b>{l.set?.name}{l.set?.options.length > 1 ? ` · ${l.opt?.label}` : ''}</b>
                  <small>{dayParts(l.date).dow} {dayParts(l.date).num} {dayParts(l.date).mon} · {hourLabel(l.startsAt, tz)} – {hourLabel(plusHours(l.startsAt, l.hours), tz)}</small>
                </span>
                <span className="chs-plan-amt">{naira(l.amount)}</span>
              </li>
            ))}
          </ul>
          <label>Full name<input required minLength={2} autoComplete="name" value={guest.fullName} onChange={(e) => setGuest({ ...guest, fullName: e.target.value })} /></label>
          <label>Phone (WhatsApp)<input required type="tel" minLength={7} autoComplete="tel" value={guest.phone} onChange={(e) => setGuest({ ...guest, phone: e.target.value })} /></label>
          <label>Email (for your receipt)<input required type="email" autoComplete="email" value={guest.email} onChange={(e) => setGuest({ ...guest, email: e.target.value })} /></label>
          <label>What are you shooting? (optional)<textarea rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. birthday shoot, 2 people, 3 outfits" /></label>
          <p className="chs-fine">
            We hold your sessions for {site.holdMinutes} minutes while you pay. Payments are processed securely by Paystack: your card details never reach us.
          </p>
         </div>
         <div className="chs-card-foot">
          <div className="chs-totals">
            {price.discount > 0 && <div className="chs-row good"><span>Multi-set package</span><span>−{nairaExact(price.discount)}</span></div>}
            <div className="chs-row"><span>Total</span><span>{nairaExact(price.total)}</span></div>
            <div className="chs-row big"><span>Pay now <em>{site.depositPct}% deposit</em></span><span>{nairaExact(price.deposit)}</span></div>
            <div className="chs-row muted"><span>Balance at the studio</span><span>{nairaExact(price.balance)}</span></div>
          </div>
          {formError && <div className="chs-error" role="alert">{formError.message}</div>}
          <button className="chs-btn wide" disabled={busy}>{busy ? 'Holding your sessions…' : `Pay ${nairaExact(price.deposit)} deposit`}</button>
         </div>
        </form>
      )}
    </div>
  );

  const count = items.reduce((t, i) => t + i.hours, 0);
  return (
    <Themed accent={set.accent} photo={set.photo}>
      <header className="chs-top">
        <Logo />
        <div className="chs-top-right">
          {site.promo && <span className="chs-promo"><i /><span className="long">{site.promo.label} · until {dayParts(site.promo.until).num} {dayParts(site.promo.until).mon}</span><span className="short">Promo till {dayParts(site.promo.until).num} {dayParts(site.promo.until).mon}</span></span>}
          <span className="chs-hours">Open daily · 9am – 8pm</span>
        </div>
      </header>
      {site.gateway === 'test' && <div className="chs-testbar">Test mode: payments are simulated and no money moves.</div>}
      <main className="chs-stage">
        <section className="chs-hero" {...swipe}>
          <Arch set={set} onPrev={() => go(index - 1)} onNext={() => go(index + 1)} />
          <Story set={set} promo={site.promo} />
        </section>
        <Filmstrip sets={sets} index={index} onPick={go} avail={avail[date]} />
        <aside className={`chs-side${sheet ? ' open' : ''}`}>
          <button type="button" className="chs-sheet-bar" onClick={() => setSheet(!sheet)} aria-expanded={sheet}>
            <span className="chs-grip" aria-hidden="true" />
            <span className="chs-sheet-sum">
              {items.length > 0
                ? <><b>{count} {count === 1 ? 'session' : 'sessions'} · {nairaExact(price.total)}</b><small>Pay {nairaExact(price.deposit)} now</small></>
                : <><b>Book {set.name}</b><small>{set.options.length > 1 ? 'from ' : ''}{naira(set.fromPrice)} per session</small></>}
            </span>
            <span className="chs-btn small">{sheet ? 'Close' : items.length ? 'Review' : 'Choose a time'}</span>
          </button>
          {card}
        </aside>
        {sheet && <button type="button" className="chs-scrim" aria-label="Close" onClick={() => setSheet(false)} />}
      </main>
    </Themed>
  );
}

// ------------------------------------------------------------------ after booking (private link)
function icsFor(b) {
  const stamp = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const ev = b.items.filter((i) => i.status !== 'cancelled').map((i, k) => [
    'BEGIN:VEVENT', `UID:${b.saleNumber}-${k}@ora-content-haus`, `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(i.startsAt)}`, `DTEND:${stamp(i.endsAt)}`,
    `SUMMARY:${i.name} · ORÄ Content Haus`, `DESCRIPTION:Booking ${b.saleNumber}. Balance at the studio: ${naira(b.balanceDue)}.`, 'END:VEVENT',
  ].join('\r\n'));
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ORA//Content Haus//EN', ...ev, 'END:VCALENDAR'].join('\r\n');
}

function Countdown({ until }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const left = Math.max(0, new Date(until).getTime() - now);
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  return <span className="chs-count">{m}:{String(s).padStart(2, '0')}</span>;
}

export function StudioBookingStatus() {
  useDisplayFont();
  const { token } = useParams();
  const [params] = useSearchParams();
  const [b, setB] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const tries = useRef(0);
  const navigate = useNavigate();
  const returned = params.has('reference') || params.has('trxref');

  const load = useCallback(async (verify) => {
    try {
      const x = verify ? await api.post(`/api/public/studio-booking/${token}/verify`) : await api.get(`/api/public/studio-booking/${token}`);
      setB(x);
      return x;
    } catch (err) { setError(err); return null; }
  }, [token]);

  useEffect(() => {
    let timer;
    const run = async () => {
      const x = await load(true);
      // Back from Paystack: the payment can take a few seconds to show; look again a few times.
      if (x && returned && x.payment?.status === 'pending' && Number(x.paid) === 0 && tries.current < 6) {
        tries.current += 1;
        timer = setTimeout(run, 3000);
      }
    };
    run();
    return () => clearTimeout(timer);
  }, [load, returned]);

  if (!b) {
    return (
      <Themed accent={FALLBACK_ACCENT} photo={null} className="chs-center">
        <header className="chs-top"><Logo /></header>
        {error ? <div className="chs-card chs-message"><h1>Booking not found</h1><p>{error.message}</p></div>
          : <div className="chs-loading" aria-live="polite">Checking your booking…</div>}
      </Themed>
    );
  }
  const tz = b.timeZone ?? TZ;
  const first = b.items[0] ?? {};
  const paid = Number(b.paid) > 0;
  const state = b.status === 'cancelled' ? 'released' : paid ? (Number(b.balanceDue) > 0 ? 'confirmed' : 'paid') : b.canPay ? 'waiting' : 'released';
  const titles = {
    confirmed: 'You’re booked', paid: 'You’re booked and paid', waiting: 'Almost done: pay to confirm',
    released: 'This booking was released',
  };
  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      const { paymentUrl } = await api.post(`/api/public/studio-booking/${token}/pay`);
      if (paymentUrl.startsWith(window.location.origin)) navigate(paymentUrl.slice(window.location.origin.length));
      else window.location.assign(paymentUrl);
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const ics = `data:text/calendar;charset=utf-8,${encodeURIComponent(icsFor(b))}`;
  return (
    <Themed accent={first.accent} photo={first.photo} className="chs-center">
      <header className="chs-top"><Logo /></header>
      <main className="chs-receipt-wrap">
        <div className={`chs-card chs-receipt ${state}`}>
          <div className="chs-seal" aria-hidden="true">{state === 'released' ? '—' : paid ? '✓' : '…'}</div>
          <div className="chs-eyebrow">Booking {b.saleNumber} · {b.guestName}</div>
          <h1 className="chs-card-title big">{titles[state]}</h1>
          {state === 'waiting' && (
            <p className="chs-hold">Your sessions are held for <Countdown until={b.holdExpiresAt} />. Pay the {nairaExact(b.depositDue)} deposit to confirm.</p>
          )}
          {state === 'released' && !paid && <p className="chs-muted">The deposit was not paid in time, so the sessions are free again. You are welcome to book again.</p>}
          <ul className="chs-plan">
            {b.items.map((i) => (
              <li key={`${i.name}-${i.startsAt}`} className={i.status === 'cancelled' ? 'gone' : ''} style={{ '--thumb-accent': i.accent ?? FALLBACK_ACCENT }}>
                <span className="chs-plan-img" style={{ backgroundImage: i.photo ? `url("${i.photo}")` : undefined }} />
                <span className="chs-plan-text">
                  <b>{i.name}</b>
                  <small>{(({ dow, num, mon }) => `${dow} ${num} ${mon}`)(dayParts(localDate(i.startsAt, tz)))} · {hourLabel(i.startsAt, tz)} – {hourLabel(i.endsAt, tz)}</small>
                </span>
                <span className="chs-plan-amt">{naira(i.amount)}</span>
              </li>
            ))}
          </ul>
          <div className="chs-totals">
            {Number(b.discount) > 0 && <div className="chs-row good"><span>Multi-set package</span><span>−{nairaExact(b.discount)}</span></div>}
            <div className="chs-row"><span>Total</span><span>{nairaExact(b.total)}</span></div>
            <div className="chs-row"><span>{paid ? 'Deposit paid' : 'Deposit due now'}</span><span>{nairaExact(paid ? b.paid : b.depositDue)}</span></div>
            {state !== 'released' && <div className="chs-row big"><span>Balance at the studio</span><span>{nairaExact(b.balanceDue)}</span></div>}
          </div>
          {error && <div className="chs-error" role="alert">{error.message}</div>}
          {state === 'waiting' && <button type="button" className="chs-btn wide" disabled={busy} onClick={pay}>Pay {nairaExact(b.depositDue)} deposit</button>}
          {(state === 'confirmed' || state === 'paid') && (
            <div className="chs-actions">
              <a className="chs-btn ghost" href={ics} download={`ORA-Content-Haus-${b.saleNumber}.ics`}>Add to calendar</a>
              <CopyLink />
            </div>
          )}
          {state === 'released' && <Link className="chs-btn wide" to="/studio">Book again</Link>}
          <p className="chs-fine">
            {paid ? 'Please arrive 10 minutes early. Show this page at the desk; we take the balance on the day by card, transfer or cash. '
              : ''}Keep this page’s address: it is your private link to this booking.
          </p>
        </div>
      </main>
    </Themed>
  );
}

function CopyLink() {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(window.location.href.split('?')[0]); setDone(true); setTimeout(() => setDone(false), 2000); } catch { /* the address bar still has it */ }
  };
  return <button type="button" className="chs-btn" onClick={copy}>{done ? 'Link copied' : 'Copy link'}</button>;
}

/** The short link (/studio): finds the studio's booking page. */
export function StudioShortLink() {
  const navigate = useNavigate();
  const [error, setError] = useState(null);
  useEffect(() => {
    api.get('/api/public/_site').then(({ slug }) => navigate(`/book/${slug}/studio${window.location.search}`, { replace: true }), setError);
  }, [navigate]);
  return (
    <Themed accent={FALLBACK_ACCENT} photo={null} className="chs-center">
      <div className="chs-loading">{error ? 'Use the booking link you were given.' : 'Opening the studio…'}</div>
    </Themed>
  );
}
