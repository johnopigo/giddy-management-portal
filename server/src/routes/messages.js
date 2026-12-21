// Message board for staff and management: general messages (management to everyone), private conversations
// (staff with management, or between managers) and checked attachments. Every read goes through row-level
// security; every write goes through the msg.* database functions, which enforce who may do what.
import { Router } from 'express';
import { z } from 'zod';
import { parse } from '../lib/validate.js';
import { badRequest, notFound } from '../lib/errors.js';
import { cleanText, safeFileName, checkFileBytes, MAX_FILE_BYTES, MAX_FILES_PER_MESSAGE } from '../lib/messageSafety.js';

const idParam = z.object({ id: z.uuid() });
const messageIdParam = z.object({ id: z.coerce.number().int().positive() });
const attachmentIds = z.array(z.uuid()).max(MAX_FILES_PER_MESSAGE).default([]);
const bodyText = z.string().min(1, 'Write a message.').max(4000, 'Messages can be up to 4,000 characters.');
const subjectText = z.string().min(1, 'Add a subject.').max(120, 'Subjects can be up to 120 characters.');

const newThread = z.object({
  kind: z.enum(['general', 'direct']),
  subject: subjectText,
  body: bodyText,
  recipientId: z.uuid().nullish(),
  attachmentIds,
});
const reply = z.object({ body: bodyText, attachmentIds });
const newAttachment = z.object({ fileName: z.string().min(1).max(255), sizeBytes: z.number().int().positive() });

const tmpKey = (id) => `msg-tmp/${id}`;
const finalKey = (tenantId, id) => `msg/${tenantId}/${id}`;

async function storage() {
  return await import('../lib/fileStore.js');
}

/** Short-lived private links for attachments the caller may see (already filtered by row-level security). */
async function withUrls(rows, tenantId) {
  if (!rows.length) return rows;
  const s = await storage();
  return Promise.all(rows.map(async (a) => {
    const r = await s.getUrl({ visibility: 'private', filename: finalKey(tenantId, a.id), expiresInSeconds: 900, contentType: a.content_type });
    return { ...a, url: r.ok ? r.url : null };
  }));
}

/**
 * A conversation is unread for the signed-in user when someone else has written in it (a message that was not
 * removed) after the user last opened it. Opening a conversation or replying moves msg_read.last_read_at on, so the
 * cue clears. Used for the bold rows in the list and for the count on the Messages menu item, so the two agree.
 */
export const UNREAD_THREAD = `EXISTS (
  SELECT 1 FROM msg_message um
   WHERE um.thread_id = t.id AND um.deleted_at IS NULL AND um.author_id <> sec.current_user_id()
     AND um.created_at > coalesce((SELECT ur.last_read_at FROM msg_read ur
                                    WHERE ur.thread_id = t.id AND ur.user_id = sec.current_user_id()), '-infinity'))`;

