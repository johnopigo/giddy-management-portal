// Private file storage on this server's disk (UPLOAD_DIR), for message attachments.
// Browsers never get a path: they get short-lived signed links to /files/…, checked here before any byte moves.
// The interface mirrors the hosted storage the message board was first written for (upload, getInfo, getUrl,
// read, copy, remove), so routes/messages.js keeps its two-step "upload, then verify" flow.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { Router } from 'express';
import { config } from '../config.js';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
// Keys look like msg-tmp/<uuid> or msg/<uuid>/<uuid>: nothing else is ever written or served.
const KEY = /^(msg-tmp\/[0-9a-f-]{36}|msg\/[0-9a-f-]{36}\/[0-9a-f-]{36})$/;

// Links are signed with FILE_SIGNING_KEY; without one, a random key per start (links then die on restart).
const signingKey = process.env.FILE_SIGNING_KEY || crypto.randomBytes(32).toString('hex');

function root() {
  return path.resolve(config.uploadDir);
}
function fileOf(key) {
  if (!KEY.test(key)) throw new Error('bad storage key');
  return path.join(root(), ...key.split('/'));
}
function sign(op, key, expires, extra = '') {
  return crypto.createHmac('sha256', signingKey).update(`${op}\n${key}\n${expires}\n${extra}`).digest('base64url');
}
function link(op, key, seconds, extra = '') {
  const expires = Math.floor(Date.now() / 1000) + seconds;
  const q = new URLSearchParams({ k: key, e: String(expires), s: sign(op, key, expires, extra) });
  if (extra) q.set('x', extra);
  return `/files/${op}?${q}`;
}
function checkLink(op, q) {
  const key = String(q.k ?? ''), expires = Number(q.e), extra = String(q.x ?? '');
  if (!KEY.test(key) || !Number.isFinite(expires) || expires < Date.now() / 1000) return null;
  const want = Buffer.from(sign(op, key, expires, extra));
  const got = Buffer.from(String(q.s ?? ''));
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  return { key, extra };
}

/** A one-time upload address for a file of exactly sizeBytes; refuses if the key already exists. */
export async function upload({ filename, contentType, sizeBytes, ifAbsent }) {
  if (ifAbsent && await exists(filename)) return { ok: false };
  return {
    ok: true,
    presignedUrl: link('put', filename, 600, `${sizeBytes}`),
    headers: { 'content-type': contentType },
  };
}

async function exists(key) {
  try { await fs.stat(fileOf(key)); return true; } catch { return false; }
}

export async function getInfo({ filename }) {
  try {
    const st = await fs.stat(fileOf(filename));
    return { ok: true, exists: true, sizeBytes: st.size, etag: `${st.size}-${st.mtimeMs}` };
  } catch (err) {
    if (err.code === 'ENOENT') return { ok: true, exists: false };
    return { ok: false };
  }
}

export async function getUrl({ filename, expiresInSeconds, contentType = 'application/octet-stream' }) {
  return (await exists(filename)) ? { ok: true, url: link('get', filename, expiresInSeconds, contentType) } : { ok: false };
}

export async function read({ filename }) {
  return new Uint8Array(await fs.readFile(fileOf(filename)));
}

/** Copies from → to, only if the source is unchanged (sourceEtag) and, with ifAbsent, the target is new. */
export async function copy({ from, to, sourceEtag, ifAbsent }) {
  const info = await getInfo({ filename: from });
  if (!info.exists || (sourceEtag && info.etag !== sourceEtag)) return { ok: false };
  if (ifAbsent && await exists(to)) return { ok: false };
  await fs.mkdir(path.dirname(fileOf(to)), { recursive: true });
  await fs.copyFile(fileOf(from), fileOf(to), ifAbsent ? fs.constants.COPYFILE_EXCL : 0);
  return { ok: true };
}

export async function remove({ filename }) {
  await fs.rm(fileOf(filename), { force: true });
  return { ok: true };
}

/** /files/put and /files/get: the signed links handed out above. Mounted outside /api (no CSRF header on uploads). */
export function fileRoutes() {
  const router = Router();
  router.put('/put', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), async (req, res) => {
    const ok = checkLink('put', req.query);
    if (!ok) return res.status(403).json({ error: 'This upload link is not valid any more.' });
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (body.length !== Number(ok.extra)) return res.status(400).json({ error: 'The file size does not match.' });
    const file = fileOf(ok.key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    try {
      await fs.writeFile(file, body, { flag: 'wx', mode: 0o600 });
    } catch (err) {
      if (err.code === 'EEXIST') return res.status(409).json({ error: 'Already uploaded.' });
      throw err;
    }
    res.status(200).json({ ok: true });
  });
  router.get('/get', async (req, res) => {
    const ok = checkLink('get', req.query);
    if (!ok) return res.status(403).send('This link has expired. Open the conversation again.');
    const type = /^[a-z]+\/[a-z0-9.+-]+$/.test(ok.extra) ? ok.extra : 'application/octet-stream';
    const inline = /^image\/(jpeg|png|gif|webp)$|^application\/pdf$/.test(type);
    res.type(type);
    res.set('content-disposition', inline ? 'inline' : 'attachment');
    res.set('cache-control', 'private, max-age=600');
    res.set('x-content-type-options', 'nosniff');
    res.set('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.sendFile(fileOf(ok.key), { headers: { 'content-type': type } }, (err) => { if (err && !res.headersSent) res.status(404).send('File not found.'); });
  });
  return router;
}
