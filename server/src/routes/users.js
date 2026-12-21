import { Router } from 'express';
import { z } from 'zod';
import { parse, uuidParam } from '../lib/validate.js';
import { badRequest, notFound } from '../lib/errors.js';
import { validatePasswordStrength } from '../auth/password.js';
import { createUser, resetPassword, setTemporaryPassword } from '../services/users.js';

// Usernames are an optional second way to sign in: 3-40 letters, digits, dot, dash or underscore, no "@".
const username = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/, 'Username must be 3-40 letters, digits, dots, dashes or underscores.');
const password = z.string().max(200);

const createSchema = z.object({
  email: z.email().max(254),
  fullName: z.string().trim().min(2).max(120),
  username: z.union([username, z.literal('')]).optional(),
  temporaryPassword: z.union([password, z.literal('')]).optional(),
});
const patchSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  email: z.email().max(254).optional(),
  username: z.union([username, z.literal(''), z.null()]).optional(),
  isActive: z.boolean().optional(),
  rowVersion: z.int(),
});
const setPasswordSchema = z.object({ temporaryPassword: password });

function checkStrength(pw) {
  const weakness = validatePasswordStrength(pw);
  if (weakness) throw badRequest(weakness);
}

export function userRoutes() {
  const router = Router();

  // Row-level security decides which users appear: everyone for users.read holders,
  // only users with grants in their unit for partners, only yourself otherwise.
  router.get('/', async (req, res) => {
    const rows = await req.db(async (c) => (await c.query(
      `SELECT id, email, username, full_name, is_active, must_change_password, lockout_until, last_login_at, created_at, row_version,
              sec.is_protected_user(id) AS is_protected
         FROM app_user ORDER BY full_name`)).rows);
    res.json(rows);
  });

  router.post('/', async (req, res) => {
    const body = parse(createSchema, req.body);
    if (body.temporaryPassword) checkStrength(body.temporaryPassword);
    const result = await req.db((c) => createUser(c, body));
    res.status(201).json(result);
  });

  // Edits name, sign-in email, username and status. Row-level security limits this to users.manage holders,
  // and the database guard keeps protected accounts' credentials to the system owner.
  router.patch('/:id', async (req, res) => {
    const { id } = parse(uuidParam, req.params);
    const body = parse(patchSchema, req.body);
    const setUsername = body.username !== undefined;
    const row = await req.db(async (c) => {
      const updated = (await c.query(
        `UPDATE app_user SET full_name = coalesce($2, full_name), is_active = coalesce($3, is_active),
                email = coalesce($5, email),
                username = CASE WHEN $6 THEN nullif($7, '')::citext ELSE username END
          WHERE id = $1 AND row_version = $4
          RETURNING id, email, username, full_name, is_active, must_change_password, row_version`,
        [id, body.fullName ?? null, body.isActive ?? null, body.rowVersion, body.email ?? null, setUsername, body.username ?? ''])).rows[0];
      if (updated && body.isActive === false) await c.query('SELECT sec.revoke_user_sessions($1)', [id]);
      return updated;
    });
    if (!row) throw notFound('User not found, or it was changed by someone else. Reload and try again.');
    res.json(row);
  });

  // Generated temporary password, shown once.
  router.post('/:id/reset-password', async (req, res) => {
    const { id } = parse(uuidParam, req.params);
    const temporaryPassword = await req.db((c) => resetPassword(c, id));
    if (!temporaryPassword) throw notFound('User not found.');
    res.json({ temporaryPassword });
  });

  // Temporary password typed by the administrator; never sent back. The user must change it at next sign-in.
  router.post('/:id/set-password', async (req, res) => {
    const { id } = parse(uuidParam, req.params);
    const { temporaryPassword } = parse(setPasswordSchema, req.body);
    checkStrength(temporaryPassword);
    const ok = await req.db((c) => setTemporaryPassword(c, id, temporaryPassword));
    if (!ok) throw notFound('User not found.');
    res.json({ ok: true });
  });

  return router;
}