export function messageRoutes() {
  const router = Router();

  // ---------------- attachments ----------------
  // 1. Register the file and get a one-time upload address (a temporary private name, never the final one).
  router.post('/attachments', async (req, res) => {
    const b = parse(newAttachment, req.body);
    const file = safeFileName(b.fileName);
    if (!file) throw badRequest('That file type is not allowed. Use images (JPG, PNG, GIF, WebP), PDF, Word, Excel, PowerPoint, TXT or CSV.');
    if (b.sizeBytes > MAX_FILE_BYTES) throw badRequest('Files can be up to 10 MB.');
    const id = (await req.db((c) => c.query('SELECT msg.attachment_begin($1, $2, $3) AS id', [file.name, file.type, b.sizeBytes]))).rows[0].id;
    const s = await storage();
    const up = await s.upload({ visibility: 'private', filename: tmpKey(id), contentType: file.type, sizeBytes: b.sizeBytes, ifAbsent: true });
    if (!up.ok) {
      await req.db((c) => c.query('SELECT msg.attachment_discard($1)', [id]));
      throw badRequest('The file could not be prepared for upload. Please try again.');
    }
    res.status(201).json({ id, fileName: file.name, contentType: file.type, uploadUrl: up.presignedUrl, headers: up.headers });
  });

  // 2. After the upload: check the real bytes, then copy the checked file to its final private name.
  router.post('/attachments/:id/verify', async (req, res) => {
    const { id } = parse(idParam, req.params);
    const a = (await req.db((c) => c.query(
      `SELECT id, file_name, content_type, size_bytes, status, tenant_id FROM msg_attachment
        WHERE id = $1 AND uploader_id = sec.current_user_id() AND message_id IS NULL`, [id]))).rows[0];
    if (!a || a.status !== 'pending') throw notFound('Attachment not found.');
    const s = await storage();
    const reject = async (msg) => {
      await s.remove({ visibility: 'private', filename: tmpKey(id) });
      await req.db((c) => c.query('SELECT msg.attachment_discard($1)', [id]));
      throw badRequest(msg);
    };
    const info = await s.getInfo({ visibility: 'private', filename: tmpKey(id) });
    if (!info.ok || !info.exists) await reject('The upload did not finish. Please attach the file again.');
    if (info.sizeBytes > MAX_FILE_BYTES || info.sizeBytes < 1) await reject('Files can be up to 10 MB.');
    const bytes = await s.read({ filename: tmpKey(id) });
    if (bytes.length !== info.sizeBytes) await reject('The file could not be checked. Please try again.');
    const spec = safeFileName(a.file_name);
    const problem = checkFileBytes(bytes, spec);
    if (problem) await reject(problem);
    const copied = await s.copy({ visibility: 'private', from: tmpKey(id), to: finalKey(a.tenant_id, id), sourceEtag: info.etag, ifAbsent: true });
    if (!copied.ok) await reject('The file changed while it was being checked. Please attach it again.');
    await s.remove({ visibility: 'private', filename: tmpKey(id) });
    await req.db((c) => c.query('SELECT msg.attachment_ready($1, $2)', [id, info.sizeBytes]));
    res.json({ id, fileName: a.file_name, contentType: a.content_type, sizeBytes: info.sizeBytes });
  });

  // Remove an attachment that was not sent.
  router.delete('/attachments/:id', async (req, res) => {
    const { id } = parse(idParam, req.params);
    const a = (await req.db((c) => c.query(
      'SELECT id, tenant_id FROM msg_attachment WHERE id = $1 AND uploader_id = sec.current_user_id() AND message_id IS NULL', [id]))).rows[0];
    if (a) {
      const s = await storage();
      await s.remove({ visibility: 'private', filename: tmpKey(id) });
      await s.remove({ visibility: 'private', filename: finalKey(a.tenant_id, id) });
      await req.db((c) => c.query('SELECT msg.attachment_discard($1)', [id]));
    }
    res.status(204).end();
  });

  // ---------------- conversations ----------------
  router.get('/recipients', async (req, res) => {
    res.json((await req.db((c) => c.query('SELECT id, full_name, role_name, is_manager FROM msg.recipients()'))).rows);
  });

  router.get('/', async (req, res) => {
    const data = await req.db(async (c) => {
      const me = (await c.query('SELECT msg.is_manager(sec.current_user_id()) AS manager, msg.is_moderator(sec.current_user_id()) AS moderator')).rows[0];
      const threads = (await c.query(
        `SELECT t.id, t.kind, t.subject, t.created_at, t.last_message_at, sec.user_name(t.created_by) AS created_by_name,
                (SELECT sec.user_name(p.user_id) FROM msg_participant p WHERE p.thread_id = t.id AND p.user_id <> sec.current_user_id() LIMIT 1) AS other_name,
                lm.preview, lm.last_author, (SELECT count(*)::int FROM msg_message m WHERE m.thread_id = t.id AND m.deleted_at IS NULL) AS message_count,
                ${UNREAD_THREAD} AS unread
           FROM msg_thread t
           LEFT JOIN LATERAL (SELECT CASE WHEN m.deleted_at IS NULL THEN left(m.body, 140) END AS preview, sec.user_name(m.author_id) AS last_author
                                FROM msg_message m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) lm ON true
          ORDER BY t.last_message_at DESC LIMIT 200`)).rows;
      return { canSendGeneral: me.manager, canModerate: me.moderator, threads };
    });
    res.json(data);
  });

  router.post('/', async (req, res) => {
    const b = parse(newThread, { ...req.body, subject: cleanText(req.body?.subject, { singleLine: true }), body: cleanText(req.body?.body) });
    if (b.kind === 'direct' && !b.recipientId) throw badRequest('Choose who to send the message to.');
    const id = (await req.db((c) => c.query('SELECT msg.start_thread($1, $2, $3, $4, $5::uuid[]) AS id',
      [b.kind, b.subject, b.body, b.kind === 'direct' ? b.recipientId : null, b.attachmentIds]))).rows[0].id;
    res.status(201).json({ id });
  });

  router.get('/:id', async (req, res) => {
    const { id } = parse(idParam, req.params);
    const data = await req.db(async (c) => {
      const thread = (await c.query(
        `SELECT t.id, t.kind, t.subject, t.created_at, t.created_by, sec.user_name(t.created_by) AS created_by_name,
                t.created_by = sec.current_user_id() AS is_author, msg.is_moderator(sec.current_user_id()) AS can_moderate
           FROM msg_thread t WHERE t.id = $1`, [id])).rows[0];
      if (!thread) return null;
      const participants = (await c.query('SELECT p.user_id AS id, sec.user_name(p.user_id) AS full_name FROM msg_participant p WHERE p.thread_id = $1', [id])).rows;
      const messages = (await c.query(
        `SELECT m.id::int AS id, m.author_id, sec.user_name(m.author_id) AS author_name, m.created_at,
                CASE WHEN m.deleted_at IS NULL THEN m.body END AS body, m.deleted_at IS NOT NULL AS deleted,
                m.author_id = sec.current_user_id() AS mine, m.edited_at,
                CASE WHEN m.author_id = sec.current_user_id() AND m.deleted_at IS NULL
                     THEN greatest(0, floor(extract(epoch FROM (m.created_at + interval '5 minutes' - clock_timestamp()))))::int
                     ELSE 0 END AS edit_seconds_left
           FROM msg_message m WHERE m.thread_id = $1 ORDER BY m.id DESC LIMIT 500`, [id])).rows.reverse();
      const files = (await c.query(
        `SELECT a.id, a.message_id::int AS message_id, a.file_name, a.content_type, a.size_bytes
           FROM msg_attachment a JOIN msg_message m ON m.id = a.message_id
          WHERE m.thread_id = $1 AND a.status = 'ready'`, [id])).rows;
      await c.query('SELECT msg.mark_read($1)', [id]);
      return { thread, participants, messages, files };
    });
    if (!data) throw notFound('Conversation not found.');
    const files = await withUrls(data.files, req.auth.tenantId);
    const byMessage = new Map();
    for (const f of files) byMessage.set(f.message_id, [...(byMessage.get(f.message_id) ?? []), f]);
    res.json({
      thread: data.thread,
      participants: data.participants,
      messages: data.messages.map((m) => ({ ...m, attachments: m.deleted ? [] : (byMessage.get(m.id) ?? []) })),
    });
  });

  // Who has read a general message, and who has not yet. Only its author may ask; the database refuses everyone else.
  router.get('/:id/receipts', async (req, res) => {
    const { id } = parse(idParam, req.params);
    const rows = (await req.db((c) => c.query('SELECT user_id AS id, full_name, read_at FROM msg.read_receipts($1)', [id]))).rows;
    res.json({ read: rows.filter((r) => r.read_at), notRead: rows.filter((r) => !r.read_at).map(({ id: uid, full_name }) => ({ id: uid, full_name })) });
  });

  router.post('/:id/replies', async (req, res) => {
    const { id } = parse(idParam, req.params);
    const b = parse(reply, { ...req.body, body: cleanText(req.body?.body) });
    const messageId = (await req.db((c) => c.query('SELECT msg.reply($1, $2, $3::uuid[]) AS id', [id, b.body, b.attachmentIds]))).rows[0].id;
    res.status(201).json({ id: Number(messageId) });
  });

  // Authors may correct their own message within 5 minutes of sending; the database enforces the window.
  router.patch('/items/:id', async (req, res) => {
    const { id } = parse(messageIdParam, req.params);
    const b = parse(z.object({ body: bodyText }), { body: cleanText(req.body?.body) });
    await req.db((c) => c.query('SELECT msg.edit_message($1, $2)', [id, b.body]));
    res.json({ ok: true });
  });

  router.delete('/items/:id', async (req, res) => {
    const { id } = parse(messageIdParam, req.params);
    await req.db((c) => c.query('SELECT msg.delete_message($1)', [id]));
    res.status(204).end();
  });

  return router;
}
