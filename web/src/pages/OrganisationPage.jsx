import { useState } from 'react';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { useSession } from '../session.jsx';
import { Badge, ErrorNote, PageHeader, formatDateTime } from '../components/ui.jsx';
import { UNIT_TYPE_LABELS, unitAccess, isITAdministrator } from '../lib/permissions.js';

export function OrganisationPage() {
  const { me, refresh } = useSession();
  // The System Owner and the IT Administrator switch businesses on and off.
  const canSwitch = me.assignments.some((a) => ['SYSTEM_OWNER', 'IT_ADMIN'].includes(a.role_code) && a.status === 'active');
  const org = useLoad(() => api.get(canSwitch ? '/api/org?includeHidden=1' : '/api/org'), [canSwitch]);
  const [selected, setSelected] = useState(null);
  const [visibilityError, setVisibilityError] = useState(null);
  const [savingId, setSavingId] = useState(null);

  if (org.error) return <ErrorNote error={org.error} />;
  if (!org.data) return <p className="muted">Loading…</p>;
  const { businessUnits, branches, departments } = org.data;
  const branchName = (id) => branches.find((b) => b.id === id)?.name ?? '';
  const changeVisibility = async (unit, visible) => {
    setSavingId(unit.id);
    setVisibilityError(null);
    try {
      await api.put(`/api/org/business-units/${unit.id}/visibility`, { visible });
      await Promise.all([org.reload(), refresh()]);
    } catch (err) { setVisibilityError(err); }
    finally { setSavingId(null); }
  };
  const changeOnline = async (unit, on) => {
    setSavingId(unit.id);
    setVisibilityError(null);
    try {
      await api.put(`/api/org/business-units/${unit.id}/online-booking`, { enabled: on });
      await org.reload();
    } catch (err) { setVisibilityError(err); }
    finally { setSavingId(null); }
  };

  return (
    <>
      <PageHeader title="Organisation" subtitle="Switch businesses on and off, departments and unit settings." />
      {canSwitch && <section className="card" id="business-switches" style={{ marginBottom: 20 }}>
        <h2>Switch businesses on and off</h2>
        <p className="muted small">
          <strong>In the portal</strong> turns a business on or off for the whole system: when it is off, staff do not see it,
          it is left out of regular reports and guests cannot book it. IT Administrators can still inspect it. Its records, permissions and settings are kept.{' '}
          <strong>Online booking</strong> only decides whether guests can book and pay for it on the public booking page.
          A business needs both switched on to take online bookings.
        </p>
        <ErrorNote error={visibilityError} />
        {businessUnits.map((unit) => {
          const canSetOnline = unit.portal_visible && unit.can_set_online;
          return <div key={unit.id} className="row spread" style={{ padding: '10px 0', borderBottom: '1px solid var(--border, #e5e7eb)', flexWrap: 'wrap', gap: 12 }}>
            <span><strong>{unit.name}</strong><span className="muted small" style={{ display: 'block' }}>
              {!unit.portal_visible ? 'Off: hidden from regular staff, reports and guests'
                : unit.online_enabled ? 'On, and taking online bookings' : 'On in the portal; online booking is off'}
            </span></span>
            <span className="row" style={{ gap: 20 }}>
              <label className="row" style={{ gap: 8, flexDirection: 'row', alignItems: 'center', margin: 0 }}>
                <input type="checkbox" checked={unit.portal_visible} disabled={savingId !== null} onChange={(e) => changeVisibility(unit, e.target.checked)} aria-label={`${unit.name} in the portal`} />
                In the portal: {unit.portal_visible ? 'On' : 'Off'}
              </label>
              <label className="row" style={{ gap: 8, flexDirection: 'row', alignItems: 'center', margin: 0 }} title={unit.portal_visible ? (canSetOnline ? '' : "This unit's own team sets this.") : 'Switch it on in the portal first.'}>
                <input type="checkbox" checked={unit.portal_visible && unit.online_enabled} disabled={savingId !== null || !canSetOnline} onChange={(e) => changeOnline(unit, e.target.checked)} aria-label={`${unit.name} online booking`} />
                Online booking: {unit.portal_visible && unit.online_enabled ? 'On' : 'Off'}
              </label>
            </span>
          </div>;
        })}
      </section>}
      {me.user.public_slug && (
        <div className="card">
          <strong>Online booking page:</strong>{' '}
          <a href={`/book/${me.user.public_slug}`} target="_blank" rel="noreferrer">{window.location.origin}/book/{me.user.public_slug}</a>
          <p className="muted small">Guests book rooms, Spa treatments and Studio hire there. Each unit appears once its
            Online booking switch is on (above, or <code>online.enabled</code> set to <code>true</code> in its settings below); <code>online.deposit_pct</code>,
            <code> online.hold_minutes</code> and <code>online.cancel_hours</code> set the deposit, how long an unpaid booking is held,
            and how late guests may cancel online. Limits against bookings that are never paid: <code>online.max_open_per_guest</code>
            (unpaid bookings one guest or address may have open), <code>online.max_unpaid_holds</code> (unpaid holds a unit keeps at
            once), <code>online.max_nights</code> and <code>online.max_days_ahead</code>. Spa and Studio services also need "Bookable
            online" ticked; give them a deposit so free bookings cannot fill the diary.</p>
        </div>
      )}
      <div className="grid-2">
        {businessUnits.filter((bu) => bu.portal_visible || isITAdministrator(me)).map((bu) => (
          <section key={bu.id} className={`card unit-card ${selected === bu.id ? 'selected' : ''}`}>
            <div className="row spread">
              <div>
                <h2>{bu.name}</h2>
                <div className="muted small">{UNIT_TYPE_LABELS[bu.unit_type]} · {bu.code} · {bu.currency_code}</div>
              </div>
              <Badge tone={bu.management_model === 'partnership' ? 'accent' : 'neutral'}>
                {bu.management_model === 'partnership' ? 'Partnership-managed' : 'Owner-managed'}
              </Badge>
            </div>
            <h3>Departments</h3>
            <ul className="plain small">
              {departments.filter((d) => d.business_unit_id === bu.id).map((d) => (
                <li key={d.id}>{d.name} <span className="muted">· {branchName(d.branch_id)}</span></li>
              ))}
            </ul>
            {unitAccess(me, bu.id, 'CFG') ? (
              <button className="secondary small-btn" onClick={() => setSelected(selected === bu.id ? null : bu.id)}>
                {selected === bu.id ? 'Hide settings' : 'Settings'}
              </button>
            ) : (
              <p className="muted small">You have no access to this unit's settings.</p>
            )}
            {selected === bu.id && <UnitSettings unit={bu} canWrite={unitAccess(me, bu.id, 'CFG') === 'write'} />}
          </section>
        ))}
      </div>
    </>
  );
}

