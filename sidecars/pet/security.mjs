import { timingSafeEqual } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { relative, isAbsolute, sep, extname } from 'node:path';

const IMAGE_EXTENSIONS = new Set(['.png', '.webp', '.jpg', '.jpeg']);

export function authenticated(req, url, expected) {
  if (typeof expected !== 'string' || !expected.trim()) return false;
  // Images and EventSource cannot reliably supply custom headers. Only these
  // read-only routes may use URL tokens; all other APIs require a header.
  const queryAllowed = req.method === 'GET' &&
    ['/api/pets/sheet', '/api/ui/events'].includes(url.pathname);
  const token = req.headers['x-sidecar-token'] ?? (queryAllowed ? url.searchParams.get('token') : null);
  if (typeof token !== 'string') return false;
  const a = Buffer.from(token), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function within(root, target) {
  try {
    const base = realpathSync(root), file = realpathSync(target);
    const rel = relative(base, file);
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return null;
    return file;
  } catch { return null; }
}

export function safeImage(root, target) {
  const file = within(root, target);
  if (!file || !IMAGE_EXTENSIONS.has(extname(file).toLowerCase())) return null;
  try { return statSync(file).isFile() ? file : null; } catch { return null; }
}

export function imageSignature(buf, ext) {
  if (!Buffer.isBuffer(buf)) return false;
  if (ext === 'png') return buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  if (ext === 'jpg' || ext === 'jpeg') return buf.length >= 3 && buf[0] === 255 && buf[1] === 216 && buf[2] === 255;
  if (ext === 'webp') return buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

export function localServiceURL(address) {
  if (typeof address !== 'string' || !/^(?:127\.0\.0\.1|\[::1\]):[0-9]{1,5}$/.test(address)) return null;
  try {
    const url = new URL('http://' + address);
    return new URL('/product.v1.ConversationService/ListConversations', url);
  } catch { return null; }
}
