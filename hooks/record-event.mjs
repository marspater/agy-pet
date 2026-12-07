#!/usr/bin/env node
/**
 * Ultra-fast (<15ms), read-only Antigravity lifecycle hook recorder for AGY Pet.
 * Reads hook event JSON from stdin, atomically adds a record to PLUGIN_DATA/hook_events/,
 * and always outputs `{}` (never modifies tool execution or permissions).
 */
import { writeHookRecord } from '../sidecars/pet/hook-records.mjs';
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
    const convId = String(ev.conversationId || '');
    if (!/^[0-9a-f-]{8,128}$/i.test(convId)) throw new Error('No conversation');
    const eventName = ['SessionStart','PreInvocation','PostToolUse','PostInvocation','Stop'].find(name => name === ev.hookEventName);
    if (!eventName) throw new Error('Unsupported lifecycle event');
    let mood = 'idle';
    let activity = '';

    if (eventName === 'SessionStart') {
      mood = 'waving';
      activity = 'Session started!';
    } else if (eventName === 'PreInvocation') {
      mood = 'waiting';
      activity = 'Thinking...';
    } else if (eventName === 'PostToolUse') {
      const toolName = String(ev.toolCall?.name || ''); // never persisted
      if (ev.error) {
        mood = 'failed';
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

    // Protojson may omit a false value, so only an explicit true means nothing is left in the background.
    const background = eventName === 'Stop' ? { fullyIdle: ev.fullyIdle === true } : {};
    writeHookRecord(getDataDir(), convId, { mood, activity, lastEvent: eventName, updatedAt: Date.now(), ...background });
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
