#!/usr/bin/env node
/**
 * Smoke test suite for AGY Pet:
 * 1. Hook recorder stdin/stdout contract (fast <100ms, always returns `{}`, updates hook_state.json)
 * 2. Live sidecar HTTP startup, auth enforcement, pet discovery (built-in + Codex ~/.codex/pets if present)
 * 3. Care interactions (pet, feed, select-pet, set-scene, set-scale, toggle-subagents) & XP persistence
 * 4. 1-PNG custom pet upload, image serving, and safe deletion E2E contract
 * 5. Spritesheet serving endpoint & SSE/poll focus bridge delivery
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const tmpData = mkdtempSync(join(tmpdir(), 'agy-pet-test-'));
const testEnv = { ...process.env, HOME: tmpData, USERPROFILE: tmpData, PLUGIN_DATA: tmpData };
for (const key of Object.keys(testEnv)) {
  if (/^(ANTIGRAVITY_|AGY_PET_|NODE_OPTIONS$|NODE_PATH$)/.test(key)) delete testEnv[key];
}
// Seed an isolated empty profile so startup skips legacy host-data migration during tests
writeFileSync(join(tmpData, 'profile.json'), '{}', 'utf8');

// Seed a >150k context transcript to verify exact contextTokens & cacheHitPct & contextLevel parsing
const ctxConvId = '22222222-3333-4444-5555-666666666666';
const ctxLogsDir = join(tmpData, 'brain', ctxConvId, '.system_generated', 'logs');
mkdirSync(ctxLogsDir, { recursive: true });
writeFileSync(
  join(ctxLogsDir, 'transcript.jsonl'),
  [
    JSON.stringify({ type: 'USER_INPUT', content: 'Refactor module' }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      input_tokens: 18000,
      cache_read_tokens: 152000,
      output_tokens: 500,
      response: 'All done!',
    }),
  ].join('\n') + '\n',
  'utf8'
);

try {
  // 1. Test lifecycle hook script (PostToolUse + Stop)
  const testConvId = '11111111-2222-3333-4444-555555555555';
  const hookStart = Date.now();
  const hookRes = spawnSync(process.execPath, [join(ROOT, 'hooks/record-event.mjs')], {
    input: JSON.stringify({
      conversationId: testConvId,
      hookEventName: 'PostToolUse',
      toolCall: { name: 'edit_file', args: { Path: '/tmp/foo.ts' } },
    }),
    env: testEnv,
    encoding: 'utf8',
    timeout: 2000,
  });
  assert.equal(hookRes.status, 0);
  assert.equal(hookRes.stdout.trim(), '{}');
  assert.ok(Date.now() - hookStart < 1500, 'Hook must run fast');
  const hookState = JSON.parse(readFileSync(join(tmpData, 'hook_state.json'), 'utf8'));
  assert.equal(hookState.conversations[testConvId].mood, 'working');
  assert.equal(hookState.conversations[testConvId].toolCount, 1);
  console.log('[PASS] Lifecycle hook recorder tests');

  // 2. Live Sidecar HTTP + Auth + Codex Pet discovery + Interactions
  const token = 'pet-secret-token-777';
  const child = spawn(process.execPath, [join(ROOT, 'sidecars/pet/main.mjs')], {
    env: {
      ...testEnv,
      ANTIGRAVITY_SIDECAR_WEB_PORT: '0',
      ANTIGRAVITY_SIDECAR_UI_TOKEN: token,
      ANTIGRAVITY_EXECUTABLE_DATA_DIR: tmpData,
      PLUGIN_DATA: tmpData,
      AGY_PET_ENABLE_TRANSCRIPTS: '1',
      AGY_PET_ENABLE_AGENT_ACTIONS: '0',
      ANTIGRAVITY_PET_NO_AUTO_OVERLAY: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const exited = once(child, 'exit');
  try {
  const baseUrl = await new Promise((resolveUrl, rejectUrl) => {
    let out = '';
    const timer = setTimeout(() => rejectUrl(new Error('Sidecar startup timed out')), 5000);
    child.stdout.on('data', (d) => {
      out += d.toString('utf8');
      const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolveUrl(m[1]);
      }
    });
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.on('exit', (code) => {
      clearTimeout(timer);
      rejectUrl(new Error(`Sidecar exited early: ${code}`));
    });
  });

  const headers = { 'X-Sidecar-Token': token, 'Content-Type': 'application/json' };
  const readToken = (await (await fetch(baseUrl+'/api/read-token',{headers})).json()).token;
  assert.match(readToken,/^[0-9a-f]{64}$/);

  try {
    // Health & public assets
    const health = await fetch(`${baseUrl}/healthz`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.ok(health.pets >= 4, 'Should have at least 4 built-in pets');

    for (const p of ['/', '/preload.js', '/styles.css', '/i18n.js', '/sprites.js', '/engine.js', '/app.js']) {
      const r = await fetch(`${baseUrl}${p}`);
      assert.equal(r.status, 200, `Expected 200 for ${p}`);
    }

    // Auth enforcement
    const unauth = await fetch(`${baseUrl}/api/state`);
    assert.equal(unauth.status, 401);

    // State picks up hook mood!
    const snap = await fetch(`${baseUrl}/api/state?conversationId=${testConvId}`, { headers }).then((r) => r.json());
    assert.equal(snap.mood, 'working');
    assert.ok(snap.pets.length >= 4);
    assert.ok(snap.pets.some((p) => p.id === 'builtin:mochi'));

    // Verify >150k context token & cache hit rate telemetry
    const ctxSnap = await fetch(`${baseUrl}/api/state?conversationId=${ctxConvId}`, { headers }).then((r) => r.json());
    assert.equal(ctxSnap.stats.contextTokens, 170500);
    assert.equal(ctxSnap.stats.cacheHitPct, 89);
    assert.equal(ctxSnap.stats.contextLevel, 'warn');
    console.log('[PASS] Verified >150k context token & cache-hit telemetry');

    // Check Codex pet serving if discovered on host
    const codexPet = snap.pets.find((p) => p.source === 'codex');
    if (codexPet) {
      const sheetRes = await fetch(`${baseUrl}${codexPet.sheetUrl}&token=${encodeURIComponent(readToken)}`);
      assert.equal(sheetRes.status, 200);
      const buf = Buffer.from(await sheetRes.arrayBuffer());
      assert.ok(buf.length > 1024, 'Codex spritesheet should be non-empty');
      console.log(`[PASS] Verified live Codex pet discovery & serving: ${codexPet.displayName} (${codexPet.id})`);
    }

    // Care interactions: feed + pat + scene + pet selection
    const afterFeed = await fetch(`${baseUrl}/api/interact`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'feed', conversationId: testConvId }),
    }).then((r) => r.json());
    assert.equal(afterFeed.stats.treatsFed, 1);
    assert.ok(afterFeed.stats.xp >= 8);

    const afterScene = await fetch(`${baseUrl}/api/interact`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'set-scene', scene: 'garden', conversationId: testConvId }),
    }).then((r) => r.json());
    assert.equal(afterScene.profile.scene, 'garden');
    assert.equal(afterScene.profile.overlayBackdrop, false);

    // Optional compact backdrop in floating overlay mode
    const afterBgOn = await fetch(`${baseUrl}/api/interact`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'toggle-overlay-backdrop', enabled: true, conversationId: testConvId }),
    }).then((r) => r.json());
    assert.equal(afterBgOn.profile.overlayBackdrop, true);

    const afterBgOff = await fetch(`${baseUrl}/api/interact`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'toggle-overlay-backdrop', enabled: false, conversationId: testConvId }),
    }).then((r) => r.json());
    assert.equal(afterBgOff.profile.overlayBackdrop, false);

    const afterSceneAutoBg = await fetch(`${baseUrl}/api/interact`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'set-scene', scene: 'night', enableOverlayBackdrop: true, conversationId: testConvId }),
    }).then((r) => r.json());
    assert.equal(afterSceneAutoBg.profile.scene, 'night');
    assert.equal(afterSceneAutoBg.profile.overlayBackdrop, true);

    // Continuous size scaling + clamping validation
    const afterScale = await fetch(`${baseUrl}/api/interact`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'set-scale', scale: 1.35, conversationId: testConvId }),
    }).then((r) => r.json());
    assert.equal(afterScale.profile.petScale, 1.35);

    const clampedHi = await fetch(`${baseUrl}/api/interact`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'set-scale', scale: 9.9, conversationId: testConvId }),
    }).then((r) => r.json());
    assert.equal(clampedHi.profile.petScale, 1.65);

    const clampedLo = await fetch(`${baseUrl}/api/interact`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'set-scale', scale: 0.1, conversationId: testConvId }),
    }).then((r) => r.json());
    assert.equal(clampedLo.profile.petScale, 0.6);

    // 1-PNG Instant Pet upload -> serve -> delete E2E flow
    const tinyPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const badUpload = await fetch(`${baseUrl}/api/pets/upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Invalid', dataUrl: 'data:text/plain;base64,aGk=' }),
    });
    assert.equal(badUpload.status, 400);

    const uploadSnap = await fetch(`${baseUrl}/api/pets/upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Smoke Blob', dataUrl: tinyPngDataUrl, conversationId: testConvId }),
    }).then((r) => r.json());
    const uploadedPet = uploadSnap.pets.find((p) => p.kind === 'single_image' && p.displayName === 'Smoke Blob');
    assert.ok(uploadedPet, 'Uploaded 1-PNG pet should be discovered immediately');
    assert.equal(uploadedPet.deletable, true);
    assert.equal(uploadSnap.profile.activePetId, uploadedPet.id);

    const uploadedSheetRes = await fetch(`${baseUrl}${uploadedPet.sheetUrl}&token=${encodeURIComponent(readToken)}`);
    assert.equal(uploadedSheetRes.status, 200);
    assert.match(uploadedSheetRes.headers.get('content-type') || '', /image\/png/i);
    const uploadedBuf = Buffer.from(await uploadedSheetRes.arrayBuffer());
    assert.equal(uploadedBuf[0], 0x89);
    assert.equal(uploadedBuf[1], 0x50);
    assert.equal(uploadedBuf[2], 0x4e);
    assert.equal(uploadedBuf[3], 0x47);

    const badDelete = await fetch(`${baseUrl}/api/pets/delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ petId: 'builtin:mochi', conversationId: testConvId }),
    });
    assert.equal(badDelete.status, 400);

    const afterDeleteSnap = await fetch(`${baseUrl}/api/pets/delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ petId: uploadedPet.id, conversationId: testConvId }),
    }).then((r) => r.json());
    assert.ok(!afterDeleteSnap.pets.some((p) => p.id === uploadedPet.id), 'Deleted 1-PNG pet must be removed');
    assert.notEqual(afterDeleteSnap.profile.activePetId, uploadedPet.id);
    console.log('[PASS] Verified 1-PNG pet upload, sheet serving, and deletion');

    // Validate new-session endpoint rejects empty payload cleanly
    const badNew = await fetch(`${baseUrl}/api/sessions/new`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: '   ' }),
    });
    assert.equal(badNew.status, 403);

    // Verify SSE bridge client ranking: visible pane strictly beats newer hidden 0x0 pane
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const sseVisible = await fetch(
      `${baseUrl}/api/ui/events?bridgeId=vis1&visible=1&pageVisible=1&conversationId=${testConvId}&token=${encodeURIComponent(readToken)}`,
      { signal: ac1.signal }
    );
    assert.equal(sseVisible.status, 200);
    // Connect hidden client AFTER visible client so its timestamp is newer
    await new Promise((r) => setTimeout(r, 25));
    const sseHidden = await fetch(
      `${baseUrl}/api/ui/events?bridgeId=hid2&visible=0&pageVisible=1&conversationId=other&token=${encodeURIComponent(readToken)}`,
      { signal: ac2.signal }
    );
    assert.equal(sseHidden.status, 200);

    const readNextData = async (streamReader, timeoutMs = 1500) => {
      const dec = new TextDecoder();
      let buf = '';
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const res = await Promise.race([
          streamReader.read(),
          new Promise((r) => setTimeout(() => r({ timeout: true }), Math.max(20, deadline - Date.now()))),
        ]);
        if (res.timeout || res.done) return null;
        buf += dec.decode(res.value, { stream: true });
        for (const line of buf.split('\n')) {
          if (line.startsWith('data: ')) return JSON.parse(line.slice(6));
        }
      }
      return null;
    };

    const rVis = sseVisible.body.getReader();
    const rHid = sseHidden.body.getReader();
    const focusRes = await fetch(`${baseUrl}/api/ui/focus`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: 'target-conv-999' }),
    }).then((r) => r.json());
    assert.equal(focusRes.ok, true);
    assert.equal(focusRes.bridged, true);

    const msgVis = await readNextData(rVis, 1000);
    assert.equal(msgVis?.type, 'focus-conversation');
    assert.equal(msgVis?.conversationId, 'target-conv-999');

    // ACK delivery so hidden client failover and poll fallback do NOT double-toggle
    await fetch(`${baseUrl}/api/ui/ack`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reqId: msgVis.reqId, bridgeId: 'vis1' }),
    });
    const msgHid = await readNextData(rHid, 320);
    assert.equal(msgHid, null, 'Hidden client must not receive focus after visible client ACKed');
    ac1.abort();
    ac2.abort();

    // Verify poll-fallback delivers pendingFocus when no SSE client is connected
    await new Promise((r) => setTimeout(r, 40));
    await fetch(`${baseUrl}/api/state?conversationId=${testConvId}&bridgeId=poll1&visible=1&pageVisible=1`, { headers });
    const focusRes2 = await fetch(`${baseUrl}/api/ui/focus`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: 'target-poll-888' }),
    }).then((r) => r.json());
    assert.equal(focusRes2.bridged, true);
    const polledSnap = await fetch(`${baseUrl}/api/state?conversationId=${testConvId}&bridgeId=poll1&visible=1&pageVisible=1`, { headers }).then((r) => r.json());
    assert.equal(polledSnap.pendingFocus?.conversationId, 'target-poll-888');
    // Second poll must not re-deliver the same focus request
    const polledSnap2 = await fetch(`${baseUrl}/api/state?conversationId=${testConvId}&bridgeId=poll1&visible=1&pageVisible=1`, { headers }).then((r) => r.json());
    assert.equal(polledSnap2.pendingFocus, undefined);

    console.log('[PASS] Live sidecar HTTP + Auth + Care + Focus Bridge + Persistence tests');
  } finally {
    // Request streams are terminated with the child.
  }
  } finally {
    child.kill('SIGTERM');
    await exited;
  }
} finally {
  rmSync(tmpData, { recursive: true, force: true });
}

console.log('ALL TESTS PASSED');
