#!/usr/bin/env node
/**
 * Ultra-fast (<15ms), read-only Antigravity lifecycle hook recorder for AGY Pet.
 * Reads hook event JSON from stdin, atomically updates PLUGIN_DATA/hook_state.json,
 * and always outputs `{}` (never modifies tool execution or permissions).
 */
import { mkdirSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { readContainedFile } from '../sidecars/pet/security.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function getDataDir() {
  return (
    process.env.PLUGIN_DATA ||
    join(homedir(), '.gemini', 'antigravity', 'sidecar_data', 'agy-pet', 'pet', 'data')
  );
}

function processPayload(raw) {
  try {
    const ev = raw.trim() ? JSON.parse(raw) : {};
    const rawId = String(ev.conversationId || 'global');
    const convId = /^[0-9a-f-]{8,128}$/i.test(rawId) ? rawId : 'global';
    const eventName = ['SessionStart','PreInvocation','PostToolUse','PostInvocation','Stop'].find(name => name === ev.hookEventName);
    if (!eventName) throw new Error('Unsupported lifecycle event');
    const dataDir = getDataDir();
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const stateFile = join(dataDir, 'hook_state.json');

    let store = { conversations: {} };
    try {
      const bytes = readContainedFile(dataDir,stateFile,256*1024);
      store = bytes ? JSON.parse(bytes.toString('utf8')) : { conversations:{} };
      if (!store || typeof store !== 'object') store = { conversations: {} };
      if (!store.conversations) store.conversations = {};
    } catch {
      store = { conversations: {} };
    }

    const records = new Map(Object.entries(store.conversations).filter(([id]) => id === 'global' || /^[0-9a-f-]{8,128}$/i.test(id)));
    const old = records.get(convId) || {};
    const counter = v => Number.isSafeInteger(v) && v >= 0 ? Math.min(v,Number.MAX_SAFE_INTEGER-1) : 0;
    const prev = { toolCount: counter(old.toolCount), errorCount: counter(old.errorCount), turns: counter(old.turns) };
    const now = Date.now();
    let mood = 'idle';
    let activity = '';
    let lastTool = '';

    if (eventName === 'SessionStart') {
      mood = 'waving';
      activity = 'Session started!';
    } else if (eventName === 'PreInvocation') {
      mood = 'waiting';
      activity = 'Thinking...';
    } else if (eventName === 'PostToolUse') {
      const toolName = String(ev.toolCall?.name || '');
      lastTool = ''; // Do not persist tool names or arguments.
      prev.toolCount = (prev.toolCount || 0) + 1;
      if (ev.error) {
        mood = 'failed';
        prev.errorCount = (prev.errorCount || 0) + 1;
        activity = 'Tool failed';
      } else if (/read|search|outline|list|view|browser|grep/i.test(toolName)) {
        mood = 'review';
        activity = 'Reviewing files';
      } else {
        mood = 'working';
        activity = 'Using a tool';
      }
    } else if (eventName === 'PostInvocation') {
      mood = 'working';
    } else if (eventName === 'Stop') {
      prev.turns = (prev.turns || 0) + 1;
      const reason = String(ev.terminationReason || '');
      if (reason === 'ERROR') {
        mood = 'failed';
        activity = 'Hit an error';
      } else if (reason === 'MAX_TOKEN_BUDGET_EXCEEDED') {
        mood = 'sleeping';
        activity = 'Budget nap...';
      } else if (reason === 'USER_CANCELED') {
        mood = 'idle';
        activity = 'Paused';
      } else {
        mood = 'jumping';
        activity = 'Turn complete!';
      }
    }

    records.set(convId, {
      ...prev,
      mood,
      activity,
      lastTool,
      lastEvent: eventName,
      updatedAt: now,
    });

    // Prune stale conversations (keep newest 30)
    const entries = [...records].sort((a,b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0)).slice(0,30);
    store = { conversations: Object.fromEntries(entries) };
    const tmp = join(dataDir, '.hook-' + randomBytes(16).toString('hex') + '.tmp');
    let created = false;
    try {
      writeFileSync(tmp, JSON.stringify(store), { encoding:'utf8', mode:0o600, flag:'wx' });
      created = true;
      renameSync(tmp,stateFile);
    } finally { if (created) try { rmSync(tmp,{force:true}); } catch {} }
  } catch {
    // Never fail or block the agent loop
  }
  process.stdout.write('{}\n');
}

if (typeof globalThis.__PET_HOOK_RAW === 'string') {
  processPayload(globalThis.__PET_HOOK_RAW);
} else {
  let raw = '';
  process.stdin.setEncoding('utf8');
  let overflow = false;
  process.stdin.on('data', (c) => { if (!overflow && raw.length+c.length <= 1048576) raw += c; else { overflow=true; raw=''; } });
  process.stdin.on('end', () => processPayload(raw));
}
