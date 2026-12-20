import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { useLoad } from '../../lib/useLoad.js';
import './gateway.css';

// The public front door at /book/:slug. Each ORA service is a tab; picking one fades the whole page
// to that service's photo and colour, and its button goes straight to that service's booking page.
// A service shows here even when it is not open online yet, so guests can see everything ORA offers:
// its button then says booking opens soon, and lights up by itself once the unit is turned on.

const SERVICES = [
  {
    key: 'content-haus',
    type: 'content_studio',
    tab: 'Content Haus',
    name: 'ORÄ Content Haus',
    photo: '/gateway/content-haus.jpg',
    accent: '#b15f3e',
    title: ['Step onto a set made', 'for your best content.'],
    blurb: 'Styled photo and video sets, booked by the hour. Bring your camera and your ideas. The scene is ready.',
    facts: [['clock', 'Book by the hour'], ['layers', 'Mix sets in one session'], ['card', 'Pay 75% online, the rest at the studio']],
    cta: 'Book a set',
    href: (slug, id) => `/book/${slug}/studio?unit=${id}`,
  },
  {
    key: 'apartments',
    type: 'apartments',
    tab: 'Apartments',
    name: 'Giddy Luxury Apartments',
    photo: '/gateway/apartments.jpg',
    accent: '#93703a',
    title: ['Stay a little longer.', 'Live a little better.'],
    blurb: 'Serviced apartments by the night, with the calm and comfort of home and the care of a hotel.',
    facts: [['moon', 'Stay by the night'], ['bed', 'Choose your apartment'], ['card', 'Secure deposit online']],
    cta: 'Check dates',
    href: (slug, id) => `/book/${slug}/stay?unit=${id}`,
  },
  {
    key: 'spa',
    type: 'spa',
    tab: 'Spa',
    name: 'ORÄ Spa',
    photo: '/gateway/spa.jpg',
    accent: '#627d5c',
    title: ['Slow down.', 'You have earned it.'],
    blurb: 'Massages, facials and more, at a time that suits you. Leave the day at the door.',
    facts: [['leaf', 'Choose your treatment'], ['clock', 'Pick a free time'], ['card', 'Pay securely online']],
    cta: 'Book a treatment',
    href: (slug, id) => `/book/${slug}/u/${id}`,
  },
];

