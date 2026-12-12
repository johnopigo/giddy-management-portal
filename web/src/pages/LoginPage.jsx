import { useState } from 'react';
import { useSession } from '../session.jsx';
import { ErrorNote } from '../components/ui.jsx';
import { Icon } from '../components/Icon.jsx';
import { PasswordInput } from '../components/PasswordInput.jsx';

export function LoginPage() {
  const { signIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(email, password);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <div className="auth-screen">
      <div className="auth-split">
        <div className="auth-side">
          <img className="brand-logo auth-logo" src="/ora-logo.png" alt="ORÄ" />
          <h1>ORA Lifestyle and Hospitality Ltd.</h1>
          <p>Front desk, appointments, stock, sales and books for every business unit, in one place.</p>
          <ul>
            <li><Icon name="bed" size={18} /> Rooms and reservations</li>
            <li><Icon name="calendar" size={18} /> Spa and studio bookings</li>
            <li><Icon name="reports" size={18} /> Daily takings and reports</li>
          </ul>
        </div>
        <form className="auth-form" onSubmit={submit}>
          <h2>Sign in</h2>
          <p className="muted">Use the email or username and the password your administrator gave you.</p>
          <label>Email or username
            <span className="input-icon"><Icon name="mail" size={18} /><input type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></span>
          </label>
          <label>Password
            <span className="input-icon"><Icon name="lock" size={18} /><PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></span>
          </label>
          <ErrorNote error={error} />
          <button className="primary big" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </div>
    </div>
  );
}
