import crypto from 'node:crypto';
import { hashPassword } from '../auth/password.js';

/** One-time password shown to the administrator once; the user must replace it at first sign-in. */
export function generateTemporaryPassword() {
  return crypto.randomBytes(9).toString('base64url') + '7a';
}

/**
 * Creates an account with a temporary password. The administrator either types one (it is never sent back)
 * or leaves it blank and gets a generated one, shown once. Either way the user must change it at first sign-in.
 */
export async function createUser(c, { email, fullName, username, temporaryPassword }) {
  const generated = temporaryPassword ? null : generateTemporaryPassword();
  const { rows } = await c.query(
    `INSERT INTO app_user (tenant_id, email, username, full_name, password_hash, must_change_password)
     VALUES (sec.current_tenant_id(), $1, $2, $3, $4, true)
     RETURNING id, email, username, full_name, is_active, must_change_password, created_at`,
    [email, username || null, fullName, await hashPassword(temporaryPassword || generated)],
  );
  return { user: rows[0], temporaryPassword: generated };
}

/** Generated reset: returns the new temporary password once. */
export async function resetPassword(c, userId) {
  const temporaryPassword = generateTemporaryPassword();
  const ok = await setTemporaryPassword(c, userId, temporaryPassword);
  return ok ? temporaryPassword : null;
}

/** Sets a temporary password chosen by the administrator, signs the user out everywhere and forces a change at next sign-in. */
export async function setTemporaryPassword(c, userId, temporaryPassword) {
  const { rowCount } = await c.query(
    `UPDATE app_user SET password_hash = $2, must_change_password = true WHERE id = $1`,
    [userId, await hashPassword(temporaryPassword)],
  );
  if (rowCount === 0) return false;
  await c.query('SELECT sec.revoke_user_sessions($1)', [userId]);
  await c.query(`SELECT sec.audit_event('password_reset', 'app_user', $1::text, NULL, NULL)`, [userId]);
  return true;
}
