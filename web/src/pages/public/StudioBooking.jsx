import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { addDays, localDate, localTime } from '../../lib/time.js';
import './studio.css';

// The ORÄ Content Haus public booking page: pick a set (the whole page takes on its photo and
// colour), a day and a run of 60-minute sessions, add more sets if you like (each at its own day and
// time, or all at the same hours for the package price), and pay one deposit for the lot through
// Paystack. The studio takes the balance on the day.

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
/** '08:00' → '8am', '17:30' → '5:30pm'. */
function hmLabel(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 || h === 24 ? 'am' : 'pm'}`;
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
/** The most sets and times one online booking can hold (the server allows the same). */
const MAX_ITEMS = 12;
const plusHours = (iso, h) => new Date(new Date(iso).getTime() + h * 3600_000).toISOString();

// The Backdrop's paper comes in four colours. Its photo has a mask of just the paper, so the page
// can colour the paper and slowly move from one colour to the next (or show the one a customer taps).
const PAPER_COLOURS = [
  { name: 'Pink', paper: '#f0b4c3', accent: '#c96a86' },
  { name: 'Red', paper: '#b81d2b', accent: '#b81d2b' },
  { name: 'White', paper: '#ffffff', accent: '#9c8f84' },
  { name: 'Nude', paper: '#d8b094', accent: '#b48a6c' },
];
const PAPER_MASKS = { '/content-haus/sets/backdrop.jpg': '/content-haus/sets/backdrop-paper.png' };
const paperMaskOf = (photo) => PAPER_MASKS[photo] ?? null;
const PAPER_SECONDS = 4.2;
const reducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/** The paper colour layer laid over a photo that has a paper mask (nothing for other photos). */
function Paper({ photo, className = '' }) {
  const mask = paperMaskOf(photo);
  if (!mask) return null;
  return <span className={`chs-paper ${className}`} aria-hidden="true" style={{ WebkitMaskImage: `url("${mask}")`, maskImage: `url("${mask}")` }} />;
}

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
      {layers.map((l, i) => (
        <div key={l.key} className={`chs-bg-layer${i === layers.length - 1 ? ' on' : ''}`} style={{ backgroundImage: `url("${l.photo}")` }}>
          <Paper photo={l.photo} />
        </div>
      ))}
      <div className="chs-veil" />
      <div className="chs-grain" />
    </div>
  );
}

function Themed({ accent, photo, paper, children, className = '' }) {
  const [r, g, b] = hexToRgb(accent ?? FALLBACK_ACCENT);
  return (
    <div className={`chs ${className}`} style={{ '--accent': `rgb(${r} ${g} ${b})`, '--accent-rgb': `${r} ${g} ${b}`, ...(paper ? { '--paper-tint': paper } : {}) }}>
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
        {set.photo && <img key={set.photo} src={set.photo} alt={set.fullHouse ? 'Illustrative multi-set photography studio' : `${set.name} set at ORÄ Content Haus`} />}
        {set.photo && <Paper key={`p-${set.photo}`} photo={set.photo} className="arch" />}
        <div className="chs-arch-shine" />
      </div>
      <button type="button" className="chs-nav prev" onClick={onPrev} aria-label="Previous set">‹</button>
      <button type="button" className="chs-nav next" onClick={onNext} aria-label="Next set">›</button>
    </figure>
  );
}

/** The four paper colours: the one showing is marked; tap one to keep it. */
function PaperSwatches({ value, onPick }) {
  return (
    <div className="chs-swatches" role="radiogroup" aria-label="Backdrop colour">
      {PAPER_COLOURS.map((c, i) => (
        <button type="button" role="radio" aria-checked={i === value} key={c.name} className={i === value ? 'on' : ''}
          style={{ '--sw': c.paper }} onClick={() => onPick(i)}>
          <i aria-hidden="true" />{c.name}
        </button>
      ))}
    </div>
  );
}

function Story({ set, promo, paper, onPaper }) {
  return (
    <div className="chs-story" key={set.id}>
      <div className="chs-setno">Set No. {String(set.number).padStart(2, '0')}</div>
      <h1 className="chs-name">{set.name}</h1>
      <p className="chs-desc">{set.description}</p>
      <div className="chs-price">
        {set.fullHouse ? <span><del>{naira(set.regularPrice)}</del> <b>{naira(set.fromPrice)}</b> per 60-minute session · {set.discountPct}% off</span> : set.options.length > 1
          ? set.options.map((o) => <span key={o.serviceId}><b>{naira(o.price)}</b> {set.sides ? o.label : o.label.toLowerCase()}</span>)
          : <span><b>{naira(set.fromPrice)}</b> per 60-minute session</span>}
      </div>
      {paperMaskOf(set.photo) && <PaperSwatches value={paper} onPick={onPaper} />}
      {promo && <div className="chs-promo-note">{promo.label}, until {dayParts(promo.until).num} {dayParts(promo.until).mon}</div>}
    </div>
  );
}

function Filmstrip({ sets, index, onPick, avail, chosen }) {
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
        const n = chosen?.get(s.id) ?? 0;
        return (
          <button type="button" key={s.id} className={`chs-thumb${i === index ? ' on' : ''}`} onClick={() => onPick(i)}
            aria-current={i === index ? 'true' : undefined} style={{ '--thumb-accent': s.accent ?? FALLBACK_ACCENT }}>
            <span className="chs-thumb-img" style={{ backgroundImage: s.photo ? `url("${s.photo}")` : undefined }}>
              <Paper photo={s.photo} />
              {n > 0 && <span className="chs-thumb-check" aria-label={`${n} in your booking`}>✓{n > 1 ? ` ${n}` : ''}</span>}
            </span>
            <span className="chs-thumb-name">{s.name}</span>
            <span className="chs-thumb-price">{full ? 'Fully booked' : `${s.options.length > 1 ? 'from ' : ''}${naira(s.fromPrice)}`}</span>
          </button>
        );
      })}
    </nav>
  );
}

// ------------------------------------------------------------------ the booking card
const dayNumber = (date) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const daysBetween = (a, b) => Math.round(dayNumber(b) - dayNumber(a));
const utcNoon = (date) => new Date(`${date}T12:00:00Z`);
const monthName = (date, style = 'long', year = true) =>
  utcNoon(date).toLocaleDateString('en-GB', { month: style, ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
/** 'December 2026', or 'Dec – Jan 2027' when the week runs into the next month. */
function weekTitle(first, last) {
  if (first.slice(0, 7) === last.slice(0, 7)) return monthName(first);
  return `${monthName(first, 'short', first.slice(0, 4) !== last.slice(0, 4))} – ${monthName(last, 'short')}`;
}
const addMonths = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const k = y * 12 + (m - 1) + n;
  return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
};
const Chevron = ({ left }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={left ? 'M14.5 6l-6 6 6 6' : 'M9.5 6l6 6-6 6'} />
  </svg>
);
const CalendarIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <rect x="3.5" y="5" width="17" height="15.5" rx="3" /><path d="M3.5 10h17M8 3v4M16 3v4" />
  </svg>
);

/** Free sessions of a set on a day: a number, or undefined while it loads. */
const freeOf = (info, date, setId) => info[date]?.[setId];

/** One week of seven equal days, previous/next week arrows, and a month calendar for later dates. */
function DayPicker({ today, value, onChange, maxDays, setId, info, onNeed }) {
  const last = addDays(today, maxDays);
  const [weekStart, setWeekStart] = useState(today);
  const [calendar, setCalendar] = useState(false);
  // The strip always shows the week that holds the chosen day (weeks start today, then every 7 days).
  useEffect(() => {
    const off = daysBetween(today, value);
    const cur = daysBetween(today, weekStart);
    if (off < cur || off >= cur + 7) setWeekStart(addDays(today, Math.max(0, Math.floor(off / 7) * 7)));
  }, [today, value]);
  useEffect(() => { onNeed(weekStart, 7); }, [weekStart, onNeed]);
  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const offset = daysBetween(today, weekStart);

  return (
    <>
      <div className="chs-label row">
        <span>Day</span>
        <button type="button" className="chs-cal-link" aria-expanded={calendar} onClick={() => setCalendar(!calendar)}>
          <CalendarIcon />{calendar ? 'Close calendar' : 'Open calendar'}
        </button>
      </div>
      {!calendar && (
        <>
          <div className="chs-week-head">
            <button type="button" className="chs-step" disabled={offset <= 0} onClick={() => setWeekStart(addDays(weekStart, -7))} aria-label="Previous week"><Chevron left /></button>
            <b aria-live="polite">{weekTitle(week[0], week[6])}</b>
            <button type="button" className="chs-step" disabled={week[6] >= last} onClick={() => setWeekStart(addDays(weekStart, 7))} aria-label="Next week"><Chevron /></button>
          </div>
          <div className="chs-week" role="radiogroup" aria-label="Day">
            {week.map((d) => {
              const p = dayParts(d);
              const n = daysBetween(today, d);
              const free = freeOf(info, d, setId);
              const on = d === value;
              const out = d > last;
              const full = free === 0;
              return (
                <button type="button" role="radio" aria-checked={on} key={d} disabled={!on && (out || full)}
                  className={`chs-date${on ? ' on' : ''}${full ? ' full' : ''}`} onClick={() => onChange(d)}
                  aria-label={`${p.long}${full ? ', fully booked' : free ? `, ${free} ${free === 1 ? 'session' : 'sessions'} free` : ''}`}>
                  <span>{n === 0 ? 'Today' : n === 1 ? 'Tmrw' : p.dow}</span><b>{p.num}</b>
                  {free > 0 && <i aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </>
      )}
      {calendar && (
        <MonthCalendar today={today} last={last} value={value} setId={setId} info={info} onNeed={onNeed}
          onPick={(d) => { onChange(d); setCalendar(false); }} />
      )}
    </>
  );
}

function MonthCalendar({ today, last, value, setId, info, onNeed, onPick }) {
  const [month, setMonth] = useState(value.slice(0, 7));
  const first = `${month}-01`;
  const count = daysBetween(first, `${addMonths(month, 1)}-01`);
  useEffect(() => {
    const from = first < today ? today : first;
    const end = addDays(first, count - 1) < last ? addDays(first, count - 1) : last;
    if (end >= from) onNeed(from, daysBetween(from, end) + 1);
  }, [first, count, today, last, onNeed]);
  const lead = (utcNoon(first).getUTCDay() + 6) % 7; // Monday first
  return (
    <div className="chs-month">
      <div className="chs-month-head">
        <button type="button" className="chs-step" disabled={month <= today.slice(0, 7)} onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month"><Chevron left /></button>
        <b>{monthName(first)}</b>
        <button type="button" className="chs-step" disabled={month >= last.slice(0, 7)} onClick={() => setMonth(addMonths(month, 1))} aria-label="Next month"><Chevron /></button>
      </div>
      <div className="chs-month-grid" role="grid" aria-label={monthName(first)}>
        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((w) => <span key={w} aria-hidden="true">{w}</span>)}
        {Array.from({ length: lead }, (_, i) => <em key={`x${i}`} />)}
        {Array.from({ length: count }, (_, i) => {
          const d = addDays(first, i);
          const free = freeOf(info, d, setId);
          const off = d < today || d > last || free === 0;
          return (
            <button type="button" key={d} disabled={off && d !== value} onClick={() => onPick(d)}
              className={`chs-mday${d === value ? ' on' : ''}${d === today ? ' today' : ''}`}
              aria-label={`${dayParts(d).long}${free === 0 ? ', fully booked' : ''}`} aria-pressed={d === value}>
              {i + 1}{free > 0 && <i aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      <div className="chs-legend"><span><i />Times free</span><span><s>12</s>Full or closed</span></div>
    </div>
  );
}

function TimeGrid({ slots, start, hours, onPick, inPlan, tz }) {
  if (!slots) return <div className="chs-times loading" aria-busy="true">{Array.from({ length: 10 }, (_, i) => <span key={i} className="chs-time skeleton" />)}</div>;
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

/** How a booked line reads: 'Dusk', 'Flip II', 'Flip & Flip II', or 'Set · option'. */
function lineName(set, opt) {
  if (!set) return '';
  if (set.sides) return opt && opt.label === 'Both sides' ? set.sides.join(' & ') : set.name;
  return set.options.length > 1 && opt ? `${set.name} · ${opt.label}` : set.name;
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
  const [notice, setNotice] = useState(null);
  const navigate = useNavigate();
  // The time picked on the set showing now, kept for go(): moving to another set keeps it in the booking.
  const currentRef = useRef(null);
  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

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

  // Free sessions per set for a run of days (the week strip and the month calendar).
  const [dayInfo, setDayInfo] = useState({});
  const asked = useRef(new Set());
  const loadDays = useCallback((from, n) => {
    const key = `${from}|${n}`;
    if (!site || asked.current.has(key)) return;
    asked.current.add(key);
    api.get(`/api/public/${slug}/studio/days?unitId=${site.unit.id}&from=${from}&days=${n}`)
      .then((r) => setDayInfo((x) => ({ ...x, ...r.days })))
      .catch(() => asked.current.delete(key));
  }, [site, slug]);

  // Late in the day (or when today is fully booked) start on the first day that still has times.
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current || !site || date !== site.today) return;
    const setId = site.sets[index]?.id;
    if (freeOf(dayInfo, site.today, setId) !== 0) return;
    const next = Array.from({ length: 7 }, (_, i) => addDays(site.today, i)).find((d) => freeOf(dayInfo, d, setId) > 0);
    if (next) { moved.current = true; setDate(next); }
  }, [dayInfo, site, date, index]);

  const sets = site?.sets ?? [];
  const set = sets[index];

  // The Backdrop's paper colour: moves on every few seconds while the Backdrop is showing, until
  // the customer taps a colour (and never on its own with reduced motion).
  const [paper, setPaper] = useState(0);
  const [paperHeld, setPaperHeld] = useState(false);
  const showsPaper = Boolean(set && paperMaskOf(set.photo));
  useEffect(() => {
    if (!showsPaper || paperHeld || reducedMotion()) return undefined;
    const t = setInterval(() => setPaper((i) => (i + 1) % PAPER_COLOURS.length), PAPER_SECONDS * 1000);
    return () => clearInterval(t);
  }, [showsPaper, paperHeld]);
  const pickPaper = (i) => { setPaper(i); setPaperHeld(true); };
  const go = useCallback((i) => {
    if (!sets.length) return;
    const next = (i + sets.length) % sets.length;
    if (next === index) return;
    // A time already picked on this set stays in the booking when the customer moves to another set.
    const keep = currentRef.current;
    if (keep) {
      setPlan((p) => [...p, keep]);
      setNotice(keep);
    }
    setIndex(next);
    setStart(null);
    setHours(1);
  }, [sets.length, index]);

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
  const fullHouseConflict = plan.some(p => set.fullHouse || sets.find(s => s.id === p.setId)?.fullHouse);
  const inPlan = (iso) => fullHouseConflict || plan.some((p) => (p.resourceId ?? p.setId) === (set.resourceId ?? set.id) && new Date(iso) >= new Date(p.startsAt) && new Date(iso) < new Date(plusHours(p.startsAt, p.hours)));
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
  const current = start ? { setId: set.id, resourceId: set.resourceId, serviceId, startsAt: start, hours, date } : null;
  currentRef.current = plan.length < MAX_ITEMS ? current : null;
  const items = current ? [...plan, current] : plan;
  const price = priceOf(items, sets, site.package, site.depositPct);
  const full = items.length >= MAX_ITEMS;
  const addCurrent = () => {
    if (!current || full) return;
    setPlan((p) => [...p, current]);
    setNotice(current);
    setStart(null);
    setHours(1);
    // On phones the sets are behind the booking sheet: close it so the next set can be chosen.
    setSheet(false);
  };
  // Sets in the booking, with how many times each (for the ticks on the set photos).
  const chosen = new Map();
  for (const it of items) chosen.set(it.setId, (chosen.get(it.setId) ?? 0) + 1);
  // "Same time as ..." : the hours of the last set added, when this set is free then too.
  const last = plan[plan.length - 1];
  const same = (() => {
    if (current || full || !last || last.setId === set.id || last.date !== date || !daySlots) return null;
    const i = daySlots.findIndex((x) => x.startsAt === last.startsAt);
    if (i < 0 || last.hours > (opt?.maxHours ?? 11)) return null;
    for (let k = 0; k < last.hours; k += 1) if (!usable(i + k)) return null;
    const s = sets.find((x) => x.id === last.setId);
    return { startsAt: last.startsAt, hours: last.hours, name: lineName(s, s?.options.find((o) => o.serviceId === last.serviceId)) };
  })();
  const samePackage = Boolean(same && site.package && plan.every((p) => p.startsAt === same.startsAt && p.hours === same.hours)
    && new Set([...plan.map((p) => p.serviceId), serviceId]).size >= site.package.minSets);
  const noticeText = (() => {
    if (!notice) return null;
    const s = sets.find((x) => x.id === notice.setId);
    const o = s?.options.find((x) => x.serviceId === notice.serviceId);
    const d = dayParts(notice.date);
    return `${lineName(s, o)}, ${d.dow} ${d.num} ${d.mon} ${hourLabel(notice.startsAt, tz)} – ${hourLabel(plusHours(notice.startsAt, notice.hours), tz)}, is in your booking.`;
  })();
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
          {set.fullHouse && <p className="chs-hint">Full House is booked separately and holds every set for your session. The 10% discount is already included.</p>}
          {fullHouseConflict && <p className="chs-hint">Remove the existing booking selection before adding Full House or another set.</p>}
          {set.sides && (
            <p className="chs-hint">{set.sides.join(' and ')} are the two sides of one set: one customer per session, the other side is never sold to someone else.</p>
          )}

          <DayPicker today={site.today} value={date} maxDays={site.maxDaysAhead} setId={set.id} info={dayInfo} onNeed={loadDays}
            onChange={(d) => { setDate(d); setStart(null); setHours(1); }} />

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
          {same && (
            <button type="button" className="chs-same" onClick={() => { setStart(same.startsAt); setHours(same.hours); }}>
              <b>Same time as {same.name}</b>
              <span>{hourLabel(same.startsAt, tz)} – {hourLabel(plusHours(same.startsAt, same.hours), tz)}{samePackage ? ` · ${site.package.discountPct}% package price` : ''}</span>
            </button>
          )}

          {plan.length > 0 && (
            <ul className="chs-plan" aria-label="Your booking">
              {plan.map((p, k) => {
                const s = sets.find((x) => x.id === p.setId);
                const o = s?.options.find((x) => x.serviceId === p.serviceId);
                return (
                  <li key={`${p.serviceId}-${p.startsAt}`} style={{ '--thumb-accent': s?.accent ?? FALLBACK_ACCENT }}>
                    <span className="chs-plan-img" style={{ backgroundImage: s?.photo ? `url("${s.photo}")` : undefined }}><Paper photo={s?.photo} /></span>
                    <span className="chs-plan-text">
                      <b>{lineName(s, o)}</b>
                      <small>{dayParts(p.date).dow} {dayParts(p.date).num} {dayParts(p.date).mon} · {hourLabel(p.startsAt, tz)} – {hourLabel(plusHours(p.startsAt, p.hours), tz)}</small>
                    </span>
                    <span className="chs-plan-amt">{naira((o?.price ?? 0) * p.hours)}</span>
                    <button type="button" className="chs-x" onClick={() => remove(k)} aria-label={`Remove ${s?.name}`}>×</button>
                  </li>
                );
              })}
            </ul>
          )}

          <p className="chs-fine">
            Want more than one set? Pick a time here, then choose another set: each set can have its own day and time, and you pay one deposit for all of them.
            {site.package && ` Booking ${site.package.minSets}+ sets for the same hours? You get ${site.package.discountPct}% off.`}
          </p>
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
          {noticeText && <div className="chs-notice" role="status">✓ {noticeText} Choose another set or time, or continue.</div>}
          {full && <p className="chs-hint">That is the most one online booking can hold ({MAX_ITEMS}). For more, please chat with us.</p>}
          {formError && <div className="chs-error" role="alert">{formError.message}</div>}
          <div className="chs-actions">
            <button type="button" className="chs-btn ghost" disabled={!current || full || set.fullHouse} onClick={addCurrent}
              title="Keep this and choose another set or time">＋ Add another set</button>
            <button type="button" className="chs-btn" disabled={items.length === 0} onClick={() => { setFormError(null); setStep('details'); setSheet(true); }}>
              {items.length > 1 ? `Continue · ${new Set(items.map((i) => i.setId)).size > 1 ? `${new Set(items.map((i) => i.setId)).size} sets` : `${items.length} times`}` : 'Continue'}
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
                <span className="chs-plan-img" style={{ backgroundImage: l.set?.photo ? `url("${l.set.photo}")` : undefined }}><Paper photo={l.set?.photo} /></span>
                <span className="chs-plan-text">
                  <b>{lineName(l.set, l.opt)}</b>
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
    <Themed accent={showsPaper ? PAPER_COLOURS[paper].accent : set.accent} photo={set.photo} paper={PAPER_COLOURS[paper].paper}>
      <header className="chs-top">
        <Logo />
        <div className="chs-top-right">
          {site.promo && <span className="chs-promo"><i /><span className="long">{site.promo.label} · until {dayParts(site.promo.until).num} {dayParts(site.promo.until).mon}</span><span className="short">Promo till {dayParts(site.promo.until).num} {dayParts(site.promo.until).mon}</span></span>}
          {site.hours?.opens && <span className="chs-hours">Open daily · {hmLabel(site.hours.opens)} – {hmLabel(site.hours.closes)}</span>}
        </div>
      </header>
      {site.gateway === 'test' && <div className="chs-testbar">Test mode: payments are simulated and no money moves.</div>}
      <main className="chs-stage">
        <section className="chs-hero" {...swipe}>
          <Arch set={set} onPrev={() => go(index - 1)} onNext={() => go(index + 1)} />
          <Story set={set} promo={site.promo} paper={paper} onPaper={pickPaper} />
        </section>
        <Filmstrip sets={sets} index={index} onPick={go} avail={avail[date]} chosen={chosen} />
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
            {Number(b.discount) > 0 && <div className="chs-row good"><span>{b.items.some(i => i.name === 'Full House' || i.name.startsWith('Full House ·')) ? 'Full House (10% off)' : 'Multi-set package'}</span><span>−{nairaExact(b.discount)}</span></div>}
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
