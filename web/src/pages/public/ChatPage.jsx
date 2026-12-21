import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api.js';
import './chat.css';

// The ORÄ Content Haus chat page (/chat). Social media ads link here, with ?from=tiktok (or facebook,
// instagram…) so the studio knows where the customer came from. The big button opens WhatsApp with
// the studio's number and a ready-made message; staff agree the details there and then send the
// booking page link. Each tap on the button is counted per platform (a count, nothing personal).

const PLATFORMS = {
  tiktok: 'TikTok', facebook: 'Facebook', fb: 'Facebook', instagram: 'Instagram', ig: 'Instagram', youtube: 'YouTube',
  snapchat: 'Snapchat', x: 'X', twitter: 'X', google: 'Google', whatsapp: 'WhatsApp',
};
const SETS = ['russet', 'moss', 'dusk', 'halo', 'ivory', 'nook'];

const ICONS = {
  whatsapp: <path fill="currentColor" stroke="none" d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.2h.01c5.46 0 9.91-4.45 9.91-9.91A9.85 9.85 0 0 0 12.04 2Zm0 18.15h-.01a8.2 8.2 0 0 1-4.19-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.24 8.24 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.25-8.24a8.2 8.2 0 0 1 8.24 8.25c0 4.54-3.7 8.23-8.24 8.23Zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.13-.16.25-.64.81-.79.97-.14.17-.29.19-.54.06-.25-.12-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.01-.38.11-.51.11-.11.25-.29.37-.43.13-.15.17-.25.25-.42.08-.16.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43h-.48a.92.92 0 0 0-.66.31c-.23.25-.87.85-.87 2.07 0 1.22.89 2.4 1.01 2.56.12.17 1.75 2.67 4.24 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.15-1.18-.06-.1-.22-.16-.47-.29Z" />,
  chat: <><path d="M20.5 12a8.5 8.5 0 0 1-12.3 7.6L3.5 21l1.4-4.4A8.5 8.5 0 1 1 20.5 12Z" /></>,
  link: <><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1" /><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" /></>,
  card: <><rect x="3" y="5.5" width="18" height="13" rx="2.5" /><path d="M3 10h18M7 15h4" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  pin: <><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.3" /></>,
  arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
};
const Icon = ({ name, className = '' }) => (
  <svg className={`ct-icon ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>
);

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

/** +2349100064877 → +234 910 006 4877 (Nigerian numbers); other numbers keep their digits. */
const pretty = (d) => (d.startsWith('234') && d.length === 13 ? `+234 ${d.slice(3, 6)} ${d.slice(6, 9)} ${d.slice(9)}` : `+${d}`);

/** 08:00 → 8am, 18:00 → 6pm, 13:30 → 1:30pm. */
const clock = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  const h12 = h % 12 || 12;
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 || h === 24 ? 'am' : 'pm'}`;
};

export function ChatPage() {
  useDisplayFont();
  const params = useParams();
  const [search] = useSearchParams();
  const from = (search.get('from') ?? search.get('utm_source') ?? '').trim().toLowerCase().slice(0, 40);
  const platform = PLATFORMS[from];
  const [slug, setSlug] = useState(params.slug ?? null);
  const [site, setSite] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => { document.title = 'Chat with ORÄ Content Haus'; }, []);
  useEffect(() => {
    if (params.slug) { setSlug(params.slug); return; }
    api.get('/api/public/_site').then((r) => setSlug(r.slug), setError);
  }, [params.slug]);
  useEffect(() => {
    if (!slug) return;
    const unit = search.get('unit');
    api.get(`/api/public/${slug}/chat${unit ? `?unitId=${encodeURIComponent(unit)}` : ''}`).then(setSite, setError);
  }, [slug, search]);

  const message = platform
    ? `Hello ORÄ Content Haus! I saw your ${platform} ad and I would like to book a shoot.`
    : 'Hello ORÄ Content Haus! I would like to book a shoot.';
  const wa = site?.whatsapp ? `https://wa.me/${site.whatsapp}?text=${encodeURIComponent(message)}` : null;
  const bookHref = slug ? `/book/${slug}/studio${site?.unit ? `?unit=${site.unit.id}` : ''}` : '/studio';

  // Counted on the way out; the chat opens whether or not the count gets through.
  const counted = () => {
    if (!slug || !site) return;
    fetch(`/api/public/${slug}/chat/tap`, {
      method: 'POST', keepalive: true, credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'ora' },
      body: JSON.stringify({ unitId: site.unit.id, from: from || null }),
    }).catch(() => {});
  };

  return (
    <div className="ct">
      <div className="ct-bg" aria-hidden="true">
        <img src="/gateway/content-haus.jpg" alt="" fetchpriority="high" />
        <div className="ct-veil" />
      </div>

      <header className="ct-top">
        <span className="ct-logo">
          <img src="/ora-logo.png" alt="ORÄ" />
          <span><em>Content Haus</em></span>
        </span>
        <span className="ct-where"><Icon name="pin" /> Yenagoa</span>
      </header>

      <main className="ct-main">
        <section className="ct-card" aria-labelledby="ct-title">
          <p className="ct-eyebrow"><i /> {platform ? `Hello from ${platform}` : 'Welcome to ORÄ Content Haus'}</p>
          <h1 id="ct-title" className="ct-title"><span>Let&rsquo;s plan</span> <span>your shoot.</span></h1>
          <p className="ct-blurb">
            Styled photo and video sets, booked by the hour. Send us a message: we will help you choose the set
            and the time, then send you a link to book.
          </p>

          <div className="ct-sets" aria-hidden="true">
            {SETS.map((s, i) => <img key={s} src={`/content-haus/sets/${s}.jpg`} alt="" style={{ '--i': i }} />)}
          </div>

          {wa ? (
            <a className="ct-wa" href={wa} target="_blank" rel="noreferrer" onClick={counted}>
              <Icon name="whatsapp" />
              <span>Chat with us on WhatsApp</span>
            </a>
          ) : (
            <span className="ct-wa off" aria-disabled="true">
              {error ? (error.message ?? 'Chat is not available right now.') : site ? 'WhatsApp chat opens soon' : 'Loading…'}
            </span>
          )}
          {site?.whatsapp && (
            <p className="ct-number">or call <a href={`tel:+${site.whatsapp}`}>{pretty(site.whatsapp)}</a></p>
          )}

          <ol className="ct-steps">
            <li><Icon name="chat" /><span><b>Chat with us</b> about your idea and date</span></li>
            <li><Icon name="link" /><span><b>Get your booking link</b> from our team</span></li>
            <li><Icon name="card" /><span><b>Pay 75%</b> to hold your time, the rest at the studio</span></li>
          </ol>

          <div className="ct-more">
            {site?.hours?.opens && <span><Icon name="clock" /> Open daily, {clock(site.hours.opens)} to {clock(site.hours.closes)}</span>}
            {(site?.bookingOpen ?? true) && (
              <a href={bookHref}>See sets and prices <Icon name="arrow" /></a>
            )}
          </div>
        </section>
      </main>

      <footer className="ct-foot">ORA Lifestyle and Hospitality Ltd.</footer>
    </div>
  );
}