const ICONS = {
  'content-haus': <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5 15.5 10M20.5 12l-7 .5M16 19.5 12 14M7 19 9.5 12.5M3.6 10.5 9.5 11M7.5 4.8l3 6" /></>,
  apartments: <><path d="M3 20.5h18M5 20.5V9l7-5 7 5v11.5" /><path d="M9.5 20.5v-5h5v5" /></>,
  spa: <><path d="M12 20c-4.5 0-8-3-8-7 2.5 0 5 1 6.5 3C10 11 11 7 12 4.5c1 2.5 2 6.5 1.5 11.5C15 14 17.5 13 20 13c0 4-3.5 7-8 7Z" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  layers: <><path d="m12 4 8.5 4.5L12 13 3.5 8.5 12 4Z" /><path d="m3.5 12.5 8.5 4.5 8.5-4.5M3.5 16.5 12 21l8.5-4.5" /></>,
  card: <><rect x="3" y="5.5" width="18" height="13" rx="2.5" /><path d="M3 10h18M7 15h4" /></>,
  moon: <><path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10Z" /></>,
  bed: <><path d="M3 18.5V6M3 15h18v3.5M21 15v-3a3 3 0 0 0-3-3h-7v6" /><circle cx="7" cy="11.5" r="1.8" /></>,
  leaf: <><path d="M5 19C5 10 10 5 20 4c0 10-5 15-14 15" /><path d="M5 19 13 11" /></>,
  arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
};
const Icon = ({ name, className = '' }) => (
  <svg className={`gw-icon ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>
);

/** Same display font as the Content Haus page, loaded only on the public pages. */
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

/** The services to show: ORA's own three, then any other unit that takes bookings online. */
function servicesFor(units) {
  const list = SERVICES.map((s) => ({ ...s, unit: units?.find((u) => u.unit_type === s.type) ?? null }));
  for (const u of units ?? []) {
    if (SERVICES.some((s) => s.type === u.unit_type)) continue;
    list.push({
      key: `unit-${u.id}`, type: u.unit_type, tab: u.name, name: u.name, photo: null, accent: '#8a6a3a',
      title: [u.name], blurb: 'Book online in a few minutes.', facts: [['clock', 'Pick a time'], ['card', 'Pay securely online']],
      cta: 'Book now', href: (slug, id) => `/book/${slug}/u/${id}`, unit: u,
    });
  }
  return list;
}

/** Moves the highlight pill under the chosen tab, and keeps that tab in view when the bar scrolls. */
function usePill(listRef, index) {
  const [pill, setPill] = useState(null);
  const measure = useCallback(() => {
    const el = listRef.current?.children[index + 1]; // child 0 is the pill itself
    if (el) setPill({ left: el.offsetLeft, width: el.offsetWidth });
  }, [listRef, index]);
  useLayoutEffect(() => {
    measure();
    const el = listRef.current?.children[index + 1];
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [measure, index, listRef]);
  useEffect(() => {
    const ro = new ResizeObserver(measure);
    if (listRef.current) ro.observe(listRef.current);
    document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [measure, listRef]);
  return pill;
}

export function Gateway() {
  useDisplayFont();
  const { slug } = useParams();
  const [params, setParams] = useSearchParams();
  const site = useLoad(() => api.get(`/api/public/${slug}`), [slug]);
  const services = servicesFor(site.data?.units);
  const wanted = params.get('service');
  const firstOpen = services.findIndex((s) => s.unit);
  const fromUrl = services.findIndex((s) => s.key === wanted);
  const [chosen, setChosen] = useState(null);
  const index = chosen ?? (fromUrl >= 0 ? fromUrl : Math.max(firstOpen, 0));
  const active = services[index] ?? services[0];
  const listRef = useRef(null);
  const pill = usePill(listRef, index);

  useEffect(() => { document.title = `${active.name} · Book online · ORÄ`; }, [active.name]);

  const choose = (i) => {
    setChosen(i);
    setParams((p) => { const n = new URLSearchParams(p); n.set('service', services[i].key); return n; }, { replace: true });
  };
  const onKey = (e) => {
    const last = services.length - 1;
    const to = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const i = (to + services.length) % services.length;
    choose(i);
    listRef.current?.children[i + 1]?.focus();
  };

  const loading = !site.data && !site.error;
  const open = Boolean(active.unit);

  return (
    <div className="gw" style={{ '--accent': active.accent }}>
      <div className="gw-bg" aria-hidden="true">
        {services.filter((s) => s.photo).map((s) => (
          <img key={s.key} src={s.photo} alt="" className={s.key === active.key ? 'on' : ''} fetchpriority={s.key === active.key ? 'high' : 'low'} />
        ))}
        <div className="gw-veil" />
        <div className="gw-grain" />
      </div>

      <header className="gw-top">
        <Link className="gw-logo" to={`/book/${slug}`}>
          <img src="/ora-logo.png" alt="" />
          <span>ORA Lifestyle <em>&amp;</em> Hospitality</span>
        </Link>
        <span className="gw-secure"><Icon name="card" /> Secure online booking</span>
      </header>
      {site.data?.gateway === 'test' && <div className="gw-testbar">Test mode: payments are simulated and no money moves.</div>}

      <main className="gw-main">
        <p className="gw-eyebrow"><i /> Welcome to ORÄ</p>
        <div className="gw-proof">
          <span className="gw-faces" aria-hidden="true">
            {services.filter((s) => s.photo).map((s) => <img key={s.key} src={s.photo} alt="" />)}
          </span>
          Create, stay and unwind, all in one place in Yenagoa
        </div>

        <h1 className="gw-title" key={active.key} aria-live="polite">
          {active.title.map((line, i) => <span key={i} style={{ '--i': i }}>{line}</span>)}
        </h1>

        <section className="gw-card" aria-label="Choose a service">
          <div className="gw-tabs" role="tablist" aria-label="ORA services" ref={listRef} onKeyDown={onKey}>
            <span className="gw-pill" aria-hidden="true" style={pill ? { transform: `translateX(${pill.left}px)`, width: pill.width } : { opacity: 0 }} />
            {services.map((s, i) => (
              <button key={s.key} type="button" role="tab" id={`gw-tab-${s.key}`} aria-controls="gw-panel"
                aria-selected={i === index} tabIndex={i === index ? 0 : -1}
                className={`gw-tab${i === index ? ' on' : ''}`} onClick={() => choose(i)}>
                <Icon name={ICONS[s.key] ? s.key : 'clock'} />
                <span>{s.tab}</span>
                {!s.unit && !loading && <small>Soon</small>}
              </button>
            ))}
          </div>

          <div className="gw-panel" id="gw-panel" role="tabpanel" aria-labelledby={`gw-tab-${active.key}`} key={active.key}>
            <div className="gw-panel-text">
              <h2>{active.name}</h2>
              <p>{active.blurb}</p>
            </div>
            <ul className="gw-facts">
              {active.facts.map(([icon, text]) => <li key={text}><Icon name={icon} /><span>{text}</span></li>)}
            </ul>
            {open ? (
              <Link className="gw-cta" to={active.href(slug, active.unit.id)}>
                {active.cta} <Icon name="arrow" />
              </Link>
            ) : (
              <span className="gw-cta off" aria-disabled="true">{loading ? 'Loading…' : 'Online booking opens soon'}</span>
            )}
          </div>
          {site.error && <p className="gw-error" role="alert">{site.error.message ?? 'Booking is not available right now.'}</p>}
        </section>
      </main>

      <footer className="gw-foot">Payments are processed securely by Paystack. Your card details never reach us.</footer>
    </div>
  );
}
