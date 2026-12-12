import { useEffect, useState } from 'react';
import { canPromptInstall, isIosSafari, isStandalone, promptInstall, subscribeInstall } from '../lib/pwa.js';

const DISMISS_KEY = 'ora-install-dismissed-at';
const DISMISS_DAYS = 14;

function recentlyDismissed() {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return Date.now() - at < DISMISS_DAYS * 86_400_000;
  } catch {
    return false;
  }
}

/** A small banner offering to install the portal on this phone or computer. */
export function InstallPrompt() {
  const [canInstall, setCanInstall] = useState(canPromptInstall);
  const [hidden, setHidden] = useState(() => isStandalone() || recentlyDismissed());
  const ios = !isStandalone() && isIosSafari();

  useEffect(() => subscribeInstall(() => setCanInstall(canPromptInstall())), []);

  if (hidden || (!canInstall && !ios)) return null;

  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* private mode */ }
    setHidden(true);
  };

  return (
    <div className="install-banner no-print" role="region" aria-label="Install the ORA app">
      <img src="/icons/icon-192.png" alt="" width="40" height="40" />
      <div className="install-text">
        <strong>Install the ORA app</strong>
        {canInstall
          ? <span>Open the portal from your home screen or desktop, like any other app.</span>
          : <span>Tap the Share button, then <b>Add to Home Screen</b>.</span>}
      </div>
      <div className="install-actions">
        {canInstall && (
          <button type="button" className="primary" onClick={async () => { if ((await promptInstall()) !== 'accepted') dismiss(); else setHidden(true); }}>
            Install
          </button>
        )}
        <button type="button" className="secondary" onClick={dismiss} aria-label="Not now">Not now</button>
      </div>
    </div>
  );
}
