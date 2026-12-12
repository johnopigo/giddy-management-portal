# Installable app (PWA)

The portal can be installed on phones (Android, iPhone, iPad) and computers (Chrome, Edge, Safari on macOS)
and then opens from the home screen or desktop in its own window, with the ORA crown icon.

## What was added

| File | What it does |
| --- | --- |
| `web/public/manifest.webmanifest` | App name (ORA), icons, colours, opens full screen at `/` |
| `web/public/icons/` | 192/512 icons, maskable 192/512 (Android round/squircle shapes), 180 Apple touch icon |
| `web/public/sw.js` | Service worker. Caches the app shell only (index.html, `/assets/*`, icons, images) |
| `web/src/lib/pwa.js` | Registers the service worker (production builds only) and keeps the browser's install offer |
| `web/src/components/InstallPrompt.jsx` | "Install the ORA app" banner on the staff portal (not on the public `/book` site). On iPhone it explains Share > Add to Home Screen. "Not now" hides it for 14 days |
| `web/index.html` | Manifest link, theme colours, iOS home-screen tags |
| `server/src/app.js` | Serves `sw.js` and the manifest with `cache-control: no-cache` and the right content type |

### What is never cached

The service worker ignores `/api/*` (sign-in, sessions, every piece of data), `/files/*` (signed attachment
links), every non-GET request and other sites. Those always go to the server. Pages are fetched network-first, so
staff always get the latest version when online; offline they see the app frame and a "You're offline" message.

## Server requirements (any host)

1. **HTTPS is required.** Browsers only offer to install over HTTPS (or `localhost`). The VPS already has it via Caddy.
2. **`/sw.js` must not be long-cached.** The Node server sends `cache-control: no-cache` for it. If a CDN or proxy
   sits in front (for example Cloudflare with the orange cloud on), make sure it does not cache `/sw.js`.
3. **`/sw.js` must be served from the site root** (it is) as `text/javascript`.
4. **`/manifest.webmanifest`** is served as `application/manifest+json` (the Node server does this).

If the web build is ever served by something other than the Node server (nginx, Apache/LiteSpeed on shared
hosting), copy those rules:

```nginx
location = /sw.js { add_header Cache-Control "no-cache"; }
location = /manifest.webmanifest { add_header Cache-Control "no-cache"; types { application/manifest+json webmanifest; } }
```

```apache
# .htaccess
AddType application/manifest+json .webmanifest
<FilesMatch "^(sw\.js|manifest\.webmanifest)$">
  Header set Cache-Control "no-cache"
</FilesMatch>
```

## How to test installing it

- **Android (Chrome):** open the site, wait a few seconds; tap **Install** on the banner (or Chrome menu > *Install app* / *Add to Home screen*).
- **iPhone / iPad (Safari):** tap the **Share** button, then **Add to Home Screen**, then **Add**.
- **Computer (Chrome or Edge):** click the install icon at the right of the address bar, or **Install** on the banner.
- **Mac (Safari 17+):** File > *Add to Dock*.

Check in Chrome DevTools > Application > Manifest (no errors) and > Service workers (`sw.js` activated).

## Changing the cache rules later

Bump `VERSION` in `web/public/sw.js` only when the caching rules themselves change; old caches are then deleted.
Normal app updates need nothing: the new build is picked up on the next online visit.
