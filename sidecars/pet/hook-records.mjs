/**
 * Lifecycle state shared between short-lived hook processes and the sidecar.
 * Every event is its own immutable file and the newest one per conversation wins, so parallel
 * or paused hooks need no lock and can never overwrite a newer event.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readContainedFile } from './security.mjs';

const FILE = /^([0-9a-f-]{8,128})\.(\d{13})-[0-9a-f]{16}\.(json|tmp)$/i;
const MAX_CONVERSATIONS = 30;
const eventsDir = (dataDir) => join(dataDir, 'hook_events');

/** Newest first, same order in every process. */
function listFiles(dir) {
  let names = [];
  try { names = readdirSync(dir); } catch {}
  return names.map((name) => FILE.exec(name)).filter(Boolean)
    .map(([name, id, ts, kind]) => ({ name, id, ts: Number(ts), kind }))
    .sort((a, b) => b.ts - a.ts || (a.name < b.name ? 1 : -1));
}

// A record from the future (clock change) must not win forever.
const usable = (file) => file.kind === 'json' && file.ts <= Date.now() + 60000;

export function writeHookRecord(dataDir, id, record) {
  const dir = eventsDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const base = join(dir, `${id}.${record.updatedAt}-${randomBytes(8).toString('hex')}`);
  writeFileSync(`${base}.tmp`, JSON.stringify(record), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  renameSync(`${base}.tmp`, `${base}.json`);

  const kept = new Set();
  for (const file of listFiles(dir)) {
    if (usable(file) && !kept.has(file.id) && kept.size < MAX_CONVERSATIONS) kept.add(file.id);
    else if (file.kind === 'json' || Date.now() - file.ts > 60000) rmSync(join(dir, file.name), { force: true });
  }
}

/** Map of conversation id -> newest record. */
export function readHookRecords(dataDir) {
  const dir = eventsDir(dataDir);
  let records;
  for (let attempt = 0; attempt < 3; attempt++) {
    records = new Map();
    const seen = new Set();
    let replaced = false;
    for (const file of listFiles(dir)) {
      if (!usable(file) || seen.has(file.id)) continue;
      seen.add(file.id);
      const bytes = readContainedFile(dir, join(dir, file.name), 4096);
      if (!bytes) { replaced = true; continue; }
      try { records.set(file.id, { ...JSON.parse(bytes.toString('utf8')), updatedAt: file.ts }); } catch {}
    }
    if (!replaced) break; // otherwise a hook superseded a file after it was listed
  }
  return records;
}
