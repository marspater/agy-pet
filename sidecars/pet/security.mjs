import { timingSafeEqual } from 'node:crypto';
import { realpathSync, statSync, openSync, fstatSync, readSync, closeSync, constants } from 'node:fs';
import { relative, isAbsolute, sep, extname } from 'node:path';

const IMAGE_EXTENSIONS = new Set(['.png', '.webp', '.jpg', '.jpeg']);

export function authenticated(req, url, expected, readOnly = false) {
  if (typeof expected !== 'string' || !expected.trim()) return false;
  const readRoute = req.method === 'GET' &&
    ['/api/pets/sheet', '/api/ui/events'].includes(url.pathname);
  if (readOnly && !readRoute) return false;
  const token = req.headers['x-sidecar-token'] ?? (readOnly ? url.searchParams.get('token') : null);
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
  // The host passes "localhost:port". Pin it to the loopback IP so no name lookup decides where credentials go.
  if (typeof address === 'string') address = address.replace(/^localhost:/, '127.0.0.1:');
  if (typeof address !== 'string' || !/^(?:127\.0\.0\.1|\[::1\]):[0-9]{1,5}$/.test(address)) return null;
  try {
    const url = new URL('http://' + address);
    return new URL('/product.v1.ConversationService/ListConversations', url);
  } catch { return null; }
}

/** Open first; validate and read the same descriptor, with a hard byte limit.
 * Canonical containment and O_NOFOLLOW (where available) protect against
 * ordinary symlink escapes. A concurrently malicious ancestor directory
 * remains outside the guarantees of portable Node filesystem APIs.
 */
export function readContainedSnapshot(root, target, maxBytes) {
  const path = within(root, target);
  if (!path) return null;
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const chunks = [];
    let total = 0;
    while (true) {
      const buf = Buffer.alloc(Math.min(65536, maxBytes - total + 1));
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      total += n;
      if (total > maxBytes) return null;
      chunks.push(buf.subarray(0,n));
    }
    return { bytes: Buffer.concat(chunks,total), stat };
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function readContainedFile(root, target, maxBytes) {
  return readContainedSnapshot(root,target,maxBytes)?.bytes ?? null;
}

const PROFILE_ID = /^(?:builtin|codex|hatched|custom):[a-zA-Z0-9_-]{1,128}$/;
const CONVERSATION_ID = /^[0-9a-f-]{8,128}$/i;
const SCENES = ['minimal','desk','garden','night'];
const clamp = (v, fallback, min, max) => typeof v === 'number' && Number.isFinite(v) ? Math.min(max,Math.max(min,v)) : fallback;

export function sanitizeProfile(raw) {
  const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const old = p.seenStepCount;
  const entries = Array.isArray(old) ? old : old && typeof old === 'object' ? Object.entries(old) : [];
  const steps = new Map();
  for (const pair of entries.slice(-512)) {
    if (Array.isArray(pair) && typeof pair[0] === 'string' && CONVERSATION_ID.test(pair[0]) &&
        Number.isSafeInteger(pair[1]) && pair[1] >= 0) steps.set(pair[0],pair[1]);
  }
  return {
    activePetId: typeof p.activePetId === 'string' && PROFILE_ID.test(p.activePetId) ? p.activePetId : '',
    scene: SCENES.includes(p.scene) ? p.scene : 'minimal',
    xp: Math.floor(clamp(p.xp,0,0,Number.MAX_SAFE_INTEGER)),
    affinity: clamp(p.affinity,50,0,100),
    treatsFed: Math.floor(clamp(p.treatsFed,0,0,Number.MAX_SAFE_INTEGER)),
    petsGiven: Math.floor(clamp(p.petsGiven,0,0,Number.MAX_SAFE_INTEGER)),
    soundEnabled: p.soundEnabled === true,
    showSubagents: p.showSubagents !== false,
    overlayBackdrop: p.overlayBackdrop === true,
    overlayAutoStart: p.overlayAutoStart === true,
    overlayLang: p.overlayLang === 'en' || p.overlayLang === 'zh' ? p.overlayLang : '',
    petScale: clamp(p.petScale,1,0.6,1.65),
    seenStepCount: [...steps],
  };
}

/** Reject CLI option injection without relying on undocumented -- semantics. */
export function validAgentInput(value, limit = 16000) {
  return typeof value === 'string' && value.trim().length > 0 &&
    value.length <= limit && !value.trimStart().startsWith('-') && !value.includes('\0');
}
export function validProjectId(value) {
  return value == null || value === '' ||
    (typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value) && !value.startsWith('-'));
}
