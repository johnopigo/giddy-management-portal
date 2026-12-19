// Input cleaning and file checks for the message board (OWASP-style: allowlists, server-side checks, no trust in the client).

/** Plain text only. Removes control characters, invisible direction overrides and zero-width marks used for spoofing. */
export function cleanText(value, { singleLine = false } = {}) {
  if (typeof value !== 'string') return '';
  let s = value.normalize('NFC').replace(/\r\n?/g, '\n');
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '');
  s = s.replace(/[​‎‏‪-‮⁦-⁩﻿]/g, '');
  if (singleLine) s = s.replace(/[\n\t]+/g, ' ').replace(/ {2,}/g, ' ');
  else s = s.replace(/\n{4,}/g, '\n\n\n');
  return s.trim();
}

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per file
export const MAX_FILES_PER_MESSAGE = 5;

const OOXML = (main) => ({ zip: true, main });
/** The only file types accepted, by extension. The content type is decided here, never taken from the browser. */
export const FILE_TYPES = {
  jpg: { type: 'image/jpeg', magic: 'jpeg' },
  jpeg: { type: 'image/jpeg', magic: 'jpeg' },
  png: { type: 'image/png', magic: 'png' },
  gif: { type: 'image/gif', magic: 'gif' },
  webp: { type: 'image/webp', magic: 'webp' },
  pdf: { type: 'application/pdf', magic: 'pdf' },
  docx: { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: 'zip', ...OOXML('word/') },
  xlsx: { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: 'zip', ...OOXML('xl/') },
  pptx: { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', magic: 'zip', ...OOXML('ppt/') },
  txt: { type: 'text/plain', magic: 'text' },
  csv: { type: 'text/csv', magic: 'text' },
};
export const ALLOWED_EXTENSIONS = Object.keys(FILE_TYPES);

/** A safe display name: no path, only letters, digits, spaces and . _ - ( ), at most 100 characters, an allowed extension. */
export function safeFileName(raw) {
  const base = String(raw ?? '').split(/[\\/]/).pop().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1).toLowerCase();
  if (!FILE_TYPES[ext]) return null;
  let stem = base.slice(0, dot).replace(/[^A-Za-z0-9 ._()-]+/g, '_').replace(/[._ -]{2,}/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 100).trim();
  if (!stem) stem = 'file';
  return { name: `${stem}.${ext}`, ext, ...FILE_TYPES[ext] };
}

const startsWith = (b, sig, at = 0) => sig.every((v, i) => b[at + i] === v);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

/** Lists the file names inside a zip from its central directory (nothing is decompressed). */
function zipEntryNames(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const min = Math.max(0, b.length - 65_557);
  let eocd = -1;
  for (let i = b.length - 22; i >= min; i--) if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  if (count > 5000 || p >= b.length) return null;
  const names = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || view.getUint32(p, true) !== 0x02014b50) return null;
    const nameLen = view.getUint16(p + 28, true), extraLen = view.getUint16(p + 30, true), commentLen = view.getUint16(p + 32, true);
    names.push(new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen)));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

/** Checks a file's real bytes against its declared type. Returns null when it is fine, or a reason. */
export function checkFileBytes(bytes, spec) {
  const b = bytes;
  switch (spec.magic) {
    case 'jpeg': return startsWith(b, [0xff, 0xd8, 0xff]) ? null : 'This is not a real JPEG image.';
    case 'png': return startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ? null : 'This is not a real PNG image.';
    case 'gif': return startsWith(b, ascii('GIF87a')) || startsWith(b, ascii('GIF89a')) ? null : 'This is not a real GIF image.';
    case 'webp': return startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WEBP'), 8) ? null : 'This is not a real WebP image.';
    case 'pdf': return startsWith(b, ascii('%PDF-')) ? null : 'This is not a real PDF.';
    case 'zip': {
      if (!startsWith(b, [0x50, 0x4b, 0x03, 0x04])) return 'This is not a real Office document.';
      const names = zipEntryNames(b);
      if (!names || !names.includes('[Content_Types].xml') || !names.some((n) => n.startsWith(spec.main))) return 'This is not a real Office document.';
      if (names.some((n) => /vbaProject\.bin$|activeX|\.(exe|dll|js|vbs|bat|cmd|ps1|scr|jar)$/i.test(n))) return 'Documents with macros or embedded programs are not allowed.';
      return null;
    }
    case 'text': {
      if (b.includes(0)) return 'This is not a plain text file.';
      try { new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return 'Text files must use UTF-8.'; }
      return null;
    }
    default: return 'This file type is not allowed.';
  }
}