function UnitSettings({ unit, canWrite }) {
  const settings = useLoad(() => api.get(`/api/org/business-units/${unit.id}/settings`), [unit.id]);
  const [editing, setEditing] = useState({});
  const [error, setError] = useState(null);

  const save = async (key) => {
    setError(null);
    try {
      await api.put(`/api/org/business-units/${unit.id}/settings/${key}`, { value: JSON.parse(editing[key]) });
      setEditing(({ [key]: _, ...rest }) => rest);
      settings.reload();
    } catch (err) {
      setError(err instanceof SyntaxError ? new Error('Enter a number, text in quotes, true/false, or JSON.') : err);
    }
  };

  if (!settings.data) return <p className="muted small">Loading settings…</p>;
  return (
    <div className="settings">
      {!canWrite && <p className="muted small">Read only: this unit's settings are managed by its own team.</p>}
      <table>
        <thead><tr><th>Setting</th><th>Value</th><th>Updated</th>{canWrite && <th />}</tr></thead>
        <tbody>
          {settings.data.map((s) => (
            <tr key={s.key}>
              <td><code>{s.key}</code></td>
              <td>
                {editing[s.key] !== undefined
                  ? <input value={editing[s.key]} onChange={(e) => setEditing({ ...editing, [s.key]: e.target.value })} />
                  : <code>{JSON.stringify(s.value)}</code>}
              </td>
              <td className="small muted">{formatDateTime(s.updated_at)}</td>
              {canWrite && (
                <td>
                  {editing[s.key] !== undefined
                    ? <button className="primary small-btn" onClick={() => save(s.key)}>Save</button>
                    : <button className="link" onClick={() => setEditing({ ...editing, [s.key]: JSON.stringify(s.value) })}>Edit</button>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <ErrorNote error={error} />
    </div>
  );
}
