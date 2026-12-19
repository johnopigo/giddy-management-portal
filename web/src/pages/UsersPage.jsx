import { Fragment, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { useSession } from '../session.jsx';
import { hasTenantPermission } from '../lib/permissions.js';
import { Badge, ErrorNote, PageHeader, formatDateTime } from '../components/ui.jsx';
import { PasswordInput } from '../components/PasswordInput.jsx';

const STATUS_TONE = { active: 'good', pending_approval: 'warn', rejected: 'bad', revoked: 'neutral' };
const STATUS_LABEL = { active: 'Active', pending_approval: 'Awaiting partner', rejected: 'Rejected', revoked: 'Revoked' };

export function UsersPage() {
  const { me } = useSession();
  const canManage = hasTenantPermission(me, 'users.manage');
  const canAssign = hasTenantPermission(me, 'roles.assign');
  const canAssignRestricted = hasTenantPermission(me, 'roles.assign_restricted');
  const data = useLoad(async () => {
    const [users, assignments, roles, org] = await Promise.all([
      api.get('/api/users'), api.get('/api/assignments'), api.get('/api/roles'), api.get('/api/org')]);
    return { users, assignments, roles, org };
  });
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState(null);
  const [assigningFor, setAssigningFor] = useState(null);
  const [editingFor, setEditingFor] = useState(null);
  const [resettingFor, setResettingFor] = useState(null);

  const act = async (fn) => {
    setError(null);
    setNotice(null);
    try {
      await fn();
      data.reload();
    } catch (err) {
      setError(err);
    }
  };

  if (data.error) return <ErrorNote error={data.error} />;
  if (!data.data) return <p className="muted">Loading…</p>;
  const { users, assignments, roles, org } = data.data;

  return (
    <>
      <PageHeader title="Users & roles" subtitle="Accounts and the roles that give them access." />
      {notice && <div className="notice">{notice}</div>}
      <ErrorNote error={error} />
      {canManage && <CreateUser onCreated={(u, pw) => {
        setNotice(pw
          ? <>Account created for <strong>{u.email}</strong>. Temporary password: <code>{pw}</code> — share it securely; it is shown only once. They must change it when they first sign in.</>
          : <>Account created for <strong>{u.email}</strong> with the temporary password you set. They must change it when they first sign in.</>);
        data.reload();
      }} />}

      <section className="card">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Roles</th><th>Status</th><th>Last sign-in</th><th /></tr></thead>
            <tbody>
              {users.map((u) => {
                const mine = assignments.filter((a) => a.user_id === u.id && ['active', 'pending_approval'].includes(a.status));
                return (
                  <Fragment key={u.id}>
                  <tr>
                    <td>
                      <strong>{u.full_name}</strong>
                      <div className="muted small">{u.email}</div>
                      {u.username && <div className="muted small">Username: {u.username}</div>}
                      {u.must_change_password && <Badge tone="warn">Temporary password</Badge>}
                    </td>
                    <td>
                      {mine.length === 0 && <span className="muted small">No roles</span>}
                      {mine.map((a) => (
                        <div key={a.id} className="role-line">
                          {a.role_name}{a.business_unit_name ? ` · ${a.business_unit_name}` : ''}{a.department_name ? ` · ${a.department_name}` : ''}{' '}
                          <Badge tone={STATUS_TONE[a.status]}>{STATUS_LABEL[a.status]}</Badge>
                          {canAssign && (!a.role_is_restricted || (canAssignRestricted && u.id !== me.user.id)) && (
                            <button className="link small" onClick={() => act(() => api.post(`/api/assignments/${a.id}/revoke`))}>Revoke</button>
                          )}
                        </div>
                      ))}
                    </td>
                    <td>
                      {u.is_active ? <Badge tone="good">Active</Badge> : <Badge tone="neutral">Deactivated</Badge>}
                      {u.is_protected && <Badge tone="accent">Protected</Badge>}
                      {u.lockout_until && new Date(u.lockout_until) > new Date() && <Badge tone="bad">Locked</Badge>}
                    </td>
                    <td className="small">{formatDateTime(u.last_login_at)}</td>
                    <td className="actions-cell">
                      {canManage && (
                        <button className="link" onClick={() => { setAssigningFor(null); setResettingFor(null); setEditingFor(editingFor === u.id ? null : u.id); }}>Edit sign-in details</button>
                      )}
                      {canAssign && u.id !== me.user.id && <button className="link" onClick={() => { setEditingFor(null); setResettingFor(null); setAssigningFor(assigningFor === u.id ? null : u.id); }}>Assign role</button>}
                      {canManage && u.id !== me.user.id && (
                        <button className="link" onClick={() => { setAssigningFor(null); setEditingFor(null); setResettingFor(resettingFor === u.id ? null : u.id); }}>Reset password</button>
                      )}
                      {canManage && u.id !== me.user.id && (!u.is_protected || canAssignRestricted) && (
                        <>
                          <button className="link" onClick={() => act(() => api.patch(`/api/users/${u.id}`, { isActive: !u.is_active, rowVersion: u.row_version }))}>
                            {u.is_active ? 'Deactivate' : 'Reactivate'}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                  {editingFor === u.id && (
                    <tr>
                      <td colSpan={5}>
                        <EditCredentials
                          user={u}
                          isSelf={u.id === me.user.id}
                          onCancel={() => setEditingFor(null)}
                          onDone={(msg) => { setEditingFor(null); setError(null); setNotice(msg); data.reload(); }}
                        />
                      </td>
                    </tr>
                  )}
                  {resettingFor === u.id && (
                    <tr>
                      <td colSpan={5}>
                        <ResetPassword
                          user={u}
                          onClose={() => setResettingFor(null)}
                          onReset={() => data.reload()}
                        />
                      </td>
                    </tr>
                  )}
                  {assigningFor === u.id && (
                    <tr>
                      <td colSpan={5}>
                        <AssignRole
                          user={u} roles={roles} org={org}
                          canAssignRestricted={canAssignRestricted}
                          onError={setError}
                          onDone={(a) => {
                            setAssigningFor(null);
                            setNotice(a.status === 'pending_approval'
                              ? `${a.role_name} in ${a.business_unit_name} was requested. It takes effect once the unit's partner approves it.`
                              : `${a.role_name} granted to ${u.full_name}.`);
                            data.reload();
                          }}
                        />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/** Asks first, then generates a temporary password and shows it once, right under the user's row. */
function ResetPassword({ user, onClose, onReset }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [password, setPassword] = useState(null);
  const [copied, setCopied] = useState(false);
  const name = user.full_name || user.email;

  const reset = async () => {
    setBusy(true);
    setError(null);
    try {
      const { temporaryPassword } = await api.post(`/api/users/${user.id}/reset-password`);
      setPassword(temporaryPassword);
      onReset();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  if (password) {
    return (
      <div className="assign-form">
        <strong>Password reset for {name}</strong>
        <p>New temporary password (shown only once, so copy it now):</p>
        <p><code style={{ fontSize: '1.05rem', userSelect: 'all' }}>{password}</code>{' '}
          <button type="button" className="secondary small" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        </p>
        <p className="muted small">
          Give it to {name} privately. They have been signed out on every device. When they next sign in with
          {user.username ? <> their email or username (<strong>{user.username}</strong>)</> : <> <strong>{user.email}</strong></>} and
          this password, they must choose a new password before they can continue.
        </p>
        <div className="row"><button type="button" className="primary" onClick={onClose}>Done</button></div>
      </div>
    );
  }

  return (
    <div className="assign-form">
      <strong>Reset password for {name}?</strong>
      <p className="muted small">
        This replaces their current password with a new temporary password that is shown to you once.
        They will be signed out on every device and must set a new password at their next sign-in.
        To type the temporary password yourself instead, use Edit sign-in details.
      </p>
      <ErrorNote error={error} />
      <div className="row">
        <button type="button" className="primary" onClick={reset} disabled={busy}>{busy ? 'Resetting…' : 'Reset password'}</button>
        <button type="button" className="secondary" onClick={onClose} disabled={busy}>Cancel</button>
      </div>
    </div>
  );
}

const EMPTY_NEW_USER = { email: '', fullName: '', username: '', temporaryPassword: '' };

function CreateUser({ onCreated }) {
  const [form, setForm] = useState(EMPTY_NEW_USER);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { user, temporaryPassword } = await api.post('/api/users', form);
      setForm(EMPTY_NEW_USER);
      onCreated(user, temporaryPassword);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card" onSubmit={submit}>
      <h2>Onboard a user</h2>
      <div className="row wrap">
        <label className="grow">Full name<input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} required /></label>
        <label className="grow">Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
        <label className="grow">Username (optional)<input value={form.username} autoCapitalize="none" autoComplete="off" onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>
        <label className="grow">Temporary password<PasswordInput autoComplete="new-password" value={form.temporaryPassword} placeholder="Leave blank to generate one" onChange={(e) => setForm({ ...form, temporaryPassword: e.target.value })} /></label>
        <button className="primary align-end" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
      </div>
      <p className="muted small">The user signs in with the email or username and this temporary password, and must choose a new password straight away. Passwords need at least 10 characters with letters and numbers.</p>
      <ErrorNote error={error} />
    </form>
  );
}

function EditCredentials({ user, isSelf, onDone, onCancel }) {
  const [form, setForm] = useState({ fullName: user.full_name, email: user.email, username: user.username ?? '', temporaryPassword: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const pw = form.temporaryPassword;
      if (pw && (pw.length < 10 || !/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw))) {
        throw new Error('Password must be at least 10 characters and contain letters and numbers.');
      }
      const changes = {};
      if (form.fullName.trim() !== user.full_name) changes.fullName = form.fullName;
      if (form.email.trim().toLowerCase() !== user.email.toLowerCase()) changes.email = form.email.trim();
      if (form.username.trim() !== (user.username ?? '')) changes.username = form.username.trim();
      if (Object.keys(changes).length) await api.patch(`/api/users/${user.id}`, { ...changes, rowVersion: user.row_version });
      if (form.temporaryPassword) await api.post(`/api/users/${user.id}/set-password`, { temporaryPassword: form.temporaryPassword });
      if (!Object.keys(changes).length && !form.temporaryPassword) return onCancel();
      onDone(form.temporaryPassword
        ? `Saved ${form.fullName}'s sign-in details. They have been signed out and must change the temporary password when they next sign in.`
        : `Saved ${form.fullName}'s sign-in details.`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="assign-form" onSubmit={submit}>
      <div className="row wrap">
        <label className="grow">Full name<input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} required /></label>
        <label className="grow">Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
        <label className="grow">Username<input value={form.username} autoCapitalize="none" autoComplete="off" placeholder="None" onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>
        {!isSelf && (
          <label className="grow">New temporary password<PasswordInput autoComplete="new-password" value={form.temporaryPassword} placeholder="Leave blank to keep the current one" onChange={(e) => setForm({ ...form, temporaryPassword: e.target.value })} /></label>
        )}
      </div>
      <div className="row">
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
      <p className="muted small full">
        {isSelf
          ? 'To change your own password, use Change password in your user menu.'
          : 'A new temporary password signs them out everywhere; they must replace it at their next sign-in. Passwords are stored encrypted and are never shown again.'}
      </p>
      <ErrorNote error={error} />
    </form>
  );
}

function AssignRole({ user, roles, org, canAssignRestricted, onDone, onError }) {
  const assignable = roles.filter((r) => !r.is_restricted || canAssignRestricted);
  const [roleId, setRoleId] = useState(assignable[0]?.id ?? '');
  const [businessUnitId, setBusinessUnitId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const role = roles.find((r) => r.id === roleId);
  const units = useMemo(
    () => org.businessUnits.filter((bu) => !role?.partnership_only || bu.management_model === 'partnership'),
    [org, role]);
  const unit = org.businessUnits.find((bu) => bu.id === businessUnitId);
  const needsUnit = role && role.scope_level !== 'tenant';
  const needsDept = role?.scope_level === 'department';
  const needsApproval = unit?.management_model === 'partnership' && !role?.is_restricted
    && role?.permissions.some((p) => p.startsWith('fin.') || p.startsWith('cfg.'));

  const submit = async (e) => {
    e.preventDefault();
    try {
      onDone(await api.post('/api/assignments', {
        userId: user.id, roleId,
        businessUnitId: needsUnit ? businessUnitId : null,
        departmentId: needsDept ? departmentId : null,
      }));
    } catch (err) {
      onError(err);
    }
  };

  return (
    <form className="assign-form row wrap" onSubmit={submit}>
      <label>Role
        <select value={roleId} onChange={(e) => { setRoleId(e.target.value); setBusinessUnitId(''); setDepartmentId(''); }}>
          {assignable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>
      {needsUnit && (
        <label>Business unit
          <select value={businessUnitId} onChange={(e) => { setBusinessUnitId(e.target.value); setDepartmentId(''); }} required>
            <option value="">Choose…</option>
            {units.map((bu) => <option key={bu.id} value={bu.id}>{bu.name}</option>)}
          </select>
        </label>
      )}
      {needsDept && (
        <label>Department
          <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} required>
            <option value="">Choose…</option>
            {org.departments.filter((d) => d.business_unit_id === businessUnitId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
      )}
      <button className="primary align-end">Assign</button>
      <p className="muted small full">
        {role?.description}
        {needsApproval && <strong> This grant includes finance or configuration access in a partnership unit, so the unit's partner must approve it.</strong>}
      </p>
    </form>
  );
}
