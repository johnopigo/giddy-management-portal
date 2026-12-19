// Message board: general messages from management to all staff, and private conversations between staff and
// management. Data is fetched when the page opens and after the user's own actions (no timers). Message text is
// always rendered as plain text, never as HTML.
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { Badge, ErrorNote, PageHeader, formatDateTime } from '../components/ui.jsx';
import { Icon } from '../components/Icon.jsx';
import { refreshFeed } from '../components/Notifications.jsx';

const MAX_FILES = 5;
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'pdf', 'docx', 'xlsx', 'pptx', 'txt', 'csv'];
const ACCEPT = ALLOWED_EXT.map((e) => `.${e}`).join(',');

function formatSize(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** Uploads chosen files one by one: register, send the bytes straight to storage, then have the server check them. */
function useAttachments() {
  const [files, setFiles] = useState([]);
  const [error, setError] = useState(null);
  const update = (key, patch) => setFiles((fs) => fs.map((f) => (f.key === key ? { ...f, ...patch } : f)));

  const uploadOne = async (key, file) => {
    try {
      const a = await api.post('/api/messages/attachments', { fileName: file.name, sizeBytes: file.size });
      update(key, { id: a.id, name: a.fileName });
      const put = await fetch(a.uploadUrl, { method: 'PUT', headers: a.headers ?? { 'content-type': a.contentType }, body: file });
      if (!put.ok) {
        await api.delete(`/api/messages/attachments/${a.id}`).catch(() => {});
        throw new Error('The upload failed. Please try again.');
      }
      await api.post(`/api/messages/attachments/${a.id}/verify`);
      update(key, { status: 'ready' });
    } catch (err) {
      update(key, { status: 'failed', error: err.message });
    }
  };

  const add = (list) => {
    setError(null);
    const chosen = Array.from(list ?? []);
    const room = MAX_FILES - files.filter((f) => f.status !== 'failed').length;
    if (chosen.length > room) { setError(new Error(`You can attach up to ${MAX_FILES} files to a message.`)); return; }
    for (const file of chosen) {
      const ext = file.name.split('.').pop()?.toLowerCase();
      const key = `${Date.now()}-${Math.random()}`;
      let problem = null;
      if (!ALLOWED_EXT.includes(ext)) problem = 'This file type is not allowed.';
      else if (file.size > MAX_BYTES) problem = 'Files can be up to 10 MB.';
      else if (file.size === 0) problem = 'This file is empty.';
      setFiles((fs) => [...fs, { key, name: file.name, size: file.size, status: problem ? 'failed' : 'uploading', error: problem }]);
      if (!problem) uploadOne(key, file);
    }
  };

  const remove = async (f) => {
    setFiles((fs) => fs.filter((x) => x.key !== f.key));
    if (f.id) await api.delete(`/api/messages/attachments/${f.id}`).catch(() => {});
  };

  return {
    files, error, add, remove,
    reset: () => setFiles([]),
    busy: files.some((f) => f.status === 'uploading'),
    ids: files.filter((f) => f.status === 'ready').map((f) => f.id),
  };
}

function AttachmentPicker({ att }) {
  const input = useRef(null);
  return (
    <div className="msg-attach">
      <input ref={input} type="file" multiple accept={ACCEPT} hidden
        onChange={(e) => { att.add(e.target.files); e.target.value = ''; }} />
      <button type="button" className="link" onClick={() => input.current?.click()}>
        <Icon name="paperclip" size={16} /> Attach files
      </button>
      <span className="muted small">Up to {MAX_FILES} files, 10 MB each. Images, PDF, Word, Excel, PowerPoint, TXT, CSV.</span>
      {att.files.length > 0 && (
        <ul className="msg-attach-list">
          {att.files.map((f) => (
            <li key={f.key} className={`msg-chip msg-chip-${f.status}`}>
              <Icon name={f.status === 'failed' ? 'alert' : f.status === 'ready' ? 'check' : 'clock'} size={15} />
              <span className="msg-chip-name">{f.name}</span>
              <span className="muted small">{f.status === 'uploading' ? 'Checking…' : f.status === 'failed' ? f.error : formatSize(f.size)}</span>
              <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} onClick={() => att.remove(f)}><Icon name="close" size={14} /></button>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote error={att.error} />
    </div>
  );
}

function Attachment({ a }) {
  if (!a.url) return <span className="msg-file muted small">{a.file_name} (unavailable)</span>;
  if (a.content_type.startsWith('image/')) {
    return (
      <a className="msg-thumb" href={a.url} target="_blank" rel="noopener noreferrer" title={a.file_name}>
        <img src={a.url} alt={a.file_name} loading="lazy" />
      </a>
    );
  }
  return (
    <a className="msg-file" href={a.url} target="_blank" rel="noopener noreferrer" download={a.file_name}>
      <Icon name="audit" size={18} />
      <span>{a.file_name}</span>
      <span className="muted small">{formatSize(a.size_bytes)}</span>
    </a>
  );
}

function ThreadList({ data, filter, activeId }) {
  const threads = (data?.threads ?? []).filter((t) => filter === 'all' || t.kind === filter);
  if (!threads.length) {
    return <div className="msg-empty muted">{filter === 'general' ? 'No general messages yet.' : filter === 'direct' ? 'No private conversations yet.' : 'No messages yet.'}</div>;
  }
  return (
    <ul className="msg-list">
      {threads.map((t) => (
        <li key={t.id}>
          <Link to={`/messages/${t.id}`} className={`msg-item ${t.id === activeId ? 'active' : ''} ${t.unread ? 'unread' : ''}`}>
            {/* The lock marks a private conversation (only the two people in it can see it); the megaphone marks a
                general message to all staff. The label shows as a tooltip and is read out by screen readers. */}
            <span className={`msg-kind msg-kind-${t.kind}`} role="img"
              aria-label={t.kind === 'general' ? 'General message to all staff' : 'Private message'}
              title={t.kind === 'general' ? 'General message to all staff' : 'Private message, only the two of you can see it'}>
              <Icon name={t.kind === 'general' ? 'megaphone' : 'lock'} size={16} />
            </span>
            <span className="msg-item-body">
              <span className="msg-item-top">
                <strong className="msg-item-subject">{t.subject}</strong>
                <span className="muted small">{formatDateTime(t.last_message_at)}</span>
              </span>
              <span className="small">{t.kind === 'general' ? `General · from ${t.created_by_name}` : `Private · with ${t.other_name ?? '—'}`}</span>
              <span className="muted small msg-preview">{t.preview ? `${t.last_author}: ${t.preview}` : 'Message removed'}</span>
            </span>
            {t.unread && <span className="msg-dot" role="img" aria-label="Unread" title="New since you last opened it" />}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Compose({ canSendGeneral, onSent, onCancel }) {
  const recipients = useLoad(() => api.get('/api/messages/recipients'), []);
  const [kind, setKind] = useState('direct');
  const [recipientId, setRecipientId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState(null);
  const [sending, setSending] = useState(false);
  const att = useAttachments();
  const managers = recipients.data?.filter((r) => r.is_manager) ?? [];
  const staff = recipients.data?.filter((r) => !r.is_manager) ?? [];

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setSending(true);
    try {
      const r = await api.post('/api/messages', { kind, subject, body, recipientId: kind === 'direct' ? recipientId : null, attachmentIds: att.ids });
      att.reset();
      onSent(r.id);
    } catch (err) {
      setError(err);
    } finally {
      setSending(false);
    }
  };

  return (
    <form className="card msg-compose" onSubmit={submit}>
      <div className="row spread">
        <h2>New message</h2>
        <button type="button" className="icon-btn" onClick={onCancel} aria-label="Close"><Icon name="close" /></button>
      </div>
      {canSendGeneral && (
        <div className="msg-kind-switch" role="radiogroup" aria-label="Message type">
          <button type="button" role="radio" aria-checked={kind === 'direct'} className={kind === 'direct' ? 'active' : ''} onClick={() => setKind('direct')}>
            <Icon name="lock" size={16} /> Private
          </button>
          <button type="button" role="radio" aria-checked={kind === 'general'} className={kind === 'general' ? 'active' : ''} onClick={() => setKind('general')}>
            <Icon name="megaphone" size={16} /> General (all staff)
          </button>
        </div>
      )}
      <div className="form-grid">
        {kind === 'direct' ? (
          <label>To
            <select value={recipientId} onChange={(e) => setRecipientId(e.target.value)} required>
              <option value="">Choose a person…</option>
              {managers.length > 0 && <optgroup label="Management">{managers.map((r) => <option key={r.id} value={r.id}>{r.full_name} ({r.role_name})</option>)}</optgroup>}
              {staff.length > 0 && <optgroup label="Staff">{staff.map((r) => <option key={r.id} value={r.id}>{r.full_name} ({r.role_name})</option>)}</optgroup>}
            </select>
          </label>
        ) : (
          <div className="msg-note small"><Icon name="megaphone" size={16} /> Everyone on the staff gets this message at the same time.</div>
        )}
        <label>Subject<input value={subject} maxLength={120} onChange={(e) => setSubject(e.target.value)} required /></label>
      </div>
      <label className="msg-body-label">Message
        <textarea rows={6} value={body} maxLength={4000} onChange={(e) => setBody(e.target.value)} required />
        <span className="muted small msg-count">{body.length} / 4,000</span>
      </label>
      <AttachmentPicker att={att} />
      <ErrorNote error={recipients.error || error} />
      <div className="row">
        <button className="primary" disabled={sending || att.busy}>{att.busy ? 'Checking files…' : sending ? 'Sending…' : kind === 'general' ? 'Send to all staff' : 'Send'}</button>
        <button type="button" className="link" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/**
 * One message. Its author can correct it for 5 minutes after sending (the server enforces the limit). The Edit
 * button hides itself when the window closes, using one browser-side timeout; nothing is fetched from the server.
 */
function MessageItem({ m, canModerate, onRemove, onSave }) {
  const [deadline] = useState(() => Date.now() + (m.edit_seconds_left ?? 0) * 1000);
  const [canEdit, setCanEdit] = useState(() => m.mine && !m.deleted && deadline > Date.now());
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.body ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!canEdit) return undefined;
    const timer = setTimeout(() => setCanEdit(false), Math.max(0, deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [canEdit, deadline]);

  const minutesLeft = Math.max(1, Math.ceil((deadline - Date.now()) / 60000));

  const save = async (e) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await onSave(text);
    } catch (err) {
      setError(err);
      setSaving(false);
    }
  };

  return (
    <li className={`msg-bubble ${m.mine ? 'mine' : ''} ${m.deleted ? 'deleted' : ''}`}>
      <div className="msg-meta">
        <strong>{m.mine ? 'You' : m.author_name}</strong>
        <span className="muted small">{formatDateTime(m.created_at)}</span>
        {!m.deleted && m.edited_at && <span className="muted small" title={`Edited ${formatDateTime(m.edited_at)}`}>(edited)</span>}
        {canEdit && !editing && (
          <button className="link small msg-remove" onClick={() => { setText(m.body ?? ''); setError(null); setEditing(true); }}
            title={`You can edit this for about ${minutesLeft} more minute${minutesLeft === 1 ? '' : 's'}`}>Edit</button>
        )}
        {!m.deleted && !editing && (m.mine || canModerate) && (
          <button className="link small msg-remove" onClick={onRemove}>Remove</button>
        )}
      </div>
      {m.deleted ? <p className="muted small"><em>This message was removed.</em></p>
        : editing ? (
          <form className="msg-edit" onSubmit={save}>
            <textarea rows={3} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} required aria-label="Edit message" autoFocus />
            <ErrorNote error={error} />
            <div className="row">
              <button className="primary small" disabled={saving || !text.trim()}>{saving ? 'Saving…' : 'Save'}</button>
              <button type="button" className="secondary small" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
              {canEdit ? <span className="muted small">Editing closes 5 minutes after sending.</span>
                : <span className="muted small">The 5-minute editing time has passed, so this change may not be saved.</span>}
            </div>
          </form>
        ) : <p className="msg-text">{m.body}</p>}
      {m.attachments.length > 0 && <div className="msg-files">{m.attachments.map((a) => <Attachment key={a.id} a={a} />)}</div>}
    </li>
  );
}

/**
 * For the author of a general message only: who has read it and who has not yet, in faint grey text. The server
 * refuses this list to everyone else. It is fetched again when the author comes back to the tab or presses
 * Refresh (no timers), so people move from "not read yet" to "read" as they open the message.
 */
function ReadReceipts({ id, refreshKey }) {
  const r = useLoad(() => api.get(`/api/messages/${id}/receipts`), [id, refreshKey]);
  const { reload } = r;
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') reload(); };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  }, [reload]);
  if (!r.data) return null;
  const { read, notRead } = r.data;
  const total = read.length + notRead.length;
  return (
    <div className="msg-receipts small" aria-live="polite">
      <div>
        <span className="msg-receipts-label">Read by {read.length} of {total}:</span>{' '}
        {read.length ? read.map((p, i) => (
          <span key={p.id} title={`Read ${formatDateTime(p.read_at)}`}>{p.full_name}{i < read.length - 1 ? ', ' : ''}</span>
        )) : 'no one yet'}
      </div>
      {notRead.length > 0 && (
        <div>
          <span className="msg-receipts-label">Not read yet:</span>{' '}
          {notRead.map((p) => p.full_name).join(', ')}
        </div>
      )}
      <div className="msg-receipts-note">Only you can see this.</div>
    </div>
  );
}

function ThreadView({ id, onChanged }) {
  const t = useLoad(() => api.get(`/api/messages/${id}`), [id]);
  const [receiptsKey, setReceiptsKey] = useState(0);
  const [body, setBody] = useState('');
  const [error, setError] = useState(null);
  const [sending, setSending] = useState(false);
  const att = useAttachments();
  const end = useRef(null);

  useEffect(() => { if (t.data) { end.current?.scrollIntoView({ block: 'nearest' }); onChanged?.(); } }, [t.data]);

  if (t.error) return <div className="card"><ErrorNote error={t.error} /><Link to="/messages">Back to messages</Link></div>;
  if (!t.data) return <div className="card muted">Loading…</div>;
  const { thread, participants, messages } = t.data;

  const send = async (e) => {
    e.preventDefault();
    setError(null);
    setSending(true);
    try {
      await api.post(`/api/messages/${id}/replies`, { body, attachmentIds: att.ids });
      setBody('');
      att.reset();
      await t.reload();
    } catch (err) {
      setError(err);
    } finally {
      setSending(false);
    }
  };

  const saveEdit = async (m, text) => {
    await api.patch(`/api/messages/items/${m.id}`, { body: text });
    await t.reload();
  };

  const remove = async (m) => {
    setError(null);
    try {
      await api.delete(`/api/messages/items/${m.id}`);
      await t.reload();
    } catch (err) {
      setError(err);
    }
  };

  return (
    <section className="card msg-thread">
      <header className="msg-thread-head">
        <Link to="/messages" className="icon-btn msg-back" aria-label="Back to messages"><Icon name="chevronLeft" /></Link>
        <div>
          <h2>{thread.subject}</h2>
          <div className="small">
            {thread.kind === 'general'
              ? <><Badge tone="accent">General</Badge> <span className="muted">From {thread.created_by_name} to all staff</span></>
              : <><Badge tone="neutral">Private</Badge> <span className="muted">{participants.map((p) => p.full_name).join(' and ')}</span></>}
          </div>
          {thread.kind === 'general' && thread.is_author && <ReadReceipts id={id} refreshKey={receiptsKey} />}
        </div>
      </header>
      <ol className="msg-messages">
        {messages.map((m) => (
          <MessageItem key={`${m.id}-${m.edited_at ?? ''}`} m={m} canModerate={thread.can_moderate}
            onRemove={() => remove(m)} onSave={(text) => saveEdit(m, text)} />
        ))}
        <li ref={end} aria-hidden="true" />
      </ol>
      <form className="msg-reply" onSubmit={send}>
        <textarea rows={3} placeholder={thread.kind === 'general' ? `Reply to ${thread.created_by_name}…` : 'Write a reply…'}
          value={body} maxLength={4000} onChange={(e) => setBody(e.target.value)} required aria-label="Reply" />
        {thread.kind === 'general' && <div className="muted small">Replies to a general message are seen by everyone on the staff.</div>}
        <AttachmentPicker att={att} />
        <ErrorNote error={error} />
        <div className="row">
          <button className="primary" disabled={sending || att.busy}>{att.busy ? 'Checking files…' : sending ? 'Sending…' : 'Send reply'}</button>
          <button type="button" className="link" onClick={() => { t.reload(); setReceiptsKey((k) => k + 1); }}>Refresh</button>
        </div>
      </form>
    </section>
  );
}

export function MessagesPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const list = useLoad(() => api.get('/api/messages'), []);
  const [filter, setFilter] = useState('all');
  const [composing, setComposing] = useState(false);
  const counts = (list.data?.threads ?? []).reduce((c, t) => { if (t.unread) c[t.kind] += 1; return c; }, { general: 0, direct: 0 });

  useEffect(() => { if (id) setComposing(false); }, [id]);

  return (
    <>
      <PageHeader title="Messages" subtitle="General notices for all staff, and private conversations between staff and management."
        actions={<>
          <button className="link" onClick={() => { list.reload(); refreshFeed(); }}>Refresh</button>
          <button className="primary" onClick={() => { setComposing(true); navigate('/messages'); }}>+ New message</button>
        </>} />
      <ErrorNote error={list.error} />
      <div className={`msg-layout ${id || composing ? 'has-detail' : ''}`}>
        <aside className="card msg-side">
          <div className="tabs" role="tablist">
            {[['all', 'All'], ['general', 'General'], ['direct', 'Private']].map(([k, label]) => (
              <button key={k} role="tab" aria-selected={filter === k} className={`tab ${filter === k ? 'active' : ''}`} onClick={() => setFilter(k)}>
                {label}{k !== 'all' && counts[k] > 0 && <span className="msg-count-badge">{counts[k]}</span>}
              </button>
            ))}
          </div>
          {list.data ? <ThreadList data={list.data} filter={filter} activeId={id} /> : !list.error && <div className="msg-empty muted">Loading…</div>}
        </aside>
        <div className="msg-detail">
          {composing && !id && (
            <Compose canSendGeneral={list.data?.canSendGeneral} onCancel={() => setComposing(false)}
              onSent={(newId) => { setComposing(false); list.reload(); navigate(`/messages/${newId}`); }} />
          )}
          {id && <ThreadView key={id} id={id} onChanged={() => { list.reload(); refreshFeed(); }} />}
          {!id && !composing && (
            <div className="card msg-placeholder">
              <Icon name="mail" size={34} />
              <p>Choose a conversation, or start a new message.</p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
