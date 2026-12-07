/**
 * Antigravity Pet Sidecar Backend
 *
 * 100% official Antigravity Sidecar Web UI (zero host patching):
 * - Auto-discovers Codex Pets (~/.codex/pets/*), hatched Antigravity pets, and built-in original pixel pets
 * - Reads live agent lifecycle from hook_events/ + transcript.jsonl + native swarm members.json
 * - Tracks multi-agent subagents & swarm workers so each spawns its own pet (click -> toggleConversation)
 * - Persists XP, level, affinity, treats fed, active pet, and scene preference in PLUGIN_DATA
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { authenticated, safeImage, imageSignature, localServiceURL, within, readContainedFile, readContainedSnapshot, sanitizeProfile, validAgentInput, validProjectId } from './security.mjs';
import { readHookRecords } from './hook-records.mjs';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  chmodSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, normalize, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, 'public');
const HOME_DIR = homedir();
const BIND_HOST = '127.0.0.1';

const PORT = Number.parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.PORT || '0', 10);
const UI_TOKEN = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '';
const DATA_DIR = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR
  ? resolve(process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR)
  : join(HOME_DIR, '.gemini', 'antigravity', 'sidecar_data', 'agy-pet', 'pet', 'data');
// Opt-ins come from the environment or a hand-edited opt-ins.json, read once at startup.
// No HTTP route writes that file, so an authenticated HTTP client cannot enable these.
const LOCAL_OPT_INS = (() => {
  try { return JSON.parse(readContainedFile(DATA_DIR, join(DATA_DIR, 'opt-ins.json'), 4096).toString('utf8')) || {}; }
  catch { return {}; }
})();
const optedIn = (name) => (process.env[name] ?? LOCAL_OPT_INS[name]) === '1';
const ENABLE_TRANSCRIPTS = optedIn('AGY_PET_ENABLE_TRANSCRIPTS');
const ENABLE_AGENT_ACTIONS = optedIn('AGY_PET_ENABLE_AGENT_ACTIONS');
const SHOW_SESSION_TITLES = optedIn('AGY_PET_SHOW_SESSION_TITLES');
const ENABLE_HOST_SDK = optedIn('AGY_PET_ENABLE_HOST_SDK');
const HOST_READ_TOKEN = randomBytes(32).toString('hex');
const ID_RE = /^[0-9a-f-]{8,128}$/i;
let ACTIVE_PORT = PORT;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

// ---------------------------------------------------------------------------
// Load official sidecar_sdk preload.js (with standalone browser fallback)
// ---------------------------------------------------------------------------
function loadPreloadJs() {
  if (ENABLE_HOST_SDK) {
    // Opt-in only. Do not resolve packages from a project or NODE_PATH.
    const root = join(HOME_DIR, '.gemini', 'config', 'node_modules', 'sidecar_sdk');
    const bytes = readContainedFile(root, join(root, 'preload.js'), 1024 * 1024);
    if (bytes) return bytes.toString('utf8');
  }
  return localPreloadJs();
}

function localPreloadJs() {
  return `(function(){
  const params = new URLSearchParams(location.search);
  const token = window.__AGY_OVERLAY_TOKEN || params.get('token') || '';
  const conversationId = params.get('conversationId') || '';
  window.sidecar = {
    conversationId,
    fetch(url, opts = {}) {
      const target = new URL(url, location.href);
      if (target.origin !== location.origin) throw new Error('Cross-origin request rejected');
      const headers = new Headers(opts.headers || {});
      if (!headers.has('Content-Type') && opts.body) headers.set('Content-Type', 'application/json');
      if (token) headers.set('X-Sidecar-Token', token);
      return fetch(target, { ...opts, headers, redirect: 'error' });
    },
    async getWorkspaceUris() { return []; },
    onWorkspaceChange() { return () => {}; },
    agent: { async sendMessage() { return {}; }, async startConversation() { return {}; }, async getConversationMetadata() { return {}; } },
    ui: {},
    auth: { requestCredentialRefresh() {} }
  };
})();`;
}

const PRELOAD_JS = loadPreloadJs();
const OVERLAY_PRELOAD_JS = localPreloadJs();
const PASSIVE_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";

// ---------------------------------------------------------------------------
// Data directories & persistent pet profile store
// ---------------------------------------------------------------------------
let legacyMigrated = false;

function migrateLegacyDataIfNeeded(targetDir) {
  if (legacyMigrated) return;
  legacyMigrated = true;
  const targetProfile = join(targetDir, 'profile.json');
  if (existsSync(targetProfile)) return;
  const legacyDir = join(HOME_DIR, '.gemini', 'antigravity', 'sidecar_data', 'antigravity-pet', 'pet', 'data');
  if (resolve(legacyDir) === resolve(targetDir) || !existsSync(legacyDir)) return;
  try {
    for (const name of ['profile.json', 'overlay_prefs.json']) {
      const src = join(legacyDir, name);
      const dst = join(targetDir, name);
      if (existsSync(src) && !existsSync(dst)) {
        cpSync(src, dst);
      }
    }
    const legacyPets = join(legacyDir, 'pets');
    const dstPets = join(targetDir, 'pets');
    if (existsSync(legacyPets) && !existsSync(dstPets)) {
      cpSync(legacyPets, dstPets, { recursive: true });
    }
  } catch {
    // Non-fatal: start fresh if legacy copy fails
  }
}

function getPersistentDataDir() {
  const dir = DATA_DIR;
  try {
    mkdirSync(dir, { recursive: true });
    migrateLegacyDataIfNeeded(dir);
  } catch {
    // ignore
  }
  return dir;
}

function getHookDataDirs() {
  const dirs = [getPersistentDataDir()];
  // Support both new `agy-pet` and legacy `antigravity-pet` plugin data directories seamlessly
  const candidates = [
    process.env.PLUGIN_DATA,
    join(HOME_DIR, '.gemini', 'antigravity', 'plugin_data', 'agy-pet'),
    join(HOME_DIR, '.gemini', 'config', 'plugin_data', 'agy-pet'),
    join(HOME_DIR, '.gemini', 'antigravity', 'sidecar_data', 'agy-pet', 'pet', 'data'),
    join(HOME_DIR, '.gemini', 'antigravity', 'plugin_data', 'antigravity-pet'),
    join(HOME_DIR, '.gemini', 'config', 'plugin_data', 'antigravity-pet'),
    join(HOME_DIR, '.gemini', 'antigravity', 'sidecar_data', 'antigravity-pet', 'pet', 'data'),
  ];
  for (const c of candidates) {
    if (c && !dirs.includes(c)) dirs.push(c);
  }
  return dirs;
}

function resolveAppDataDirs() {
  const dirs = [];
  const execData = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (execData) {
    let cur = resolve(execData);
    for (let i = 0; i < 6; i++) {
      if (existsSync(join(cur, 'brain'))) {
        dirs.push(cur);
        break;
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  for (const d of [
    join(HOME_DIR, '.gemini', 'antigravity'),
    join(HOME_DIR, '.gemini', 'antigravity-ide'),
    join(HOME_DIR, '.gemini', 'antigravity-cli'),
  ]) {
    if (!dirs.includes(d) && existsSync(join(d, 'brain'))) dirs.push(d);
  }
  return dirs;
}

function findBrainConvDir(conversationId) {
  if (!conversationId || !ID_RE.test(conversationId)) return null;
  for (const appData of resolveAppDataDirs()) {
    const brain = join(appData, 'brain');
    const candidate = within(brain, join(brain, conversationId));
    if (candidate) return candidate;
  }
  return null;
}

function readProfile() {
  const root = getPersistentDataDir();
  try {
    const bytes = readContainedFile(root, join(root,'profile.json'), 256 * 1024);
    return sanitizeProfile(bytes ? JSON.parse(bytes.toString('utf8')) : {});
  } catch { return sanitizeProfile({}); }
}

function writeProfile(profile) {
  const root = getPersistentDataDir();
  const file = join(root, 'profile.json');
  const tmp = join(root, '.profile-' + randomBytes(16).toString('hex') + '.tmp');
  // Only persist bounded, explicitly allowed preference fields and counters.
  const data = JSON.stringify(sanitizeProfile(profile), null, 2);
  let created = false;
  try {
    writeFileSync(tmp, data, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    created = true;
    renameSync(tmp, file);
  } finally { if (created) try { rmSync(tmp, { force: true }); } catch {} }
}

// ---------------------------------------------------------------------------
// Pet Roster Discovery: Built-in Original Pixel Pets + Codex Pets + Hatched Pets
// ---------------------------------------------------------------------------
const BUILTIN_PETS = [
  {
    id: 'builtin:mochi',
    displayName: 'Mochi',
    displayNameZh: '麻薯猫',
    description: 'Cozy pixel calico cat with a tiny laptop, loupe, and sunny desk naps.',
    descriptionZh: '自带迷你笔记本与放大镜的像素三花猫，摸鱼时爱打盹',
    source: 'builtin',
    kind: 'procedural',
    species: 'cat',
    accent: '#f59e0b',
  },
  {
    id: 'builtin:bibo',
    displayName: 'Bibo',
    displayNameZh: '小比波',
    description: 'Expressive mini pixel astro-bot with glowing visor and hover thrusters.',
    descriptionZh: '屏幕会变表情的像素宇航小机器人，悬浮推进超灵动',
    source: 'builtin',
    kind: 'procedural',
    species: 'bot',
    accent: '#3b82f6',
  },
  {
    id: 'builtin:kuro',
    displayName: 'Kuro',
    displayNameZh: '小柴柴',
    description: 'Energetic pixel Shiba Inu that wags wildly and wears shades on victory.',
    descriptionZh: '测试全绿就疯狂摇尾巴、通关戴墨镜的活力像素柴犬',
    source: 'builtin',
    kind: 'procedural',
    species: 'shiba',
    accent: '#f97316',
  },
  {
    id: 'builtin:pip',
    displayName: 'Pip',
    displayNameZh: '皮普企鹅',
    description: 'Calm pixel penguin in a scarf that waddles across your desk.',
    descriptionZh: '围着小蓝围巾的淡定像素企鹅，陪你稳稳上线不慌张',
    source: 'builtin',
    kind: 'procedural',
    species: 'penguin',
    accent: '#06b6d4',
  },
];

// Registry of discovered sprite pet files on disk: id -> { dir, spritesheetFullPath, meta }
let discoveredSpriteMap = new Map();

function getPetScanRoots() {
  const roots = [
    { dir: join(HOME_DIR, '.codex', 'pets'), source: 'codex' },
    { dir: join(getPersistentDataDir(), 'pets'), source: 'hatched' },
    { dir: join(HOME_DIR, '.gemini', 'config', 'pets'), source: 'custom' },
  ];
  return roots;
}

function discoverAllPets() {
  const sprites = [];
  const nextMap = new Map();

  for (const { dir: rootDir, source } of getPetScanRoots()) {
    if (!existsSync(rootDir)) continue;
    let entries;
    try {
      entries = readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const petDir = join(rootDir, ent.name);
      const manifestPath = join(petDir, 'pet.json');
      let meta;
      try {
        if (!within(rootDir, petDir)) continue;
        const bytes = readContainedFile(petDir, manifestPath, 64 * 1024);
        if (!bytes) continue;
        meta = JSON.parse(bytes.toString('utf8'));
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) continue;
      } catch {
        continue;
      }
      const isSingleImage = meta.kind === 'single_image';
      const relSheet = isSingleImage
        ? (meta.imagePath || meta.spritesheetPath || 'image.png')
        : (meta.spritesheetPath || 'spritesheet.webp');
      let sheetPath = resolve(petDir, relSheet);
      if (!existsSync(sheetPath)) {
        const fallbacks = isSingleImage
          ? ['image.png', 'image.webp', 'image.jpg', 'image.jpeg', 'pet.png']
          : ['spritesheet.png', 'spritesheet.webp'];
        const found = fallbacks.map((f) => join(petDir, f)).find((p) => existsSync(p));
        if (found) sheetPath = found;
        else continue;
      }
      if (!within(rootDir, petDir)) continue;
      sheetPath = safeImage(petDir, sheetPath);
      if (!sheetPath) continue;

      const rawId = String(meta.id || ent.name).replace(/[^a-zA-Z0-9_-]/g, '-');
      const id = `${source}:${rawId}`;
      const spriteVersion = Number(meta.spriteVersionNumber || meta.version || 2);
      const item = {
        id,
        rawId,
        displayName: meta.displayName || meta.name || ent.name,
        description: meta.description || (isSingleImage ? '1-PNG animated companion' : `${source} spritesheet companion`),
        descriptionZh: meta.descriptionZh || (isSingleImage ? '单图生成的弹性动态伴宠' : undefined),
        source,
        kind: isSingleImage ? 'single_image' : 'spritesheet',
        deletable: source === 'hatched' && isSingleImage,
        spriteVersion,
        gazeAnchor: meta.gazeAnchor || { x: 0.5, y: 0.3 },
        animation: meta.animation || null,
        sheetUrl: `/api/pets/sheet?id=${encodeURIComponent(id)}&v=${Math.round(statSync(sheetPath).mtimeMs)}`,
        accent: source === 'codex' ? '#8b5cf6' : (isSingleImage ? '#ec4899' : '#10b981'),
      };
      nextMap.set(id, { rootDir, dir: petDir, sheetPath, item });
      sprites.push(item);
    }
  }

  discoveredSpriteMap = nextMap;
  // Put discovered Codex & Hatched pets first so users with ~/.codex/pets see them immediately!
  return [...sprites, ...BUILTIN_PETS];
}

// ---------------------------------------------------------------------------
// Live Agent Lifecycle + Subagent / Swarm Reader (read-only)
// ---------------------------------------------------------------------------
const transcriptCache = new Map(); // convId -> { mtimeMs, size, parsed }

function classifyToolMood(toolName) {
  const n = String(toolName || '').toLowerCase();
  if (!n) return 'working';
  if (/read_file|view_file|search|batch_search|quick_outline|read_slices|list_|grep|find|browser/.test(n)) {
    return 'review';
  }
  if (/ask_question|wait|schedule/.test(n)) return 'waiting';
  return 'working';
}

function shortToolLabel(toolName) {
  switch (classifyToolMood(toolName)) {
    case 'review': return 'Reviewing files...';
    case 'waiting': return 'Waiting...';
    default: return 'Using a tool...';
  }
}

function privateHookActivity(mood) {
  return ({ working: 'Working...', review: 'Reviewing files...', waiting: 'Thinking...',
    failed: 'Hit an error', sleeping: 'Resting...', jumping: 'Done!', waving: 'Session started!' })[mood] || '';
}

function parseTranscriptState(convId) {
  if (!ENABLE_TRANSCRIPTS) return null;
  const brainDir = findBrainConvDir(convId);
  if (!brainDir) return null;
  const tp = join(brainDir, '.system_generated', 'logs', 'transcript.jsonl');
  // Use one opened file for both metadata and bounded content.
  const snapshot = readContainedSnapshot(brainDir, tp, 16 * 1024 * 1024);
  if (!snapshot) return null;
  const { bytes, stat: st } = snapshot;
  const cached = transcriptCache.get(convId);
  // The mood also depends on the transcript's age, so refresh it until it has settled.
  const moodFresh = cached && (cached.parsedAt - st.mtimeMs > 45000 || Date.now() - cached.parsedAt < 5000);
  if (moodFresh && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.parsed;

  let mood = 'idle';
  let activity = '';
  let waitingForUser = false;
  let stepCount = 0;
  let totalOutputTokens = 0;
  let contextTokens = 0;
  let cacheHitPct = 0;
  let toolCallsCount = 0;
  let lastUpdatedMs = st.mtimeMs;
  const subagents = new Map(); // subConvId -> { conversationId, role, typeName }

  try {
    const raw = bytes.toString('utf8');
    const lines = raw.split('\n');
    let lastStep = null;

    for (const line of lines) {
      if (!line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      stepCount++;
      lastStep = obj;

      if (typeof obj.output_tokens === 'number') {
        totalOutputTokens += obj.output_tokens;
      }

      if (obj.type === 'PLANNER_RESPONSE') {
        const inTok = typeof obj.input_tokens === 'number' ? obj.input_tokens : 0;
        const cacheTok = typeof obj.cache_read_tokens === 'number' ? obj.cache_read_tokens : 0;
        const outTok = typeof obj.output_tokens === 'number' ? obj.output_tokens : 0;
        if (inTok + cacheTok > 0) {
          contextTokens = inTok + cacheTok + outTok;
          cacheHitPct = Math.round((cacheTok / (inTok + cacheTok)) * 100);
        }
        if (Array.isArray(obj.tool_calls)) toolCallsCount += obj.tool_calls.length;
      }

      // Capture spawned subagent conversationId from invoke_subagent tool output
      if (obj.type === 'GENERIC' && typeof obj.content === 'string' && obj.content.includes('Created the following subagent')) {
        const m = /"conversationId"\s*:\s*"([0-9a-f-]{8,})"/i.exec(obj.content);
        if (m) {
          subagents.set(m[1], {
            conversationId: m[1],
            role: 'Subagent',
            typeName: 'agent',
          });
        }
      }
    }

    const ageMs = Date.now() - lastUpdatedMs;
    if (lastStep) {
      const contentStr = String(lastStep.content || '');
      if (/RESOURCE_EXHAUSTED|quota|429/i.test(contentStr) && lastStep.type === 'ERROR_MESSAGE') {
        mood = 'sleeping';
        activity = 'Quota rest...';
      } else if (lastStep.type === 'ERROR_MESSAGE' || lastStep.status === 'ERROR') {
        mood = 'failed';
        activity = 'Hit an error';
      } else if (lastStep.type === 'PLANNER_RESPONSE') {
        if (Array.isArray(lastStep.tool_calls) && lastStep.tool_calls.length > 0) {
          const lastTc = lastStep.tool_calls[lastStep.tool_calls.length - 1];
          if (lastTc?.name === 'ask_question') {
            waitingForUser = true;
            mood = 'waiting';
            activity = 'Waiting for your answer...';
          } else {
            mood = ageMs > 45000 ? 'waiting' : classifyToolMood(lastTc?.name);
            activity = shortToolLabel(lastTc?.name);
          }
        } else if (lastStep.status === 'RUNNING' || ageMs < 6000) {
          mood = 'waiting';
          activity = 'Thinking...';
        } else if (ageMs < 20000) {
          mood = 'jumping';
          activity = 'Done!';
        } else {
          mood = 'idle';
          activity = '';
        }
      } else if (lastStep.type === 'USER_INPUT') {
        mood = ageMs < 20000 ? 'waiting' : 'idle';
        activity = ageMs < 20000 ? 'Reading your prompt...' : '';
      } else if (lastStep.type === 'GENERIC') {
        if (/Command exited with code [1-9]/.test(contentStr) && ageMs < 15000) {
          mood = 'failed';
          activity = 'Command failed';
        } else if (ageMs < 25000) {
          mood = 'working';
          activity = 'Processing tool output...';
        } else {
          mood = 'idle';
        }
      }
    }
  } catch {
    // ignore parse failure
  }

  // Also check native swarm roster if present!
  const swarmMembersPath = join(brainDir, '.system_generated', 'swarm', 'members.json');
  {
    try {
      const roster = readContainedFile(brainDir, swarmMembersPath, 256 * 1024);
      const swarm = roster ? JSON.parse(roster.toString('utf8')) : {};
      const members = swarm?.members || {};
      for (const info of Object.values(members)) {
        if (!info?.conversation_id || !ID_RE.test(info.conversation_id) || info.conversation_id === convId || info.killed) continue;
        subagents.set(info.conversation_id, {
          conversationId: info.conversation_id,
          role: 'Swarm member',
          typeName: 'swarm',
        });
      }
    } catch {
      // ignore
    }
  }

  const contextLevel = contextTokens >= 220000 ? 'high' : (contextTokens >= 150000 ? 'warn' : 'ok');
  const parsed = {
    conversationId: convId,
    mood,
    activity,
    waitingForUser,
    stepCount,
    totalOutputTokens,
    contextTokens,
    cacheHitPct,
    contextLevel,
    toolCallsCount,
    updatedAt: lastUpdatedMs,
    subagents: [...subagents.values()].slice(-6),
  };
  transcriptCache.set(convId, { mtimeMs: st.mtimeMs, size: st.size, parsedAt: Date.now(), parsed });
  while (transcriptCache.size > 64) transcriptCache.delete(transcriptCache.keys().next().value);
  return parsed;
}

function readAllHookStates() {
  const merged = new Map();
  for (const dir of getHookDataDirs()) {
    for (const [cid, rec] of readHookRecords(dir)) {
      if (!(merged.get(cid)?.updatedAt >= rec.updatedAt)) merged.set(cid, rec);
    }
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Official ConversationService Multi-Session Tracker + Codex-Style Alerts
// ---------------------------------------------------------------------------
// observedAt is when the request behind this list was sent, receivedAt when it was answered.
let lsConvCache = { observedAt: 0, receivedAt: 0, list: [] };
let lsNextRequestAt = 0;
const LS_TIMEOUT_MS = 20000;
const LS_STALE_MS = 45000; // longer than one slow request plus the pause after it
let alertsSeeded = false;
const prevSessionSnapshot = new Map(); // convId -> { running, waiting, subIds: Set, repliedAt, endedAt }
const recentAlerts = []; // [{ id, ts, kind, conversationId, parentConversationId?, title, text }]
let alertSeq = 1;

function pushAlert(alert) {
  recentAlerts.unshift({ id: alertSeq++, ts: Date.now(), ...alert });
  if (recentAlerts.length > 12) recentAlerts.length = 12;
}

const lsStatus = new Map();
function logLsStatus(status, what = 'session list') { // only changes, never response contents or credentials
  if (status !== lsStatus.get(what)) console.log(`[agy-pet] ${what}: ${status}`);
  lsStatus.set(what, status);
}
const logLsError = (err, what) => logLsStatus(err instanceof SyntaxError ? 'invalid response' : err.message, what);
const isActiveRunState = (runState) => runState === 'RUN_STATE_RUNNING' || runState === 'RUN_STATE_CANCELLING';

// Listing can take seconds with a long history, so pollers share one request and
// get the previous list meanwhile. Only the first load waits, and only briefly.
let lsInFlight = null;
async function fetchLsConversations() {
  if (!lsInFlight && Date.now() >= lsNextRequestAt) {
    const startedAt = Date.now();
    lsInFlight = requestLsConversations().finally(() => {
      lsInFlight = null;
      // Rest at least as long as the request took, so a busy service is never kept busy by us.
      lsNextRequestAt = Date.now() + Math.max(1200, Date.now() - startedAt);
    });
  }
  if (!lsInFlight || lsConvCache.list.length > 0) return lsConvCache.list;
  return Promise.race([lsInFlight, new Promise((done) => setTimeout(done, 900, lsConvCache.list))]);
}

/** One ListConversations call. Resolves to null without a usable service, rejects when the call fails. */
async function listConversations(query) {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  const serviceURL = localServiceURL(lsAddr);
  if (!serviceURL || !csrf) {
    if (lsAddr) logLsStatus(serviceURL ? 'no service credential' : 'service address is not loopback');
    return null;
  }
  const payload = JSON.stringify(query);
  const data = await new Promise((resolveData, rejectData) => {
    const req = httpRequest(serviceURL, { method: 'POST', agent: false, headers: {
      'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload),
      'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': csrf,
    } }, res => {
      if (res.statusCode !== 200) { res.destroy(); rejectData(new Error(`Local service answered ${res.statusCode}`)); return; }
      let total = 0;
      const chunks = [];
      res.on('data', chunk => {
        total += chunk.length;
        if (total > 1024 * 1024) { req.destroy(new Error('Local response too large')); return; }
        chunks.push(chunk);
      });
      res.on('error', rejectData);
      res.on('end', () => {
        try { resolveData(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { rejectData(err); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('Local service timeout')), LS_TIMEOUT_MS);
    req.on('close', () => clearTimeout(timer));
    req.on('error', rejectData);
    req.end(payload);
  });
  return (Array.isArray(data?.conversations) ? data.conversations : []).filter(c => typeof c?.id === 'string' && ID_RE.test(c.id));
}

async function requestLsConversations() {
  const observedAt = Date.now();
  try {
    const found = await listConversations({ pageSize: 12, includeArchived: false });
    if (!found) return [];
    const convs = found.slice(0, 12).map(c => ({
      id: c.id,
      annotations: { title: SHOW_SESSION_TITLES ? String(c.annotations?.title || c.state?.summary || '').slice(0, 160) : '' },
      metadata: { projectId: ENABLE_AGENT_ACTIONS ? String(c.metadata?.projectId || '') : '' },
      state: { runState: c.state?.runState, updateTime: c.state?.updateTime },
    }));
    lsConvCache = { observedAt, receivedAt: Date.now(), list: convs };
    logLsStatus('ok');
    return convs;
  } catch (err) {
    logLsError(err);
    return lsConvCache.list;
  }
}

// The session list leaves out conversations that agents started, so a session that ended its
// turn to wait for subagents looks finished there. Ask for its children, one session at a time.
// A subagent waiting for its own long command is idle too, so after a Stop hook that was not fully idle,
// a recently active subagent counts as working. Without one, it is just a dev server or the like.
// shortcut: guesses by time, use a per-conversation "fully idle" state if ConversationService gets one.
const childChecks = new Map(); // parentId -> { observedAt, receivedAt, running, lastActiveAt }
const CHILD_ACTIVE_MS = 30 * 60000;
const CHILD_RECHECK_MS = 30000;
const CHILD_STALE_MS = 180000; // without an answer for this long, the session counts as finished
let childCheckBusy = false;
let childNextRequestAt = 0;
async function checkChildren(parentId) {
  if (childCheckBusy || Date.now() < childNextRequestAt) return;
  childCheckBusy = true;
  const observedAt = Date.now();
  try {
    const found = await listConversations({ pageSize: 100, parentConversationId: parentId, includeArchived: true });
    const children = (found || []).filter(c => c.metadata?.parentConversationId === parentId);
    childChecks.set(parentId, {
      observedAt,
      receivedAt: Date.now(),
      running: children.some(c => isActiveRunState(c.state?.runState)),
      lastActiveAt: Math.max(0, ...children.map(c => Date.parse(c.state?.updateTime) || 0)),
    });
    logLsStatus('ok', 'subagent check');
  } catch (err) {
    logLsError(err, 'subagent check');
  } finally {
    childCheckBusy = false;
    childNextRequestAt = Date.now() + Math.max(3000, Date.now() - observedAt);
  }
}

async function buildMultiSessionsState(focusConvId, showSubagents = true) {
  const now = Date.now();
  const hookMap = readAllHookStates();
  const lsList = await fetchLsConversations();
  const { observedAt, receivedAt } = lsConvCache;
  // If the service stops answering, its last rows are only good for titles; hooks take over the status.
  const lsFresh = now - receivedAt < LS_STALE_MS;

  const rawItems = [];
  const seenIds = new Set();

  for (const c of lsList) {
    if (!c?.id || seenIds.has(c.id)) continue;
    seenIds.add(c.id);
    rawItems.push({
      id: c.id,
      title: c.annotations?.title || `Session ${c.id.slice(0, 6)}`,
      projectId: c.metadata?.projectId || '',
      fromService: true,
      runState: c.state?.runState || 'RUN_STATE_IDLE',
      updateTimeMs: c.state?.updateTime ? Date.parse(c.state.updateTime) || 0 : 0,
    });
  }

  // Fallback for standalone mode or an unreachable service
  if (rawItems.length === 0 || !lsFresh) {
    for (const [cid, rec] of hookMap.entries()) {
      if (seenIds.has(cid)) continue;
      seenIds.add(cid);
      rawItems.push({
        id: cid,
        title: `Session ${cid.slice(0, 8)}`,
        projectId: '',
        runState: 'RUN_STATE_IDLE', // the hook record below decides
        updateTimeMs: rec.updatedAt || 0,
      });
    }
    rawItems.sort((a, b) => b.updateTimeMs - a.updateTimeMs);
  }

  const sessions = [];
  let runningCount = 0;
  let waitingCount = 0;
  let subagentsRunningCount = 0;

  const childChecksDue = [];

  const tracked = rawItems.slice(0, 12);
  for (const item of tracked) {
    const tr = parseTranscriptState(item.id);
    const hk = hookMap.get(item.id);
    const hkAge = hk ? now - (hk.updatedAt || 0) : Infinity;
    const trAge = tr ? now - (tr.updatedAt || 0) : Infinity;

    const hookRunning = Boolean(hk && hkAge < 15000 && hk.lastEvent !== 'Stop');
    // A row from before a Stop hook is outdated if no newer one arrived within 10 s.
    const stoppedSince = hk?.lastEvent === 'Stop' && hk.updatedAt > observedAt && hkAge > 10000;
    const lsRunning = lsFresh && !stoppedSince && isActiveRunState(item.runState);
    const turnRunning = lsRunning || hookRunning;

    const prev = prevSessionSnapshot.get(item.id);
    // A turn ends only on evidence newer than the last reply: a current service row or a Stop hook.
    // Hook silence alone can just be a slow tool.
    const repliedAt = prev?.repliedAt || 0;
    const stopHook = hk?.lastEvent === 'Stop' ? hk : null;
    const settled = (item.fromService && lsFresh && observedAt > repliedAt) || stopHook?.updatedAt > repliedAt;

    // The turn is over, but its subagents may not be. A lost Stop hook says nothing, so check then too.
    const endedAt = turnRunning || !settled ? 0 : Math.max(prev?.endedAt || now, stopHook?.updatedAt || 0);
    const mayHaveChildren = stopHook ? stopHook.fullyIdle === false && stopHook.mood !== 'failed' : true;
    let handedOff = false;
    if (endedAt && mayHaveChildren && item.fromService) {
      const last = childChecks.get(item.id);
      const check = last?.observedAt >= endedAt ? last : null;
      const stale = now - (check?.receivedAt || endedAt) > CHILD_STALE_MS;
      const busy = Boolean(check && (check.running || (stopHook && now - check.lastActiveAt < CHILD_ACTIVE_MS)));
      // A finishing subagent wakes its parent, so "none busy" needs a newer list that still shows the parent idle.
      const finished = check && !busy && observedAt > check.receivedAt;
      handedOff = !stale && (busy || Boolean(prev?.running && !finished));
      const recent = prev?.running || stopHook || now - item.updateTimeMs < 3600000;
      if (recent && (!check || (busy && now - check.receivedAt > CHILD_RECHECK_MS))) {
        childChecksDue.push({ id: item.id, observedAt: last?.observedAt || 0 });
      }
    }
    const running = turnRunning || handedOff;
    const waiting = Boolean(tr?.waitingForUser && (running || trAge < 180000));

    let mood = 'idle';
    let activity = '';
    if (hk && hkAge < trAge && hkAge < 25000) {
      mood = hk.mood || 'idle';
      activity = privateHookActivity(mood);
    } else if (tr) {
      mood = tr.mood || 'idle';
      activity = tr.activity || '';
    }
    if (handedOff || (running && (mood === 'idle' || mood === 'jumping'))) {
      mood = 'working';
      activity = handedOff ? 'Subagents working...' : 'Working...';
    }

    const updatedAt = Math.max(item.updateTimeMs || 0, hk?.updatedAt || 0, tr?.updatedAt || 0);
    const completedRecent = !running && (
      (hk?.lastEvent === 'Stop' && hk.mood !== 'failed' && hkAge < 180000) ||
      (!hk && trAge < 90000 && (tr?.stepCount || 0) > 0)
    );
    const hasError = mood === 'failed' && Math.min(hkAge, trAge) < 60000;

    let status = 'idle';
    if (waiting) status = 'waiting';
    else if (running) status = 'running';
    else if (hasError) status = 'error';
    else if (completedRecent) status = 'completed';

    if (running) runningCount++;
    if (waiting) waitingCount++;

    // Build enriched subagents for this session
    const subList = [];
    if (tr?.subagents?.length) {
      for (let i = 0; i < tr.subagents.length; i++) {
        const sub = tr.subagents[i];
        const subTr = parseTranscriptState(sub.conversationId);
        const subHk = hookMap.get(sub.conversationId);
        const subHkAge = subHk ? now - (subHk.updatedAt || 0) : Infinity;
        const subTrAge = subTr ? now - (subTr.updatedAt || 0) : Infinity;
        const subActive = (subHk && subHkAge < 20000 && subHk.lastEvent !== 'Stop') || (subTrAge < 25000 && subTr?.mood && subTr.mood !== 'idle' && subTr.mood !== 'jumping');
        let subMood = (subHk && subHkAge < subTrAge) ? (subHk.mood || 'idle') : (subTr?.mood || 'idle');
        if (!subActive && subMood !== 'idle' && Math.min(subHkAge, subTrAge) > 30000) {
          subMood = 'idle';
        }
        if (subActive) subagentsRunningCount++;
        const fallbackPet = BUILTIN_PETS[i % BUILTIN_PETS.length];
        subList.push({
          conversationId: sub.conversationId,
          parentConversationId: item.id,
          role: sub.role,
          typeName: sub.typeName,
          mood: subMood,
          activity: subActive ? (subTr?.activity || privateHookActivity(subMood) || 'Running...') : '',
          petId: fallbackPet.id,
          active: Boolean(subActive),
          updatedAt: Math.max(subHk?.updatedAt || 0, subTr?.updatedAt || 0),
        });
      }
    }

    // Detect live Codex-style transitions!
    const curSubIds = new Set(subList.map((s) => s.conversationId));
    if (alertsSeeded && prev) {
      if (prev.running && !running && settled) {
        if (hasError) {
          pushAlert({
            kind: 'error',
            conversationId: item.id,
            title: item.title,
          });
        } else {
          pushAlert({
            kind: 'completed',
            conversationId: item.id,
            title: item.title,
          });
        }
      } else if (!prev.waiting && waiting) {
        pushAlert({
          kind: 'waiting',
          conversationId: item.id,
          title: item.title,
        });
      }
      for (const s of subList) {
        if (!prev.subIds.has(s.conversationId)) {
          pushAlert({
            kind: 'subagent',
            conversationId: s.conversationId,
            parentConversationId: item.id,
            title: s.role,
          });
        }
      }
    }
    prevSessionSnapshot.set(item.id, { running: running || Boolean(prev?.running && !settled), waiting, subIds: curSubIds, repliedAt, endedAt });

    sessions.push({
      id: item.id,
      title: item.title,
      projectId: item.projectId,
      running,
      waiting,
      status,
      mood,
      activity: running || waiting || hasError ? activity : '',
      contextTokens: tr?.contextTokens || 0,
      cacheHitPct: tr?.cacheHitPct || 0,
      contextLevel: tr?.contextLevel || 'ok',
      updatedAt,
      isFocused: item.id === focusConvId,
      subagents: showSubagents ? subList : [],
    });
  }

  alertsSeeded = true;
  childChecksDue.sort((a, b) => a.observedAt - b.observedAt);
  if (childChecksDue.length) checkChildren(childChecksDue[0].id);

  // Sort: running/waiting first, then most recently updated
  sessions.sort((a, b) => {
    const aPri = a.running || a.waiting ? 1 : 0;
    const bPri = b.running || b.waiting ? 1 : 0;
    if (aPri !== bPri) return bPri - aPri;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  return {
    sessions,
    summary: {
      total: sessions.length,
      running: runningCount,
      waiting: waitingCount,
      subagentsRunning: subagentsRunningCount,
      bridgeConnected: uiBridgeClients.size > 0,
    },
    alerts: recentAlerts.slice(0, 5),
  };
}

// ---------------------------------------------------------------------------
// Sidecar <-> Overlay Instant UI Bridge (SSE + ACK Failover + Poll Fallback)
// ---------------------------------------------------------------------------
const uiBridgeClients = new Map(); // res -> { id, bridgeId, visible, pageVisible, conversationId, ts, lastActiveTs }
const pollingBridges = new Map();  // bridgeId -> { visible, pageVisible, conversationId, lastActiveTs }
let bridgeSeq = 1;
let focusReqSeq = 1;
let pendingFocus = null; // { reqId, conversationId, parentConversationId, ts, delivered, triedIds }

function pruneStalePollers(now = Date.now()) {
  for (const [bid, info] of pollingBridges.entries()) {
    if (now - (info.lastActiveTs || 0) > 15000) {
      pollingBridges.delete(bid);
    }
  }
}

function updateBridgeMeta(bridgeId, { visible, pageVisible, conversationId } = {}) {
  if (!bridgeId) return;
  const now = Date.now();
  const prev = pollingBridges.get(bridgeId) || {};
  const next = {
    visible: typeof visible === 'boolean' ? visible : Boolean(prev.visible),
    pageVisible: typeof pageVisible === 'boolean' ? pageVisible : (prev.pageVisible !== false),
    conversationId: conversationId || prev.conversationId || '',
    lastActiveTs: now,
  };
  pollingBridges.set(bridgeId, next);
  for (const [clientRes, meta] of uiBridgeClients.entries()) {
    if (clientRes.writableEnded || clientRes.destroyed) {
      uiBridgeClients.delete(clientRes);
      continue;
    }
    if (meta.bridgeId === bridgeId) {
      meta.visible = next.visible;
      meta.pageVisible = next.pageVisible;
      if (next.conversationId) meta.conversationId = next.conversationId;
      meta.lastActiveTs = now;
    }
  }
}

function rankUiBridgeClients(focusedConvId = '') {
  const now = Date.now();
  const ranked = [];
  for (const [clientRes, meta] of uiBridgeClients.entries()) {
    if (clientRes.writableEnded || clientRes.destroyed) {
      uiBridgeClients.delete(clientRes);
      continue;
    }
    const lastActive = meta.lastActiveTs || meta.ts || 0;
    const fresh = now - lastActive < 15000;
    const matchFocused = Boolean(focusedConvId && meta.conversationId === focusedConvId);
    let tier = 0;
    if (meta.visible && meta.pageVisible && matchFocused) tier = 4;
    else if (meta.visible && meta.pageVisible) tier = 3;
    else if (meta.pageVisible && matchFocused) tier = 2;
    else if (meta.pageVisible && fresh) tier = 1;
    ranked.push({ res: clientRes, meta, tier, lastActive });
  }
  ranked.sort((a, b) => (b.tier - a.tier) || (b.lastActive - a.lastActive) || (b.meta.ts - a.meta.ts));
  return ranked;
}

function sendFocusToClient(entry, reqObj) {
  const payload = JSON.stringify({
    type: 'focus-conversation',
    reqId: reqObj.reqId,
    conversationId: reqObj.conversationId,
    parentConversationId: reqObj.parentConversationId,
    ts: reqObj.ts,
  });
  try {
    entry.res.write(`data: ${payload}\n\n`);
    reqObj.triedIds.add(entry.meta.id);
    console.log('[agy-pet] focus delivered via SSE');
    return true;
  } catch {
    uiBridgeClients.delete(entry.res);
    return false;
  }
}

function broadcastFocusConversation(conversationId, parentConversationId = '') {
  if (!conversationId) return { sent: 0, clients: uiBridgeClients.size, pollingClients: 0, reqId: 0 };
  pruneStalePollers();
  const focusedConvId = resolveActiveConversationId();
  const ranked = rankUiBridgeClients(focusedConvId);
  const reqObj = {
    reqId: focusReqSeq++,
    conversationId,
    parentConversationId,
    ts: Date.now(),
    delivered: false,
    triedIds: new Set(),
  };
  pendingFocus = reqObj;

  let sent = 0;
  for (const entry of ranked) {
    if (sendFocusToClient(entry, reqObj)) {
      sent = 1;
      break;
    }
  }

  // If primary SSE client is half-open or buffered by proxy and does not ACK within 220ms,
  // fail over to the next ranked SSE client (deduplicated client-side by reqId).
  if (ranked.length > 1) {
    const failover = setTimeout(() => {
      if (pendingFocus !== reqObj || reqObj.delivered) return;
      const nextRanked = rankUiBridgeClients(resolveActiveConversationId());
      const next = nextRanked.find((e) => !reqObj.triedIds.has(e.meta.id));
      if (next) sendFocusToClient(next, reqObj);
    }, 220);
    failover.unref?.();
  }

  return {
    sent,
    clients: ranked.length,
    pollingClients: pollingBridges.size,
    reqId: reqObj.reqId,
  };
}

async function buildLiveSnapshot(convId) {
  const pets = discoverAllPets();
  const profile = readProfile();

  // Default to first discovered Codex/hatched pet if user hasn't picked one yet!
  if (!profile.activePetId || !pets.some((p) => p.id === profile.activePetId)) {
    profile.activePetId = pets[0]?.id || 'builtin:mochi';
  }

  const multi = await buildMultiSessionsState(convId, profile.showSubagents !== false);

  // If convId wasn't specified or another session is actively running, pick smart focus
  let effectiveConvId = typeof convId === 'string' && ID_RE.test(convId) ? convId : '';
  if (!effectiveConvId && multi.sessions.length > 0) {
    effectiveConvId = multi.sessions[0].id;
  }

  const transcript = effectiveConvId ? parseTranscriptState(effectiveConvId) : null;
  const hookState = effectiveConvId ? readAllHookStates().get(effectiveConvId) : null;
  const focusedSession = multi.sessions.find((s) => s.id === effectiveConvId);

  // Merge hook state + transcript + live ConversationService runState
  let mood = 'idle';
  let activity = '';
  const now = Date.now();

  const hookAge = hookState ? now - (hookState.updatedAt || 0) : Infinity;
  const trAge = transcript ? now - (transcript.updatedAt || 0) : Infinity;

  if (hookState && hookAge < trAge && hookAge < 25000) {
    mood = hookState.mood || 'idle';
    activity = privateHookActivity(mood);
  } else if (transcript) {
    mood = transcript.mood || 'idle';
    activity = transcript.activity || '';
  }
  if (focusedSession?.running && (mood === 'idle' || mood === 'jumping')) {
    mood = 'working';
    activity = focusedSession.activity || 'Working...';
  }

  // Expire celebratory/waving/failed states gracefully back to idle after a short beat
  const freshestAge = Math.min(hookAge, trAge);
  if (!focusedSession?.running) {
    if ((mood === 'jumping' || mood === 'waving') && freshestAge > 9000) {
      mood = 'idle';
      activity = '';
    } else if (mood === 'failed' && freshestAge > 18000) {
      mood = 'idle';
      activity = '';
    } else if (mood !== 'idle' && mood !== 'sleeping' && freshestAge > 60000) {
      mood = 'idle';
      activity = '';
    }
  }

  // Award real coding XP when new steps land in this conversation!
  if (effectiveConvId && transcript && transcript.stepCount > 0) {
    // Re-read: a click may have changed the profile while the session list was loading.
    const latest = readProfile();
    const seenMap = new Map(latest.seenStepCount);
    const hasSeen = seenMap.has(effectiveConvId);
    const prevSteps = seenMap.get(effectiveConvId) || 0;
    if (!hasSeen) {
      const initDelta = trAge <= 120000 ? Math.min(12, transcript.stepCount) : 0;
      if (initDelta > 0) latest.xp += initDelta * 6;
      seenMap.set(effectiveConvId, transcript.stepCount);
      latest.seenStepCount = [...seenMap].slice(-512);
      try {
        writeProfile(latest);
      } catch {
        // ignore
      }
    } else if (transcript.stepCount > prevSteps) {
      const delta = Math.min(50, transcript.stepCount - prevSteps);
      latest.xp += delta * 6;
      seenMap.set(effectiveConvId, transcript.stepCount);
      latest.seenStepCount = [...seenMap].slice(-512);
      try {
        writeProfile(latest);
      } catch {
        // ignore
      }
    }
  }

  profile.xp = readProfile().xp;

  const companions = (profile.showSubagents !== false && focusedSession?.subagents)
    ? focusedSession.subagents
    : [];

  const level = Math.floor(Math.sqrt((profile.xp || 0) / 35)) + 1;
  const curLevelXp = Math.pow(level - 1, 2) * 35;
  const nextLevelXp = Math.pow(level, 2) * 35;

  return {
    conversationId: effectiveConvId || null,
    capabilities: { transcriptMetrics: ENABLE_TRANSCRIPTS, agentActions: ENABLE_AGENT_ACTIONS, sessionTitles: SHOW_SESSION_TITLES, hostSdk: ENABLE_HOST_SDK },
    mood,
    activity,
    stats: {
      xp: profile.xp || 0,
      level,
      levelProgress: nextLevelXp > curLevelXp ? (profile.xp - curLevelXp) / (nextLevelXp - curLevelXp) : 0,
      affinity: profile.affinity ?? 50,
      treatsFed: profile.treatsFed || 0,
      petsGiven: profile.petsGiven || 0,
      sessionSteps: transcript?.stepCount || 0,
      sessionTokens: transcript?.totalOutputTokens || 0,
      sessionTools: transcript?.toolCallsCount || 0,
      contextTokens: transcript?.contextTokens || 0,
      cacheHitPct: transcript?.cacheHitPct || 0,
      contextLevel: transcript?.contextLevel || 'ok',
    },
    profile: {
      activePetId: profile.activePetId,
      scene: profile.scene || 'minimal',
      overlayBackdrop: Boolean(profile.overlayBackdrop),
      showSubagents: profile.showSubagents !== false,
      soundEnabled: Boolean(profile.soundEnabled),
      petScale: Math.min(1.65, Math.max(0.6, Number(profile.petScale) || 1.0)),
    },
    pets,
    companions,
    sessions: multi.sessions,
    sessionSummary: multi.summary,
    alerts: multi.alerts,
  };
}

// ---------------------------------------------------------------------------
// Active Conversation Auto-Resolution (for frameless floating overlay mode)
// ---------------------------------------------------------------------------
function resolveActiveConversationId() {
  const recs = [...readAllHookStates()].map(([cid, rec]) => ({ cid, updatedAt: rec.updatedAt }));
  recs.sort((a, b) => b.updatedAt - a.updatedAt);

  // If newest hook entry is a subagent of a recently active parent, follow the parent
  if (recs.length > 0 && Date.now() - recs[0].updatedAt < 30 * 60 * 1000) {
    const topId = recs[0].cid;
    for (let i = 1; i < Math.min(recs.length, 6); i++) {
      if (recs[0].updatedAt - recs[i].updatedAt > 60000) break;
      const tr = parseTranscriptState(recs[i].cid);
      if (tr?.subagents?.some((s) => s.conversationId === topId)) {
        return recs[i].cid;
      }
    }
    return topId;
  }

  if (!ENABLE_TRANSCRIPTS) return recs[0]?.cid || '';
  // Fallback: newest modified transcript.jsonl across Antigravity brain dirs
  let bestId = recs[0]?.cid || '';
  let bestMtime = recs[0]?.updatedAt || 0;
  for (const appData of resolveAppDataDirs()) {
    const brain = join(appData, 'brain');
    let entries;
    try {
      entries = readdirSync(brain, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || !ID_RE.test(ent.name)) continue;
      const tp = join(brain, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = statSync(tp);
        if (st.mtimeMs > bestMtime) {
          bestMtime = st.mtimeMs;
          bestId = ent.name;
        }
      } catch {
        // ignore
      }
    }
  }
  return bestId;
}

// ---------------------------------------------------------------------------
// Native macOS Frameless Transparent Floating Overlay Manager (zero host patch)
// ---------------------------------------------------------------------------
const OVERLAY_DIR = resolve(__dirname, '..', '..', 'native', 'macos');
const OVERLAY_SWIFT = join(OVERLAY_DIR, 'PetOverlay.swift');
let overlayChild = null;
let overlayToken = '';
let overlayReadToken = '';
let overlayBuildDir = null;

function isOverlayRunning() {
  return Boolean(overlayChild && overlayChild.exitCode === null && !overlayChild.killed);
}

function cleanOverlayBuild(dir) {
  if (dir) try { rmSync(dir, { recursive: true, force: true }); } catch {}
}

function nativeEnvironment() {
  // Do not pass host credentials, API tokens, NODE_OPTIONS or loader overrides.
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  for (const key of ['HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER', 'LOGNAME']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function ensureOverlayBinary() {
  if (process.platform !== 'darwin' || !existsSync(OVERLAY_SWIFT)) return null;
  let dir;
  try {
    dir = mkdtempSync(join(tmpdir(), 'agy-pet-overlay-'));
    chmodSync(dir, 0o700);
    // Always compile audited source; never execute a cached checkout binary.
    const bin = join(dir, 'agy-pet-overlay');
    execFileSync('/usr/bin/swiftc', [
      '-O', OVERLAY_SWIFT, '-o', bin,
      '-framework', 'AppKit', '-framework', 'WebKit',
      '-framework', 'CoreGraphics', '-framework', 'Carbon',
    ], { env: nativeEnvironment(), stdio: 'ignore', timeout: 45000 });
    if (!statSync(bin).isFile()) throw new Error('Invalid overlay output');
    chmodSync(bin, 0o700);
    return { bin, dir };
  } catch {
    cleanOverlayBuild(dir);
    return null;
  }
}

function getOverlayStatus() {
  return {
    supported: process.platform === 'darwin' && existsSync(OVERLAY_SWIFT),
    running: isOverlayRunning(),
    pid: isOverlayRunning() ? overlayChild.pid : null,
  };
}

function startOverlay(lang) {
  if (isOverlayRunning()) return getOverlayStatus();
  if (!UI_TOKEN.trim()) return { ...getOverlayStatus(), error: 'Authentication unavailable' };
  const build = ensureOverlayBinary();
  if (!build) return { ...getOverlayStatus(), error: 'Overlay binary unavailable' };

  const systemLang = Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh') ? 'zh' : 'en';
  const safeLang = lang === 'en' || lang === 'zh' ? lang : (readProfile().overlayLang || systemLang);
  const qs = new URLSearchParams({ overlay: '1', lang: safeLang });
  const token = randomBytes(32).toString('hex');
  const overlayUrl = `http://${BIND_HOST}:${ACTIVE_PORT}/?${qs.toString()}`;

  const child = spawn(
    build.bin,
    [
      '--url', overlayUrl,
      '--data-dir', getPersistentDataDir(),
      '--parent-pid', String(process.pid),
      '--lang', safeLang,
    ],
    { stdio: ['pipe', 'ignore', 'ignore'], env: nativeEnvironment() }
  );
  overlayChild = child;
  overlayToken = token;
  overlayReadToken = randomBytes(32).toString('hex');
  overlayBuildDir = build.dir;
  const cleanup = (code) => {
    cleanOverlayBuild(build.dir);
    if (code === 10) { // "Quit Floating Pet" in its menu
      const profile = readProfile();
      profile.overlayAutoStart = false;
      try { writeProfile(profile); } catch {}
    }
    if (overlayChild === child) { overlayChild = null; overlayToken = ''; overlayReadToken = ''; overlayBuildDir = null; }
  };
  child.once('exit', cleanup);
  child.once('error', cleanup);
  child.stdin.on('error', () => { try { child.kill(); } catch {} });
  child.stdin.end(token + '\n');

  const profile = readProfile();
  profile.overlayAutoStart = true;
  profile.overlayLang = safeLang;
  try { writeProfile(profile); } catch {}
  return getOverlayStatus();
}

function stopOverlay(persistOff = true) {
  if (overlayChild) {
    try { overlayChild.kill('SIGTERM'); } catch {}
    overlayChild = null;
  }
  overlayToken = '';
  overlayReadToken = '';
  cleanOverlayBuild(overlayBuildDir);
  overlayBuildDir = null;
  if (persistOff) {
    const profile = readProfile();
    profile.overlayAutoStart = false;
    try { writeProfile(profile); } catch {}
  }
  return getOverlayStatus();
}

process.on('exit', () => stopOverlay(false));
process.on('SIGTERM', () => { stopOverlay(false); process.exit(0); });
process.on('SIGINT', () => { stopOverlay(false); process.exit(0); });

// ---------------------------------------------------------------------------
// AgentAPI helper (for /_sidecar/* compatibility)
// ---------------------------------------------------------------------------
function execAgentApi(args, { projectId } = {}) {
  if (!ENABLE_AGENT_ACTIONS) throw new Error('Agent actions disabled');
  if (!validProjectId(projectId)) throw new Error('Invalid project ID');
  const exe = process.env.ANTIGRAVITY_AGENTAPI_EXE;
  if (!exe || !isAbsolute(exe)) throw new Error('Explicit absolute host AgentAPI executable required');
  const file = realpathSync(exe);
  if (!statSync(file).isFile()) throw new Error('Invalid host AgentAPI executable');
  const env = nativeEnvironment();
  // Host-provided Antigravity configuration is trusted only for explicit agent opt-in.
  for (const [key,value] of Object.entries(process.env)) {
    if (/^ANTIGRAVITY_[A-Z0-9_]+$/.test(key) && value !== undefined) env[key] = value;
  }
  if (projectId) env.ANTIGRAVITY_PROJECT_ID = projectId;
  const execArgs = ['agentapi', ...args];
  const out = execFileSync(file, execArgs, { encoding: 'utf8', env, timeout: 15000, maxBuffer: 1024 * 1024 }).trim();
  if (!out) return {};
  try {
    return JSON.parse(out);
  } catch {
    return { raw: out };
  }
}

// ---------------------------------------------------------------------------
// HTTP Server
// ---------------------------------------------------------------------------
function validateToken(req, url) {
  return authenticated(req, url, UI_TOKEN) ||
    Boolean(overlayToken && authenticated(req, url, overlayToken)) ||
    Boolean(UI_TOKEN.trim() && authenticated(req, url, HOST_READ_TOKEN, true)) ||
    Boolean(overlayReadToken && url.pathname === '/api/pets/sheet' && authenticated(req, url, overlayReadToken, true));
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    let body = '';
    req.on('data', (c) => {
      body += c.toString('utf8');
      if (body.length > 6 * 1024 * 1024) {
        rejectBody(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body.trim()) return resolveBody({});
      try {
        resolveBody(JSON.parse(body));
      } catch {
        rejectBody(new Error('Invalid JSON'));
      }
    });
    req.on('error', rejectBody);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function servePublic(res, relPath) {
  const safe = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = join(PUBLIC_DIR, safe);
  const bytes = readContainedFile(PUBLIC_DIR, full, 16 * 1024 * 1024);
  if (!bytes) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = extname(full).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(bytes);
}

const server = createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url || '/', `http://${BIND_HOST}:${ACTIVE_PORT || 80}`); }
  catch { sendJson(res, 400, { error: 'Invalid request URL' }); return; }
  const pathname = url.pathname;

  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "object-src 'none'; base-uri 'none'; form-action 'none'");
  try {
    if (req.method === 'GET' && pathname === '/overlay-preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(OVERLAY_PRELOAD_JS);
      return;
    }
    if (req.method === 'GET' && pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(PRELOAD_JS);
      return;
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      if (url.searchParams.get('overlay') === '1') {
        // Native overlay has no host SDK or external network dependencies.
        res.setHeader('Content-Security-Policy', PASSIVE_CSP + "; frame-ancestors 'none'");
        const page = readContainedFile(PUBLIC_DIR, join(PUBLIC_DIR,'index.html'), 256 * 1024);
        if (!page) { sendJson(res, 404, { error: 'Page unavailable' }); return; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(page.toString('utf8').replace('src="/preload.js"', 'src="/overlay-preload.js"'));
      } else {
        if (!ENABLE_HOST_SDK) res.setHeader('Content-Security-Policy', PASSIVE_CSP);
        servePublic(res, 'index.html');
      }
      return;
    }

    if (
      req.method === 'GET' &&
      (pathname === '/styles.css' ||
        pathname === '/boot.js' ||
        pathname === '/i18n.js' ||
        pathname === '/sprites.js' ||
        pathname === '/engine.js' ||
        pathname === '/app.js' ||
        /^\/scenes\/[a-z0-9_-]+\.(jpg|jpeg|png|webp)$/i.test(pathname))
    ) {
      servePublic(res, pathname.slice(1));
      return;
    }

    if (req.method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, { ok: true, port: ACTIVE_PORT, pets: discoverAllPets().length });
      return;
    }

    if (!validateToken(req, url)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/read-token') {
      // A scoped token may never mint another token; this route requires full header auth.
      sendJson(res, 200, { token: authenticated(req, url, UI_TOKEN) ? HOST_READ_TOKEN : overlayReadToken });
      return;
    }

    // Backend policy applies to both native UI and SDK compatibility endpoints.
    if (!ENABLE_AGENT_ACTIONS && req.method === 'POST' && (
      pathname.startsWith('/_sidecar/') || pathname === '/api/sessions/reply' || pathname === '/api/sessions/new'
    )) {
      sendJson(res, 403, { error: 'Agent actions disabled by local configuration' });
      return;
    }

    // Built-in /_sidecar/* routes
    if (req.method === 'POST' && pathname === '/_sidecar/get-conversation-metadata') {
      const data = await readJsonBody(req);
      if (typeof data.conversationId !== 'string' || !ID_RE.test(data.conversationId)) { sendJson(res, 400, { error: 'Invalid conversation ID' }); return; }
      const result = execAgentApi(['get-conversation-metadata', data.conversationId]);
      // Do not return raw metadata or transcript content to the pet UI.
      sendJson(res, 200, { conversationId: String(data.conversationId || ''), available: Boolean(result) });
      return;
    }
    if (req.method === 'POST' && pathname === '/_sidecar/send-message') {
      const data = await readJsonBody(req);
      if (typeof data.conversationId !== 'string' || !ID_RE.test(data.conversationId) || !validAgentInput(data.message) || !validProjectId(data.projectId) || (data.title && !validAgentInput(data.title,80))) { sendJson(res, 400, { error: 'Invalid agent input' }); return; }
      const args = ['send-message'];
      if (data.title) args.push('--title', data.title);
      args.push(data.conversationId, data.message);
      execAgentApi(args, { projectId: data.projectId });
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'POST' && pathname === '/_sidecar/new-conversation') {
      const data = await readJsonBody(req);
      const model = data.model || 'flash';
      if (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(model) || !validAgentInput(data.message) || !validProjectId(data.projectId)) { sendJson(res, 400, { error: 'Invalid agent input' }); return; }
      execAgentApi(['new-conversation', '--model', model, data.message], { projectId: data.projectId });
      sendJson(res, 200, { ok: true });
      return;
    }

    // Upload a single static PNG / WebP / JPEG image to create an instant animated companion
    if (req.method === 'POST' && pathname === '/api/pets/upload') {
      const data = await readJsonBody(req);
      const dataUrl = String(data.dataUrl || '');
      const m = /^data:image\/(png|webp|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
      if (!m) {
        sendJson(res, 400, { error: 'Please upload a valid PNG, WebP, or JPEG image.' });
        return;
      }
      const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
      const buf = Buffer.from(m[2], 'base64');
      if (!imageSignature(buf, ext) || buf.length > 4 * 1024 * 1024) {
        sendJson(res, 400, { error: 'Image must have a valid supported image signature and be under 4 MB.' });
        return;
      }
      const displayName = String(data.name || '').trim().slice(0, 32) || 'My Pet';
      const slugBase = displayName
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24) || 'custom';
      const rawId = `${slugBase}-${randomBytes(8).toString('hex')}`;
      const petsRoot = join(getPersistentDataDir(), 'pets');
      const petDir = join(petsRoot, rawId);
      mkdirSync(petsRoot, { recursive: true, mode: 0o700 });
      mkdirSync(petDir, { mode: 0o700 });
      const imageFile = `image.${ext}`;
      writeFileSync(join(petDir, imageFile), buf, { flag: 'wx', mode: 0o600 });
      writeFileSync(
        join(petDir, 'pet.json'),
        JSON.stringify(
          {
            id: rawId,
            displayName,
            kind: 'single_image',
            imagePath: imageFile,
            description: 'Custom 1-PNG procedurally animated companion',
            descriptionZh: '单图导入的弹性动态伴宠',
          },
          null,
          2
        ),
        'utf8'
      );
      const profile = readProfile();
      profile.activePetId = `hatched:${rawId}`;
      writeProfile(profile);
      discoverAllPets();
      const convId = data.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || resolveActiveConversationId();
      sendJson(res, 200, await buildLiveSnapshot(convId));
      return;
    }

    // Delete a user-uploaded 1-PNG custom pet cleanly (never touches ~/.codex/pets/ or builtins)
    if (req.method === 'POST' && pathname === '/api/pets/delete') {
      const data = await readJsonBody(req);
      const petId = String(data.petId || '');
      const entry = discoveredSpriteMap.get(petId);
      const petsRoot = resolve(getPersistentDataDir(), 'pets');
      if (!entry || !entry.item?.deletable || !within(petsRoot, entry.dir)) {
        sendJson(res, 400, { error: 'This companion cannot be deleted.' });
        return;
      }
      rmSync(entry.dir, { recursive: true, force: true });
      const profile = readProfile();
      if (profile.activePetId === petId) {
        profile.activePetId = '';
        writeProfile(profile);
      }
      discoverAllPets();
      const convId = data.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || resolveActiveConversationId();
      sendJson(res, 200, await buildLiveSnapshot(convId));
      return;
    }

    // Serve discovered Codex / Hatched spritesheet or 1-PNG image securely by ID
    if (req.method === 'GET' && pathname === '/api/pets/sheet') {
      const id = url.searchParams.get('id') || '';
      if (!discoveredSpriteMap.has(id)) discoverAllPets();
      const entry = discoveredSpriteMap.get(id);
      const safePath = entry && within(entry.rootDir, entry.dir) && safeImage(entry.dir, entry.sheetPath);
      const bytes = safePath && readContainedFile(entry.dir, safePath, 16 * 1024 * 1024);
      if (!bytes || !imageSignature(bytes, extname(safePath).slice(1).toLowerCase())) {
        res.writeHead(404);
        res.end('Spritesheet not found');
        return;
      }
      const ext = extname(safePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'image/webp',
        'Cache-Control': 'no-store',
      });
      res.end(bytes);
      return;
    }

    // SSE stream for Sidecar host iframes to receive instant focus/jump commands (<5ms)
    if (req.method === 'GET' && pathname === '/api/ui/events') {
      const visible = url.searchParams.get('visible') === '1';
      const pageVisible = url.searchParams.get('pageVisible') !== '0';
      const bridgeId = String(url.searchParams.get('bridgeId') || '');
      const conversationId = String(url.searchParams.get('conversationId') || '');
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      res.write(': connected\n\n');
      const clientId = bridgeSeq++;
      const now = Date.now();
      uiBridgeClients.set(res, {
        id: clientId,
        bridgeId,
        visible,
        pageVisible,
        conversationId,
        ts: now,
        lastActiveTs: now,
      });
      if (bridgeId) {
        updateBridgeMeta(bridgeId, { visible, pageVisible, conversationId });
      }
      // Prevent Chromium HTTP/1.1 6-connection-per-origin exhaustion across hidden iframes:
      // keep at most 2 newest/visible SSE clients and gracefully supersede older hidden ones.
      const MAX_SSE_CLIENTS = 2;
      if (uiBridgeClients.size > MAX_SSE_CLIENTS) {
        const victims = [...uiBridgeClients.entries()]
          .filter(([r]) => r !== res)
          .sort((a, b) => {
            const va = a[1].visible ? 1 : 0;
            const vb = b[1].visible ? 1 : 0;
            if (va !== vb) return va - vb; // evict hidden first
            return (a[1].lastActiveTs || a[1].ts) - (b[1].lastActiveTs || b[1].ts);
          });
        while (uiBridgeClients.size > MAX_SSE_CLIENTS && victims.length > 0) {
          const [oldRes] = victims.shift();
          uiBridgeClients.delete(oldRes);
          try {
            if (!oldRes.writableEnded && !oldRes.destroyed) {
              oldRes.write(`data: ${JSON.stringify({ type: 'superseded' })}\n\n`);
              oldRes.end();
            }
          } catch {}
        }
      }
      const ka = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(ka);
            uiBridgeClients.delete(res);
          }
        }
      }, 20000);
      const cleanup = () => {
        clearInterval(ka);
        uiBridgeClients.delete(res);
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      return;
    }

    // Live visibility/focus metadata sync from Sidecar iframes (0x0 <-> visible Aux Pane)
    if (req.method === 'POST' && pathname === '/api/ui/bridge-state') {
      const data = await readJsonBody(req);
      updateBridgeMeta(String(data.bridgeId || ''), {
        visible: typeof data.visible === 'boolean' ? data.visible : undefined,
        pageVisible: typeof data.pageVisible === 'boolean' ? data.pageVisible : undefined,
        conversationId: String(data.conversationId || ''),
      });
      sendJson(res, 200, { ok: true });
      return;
    }

    // Delivery ACK from Sidecar iframe so focus-conversation executes at most once
    if (req.method === 'POST' && pathname === '/api/ui/ack') {
      const data = await readJsonBody(req);
      const reqId = Number(data.reqId || 0);
      const bridgeId = String(data.bridgeId || '');
      if (bridgeId) updateBridgeMeta(bridgeId, {});
      if (pendingFocus && reqId && pendingFocus.reqId === reqId) {
        pendingFocus.delivered = true;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    // Trigger Antigravity to focus/jump to a specific session or subagent via Sidecar bridge
    if (req.method === 'POST' && pathname === '/api/ui/focus') {
      const data = await readJsonBody(req);
      const targetId = String(data.conversationId || '');
      const parentId = String(data.parentConversationId || '');
      const result = broadcastFocusConversation(targetId, parentId);
      const totalClients = Math.max(result.clients, result.pollingClients);
      sendJson(res, 200, {
        ok: true,
        bridged: result.sent > 0 || result.pollingClients > 0,
        clients: totalClients,
        reqId: result.reqId,
      });
      return;
    }

    // Quick Reply directly to any Antigravity session (from floating overlay or sidecar!)
    if (req.method === 'POST' && pathname === '/api/sessions/reply') {
      const data = await readJsonBody(req);
      const targetId = String(data.conversationId || '').trim();
      const message = String(data.message || '').trim();
      const projectId = String(data.projectId || '').trim();
      if (!ID_RE.test(targetId) || !validAgentInput(message) || !validProjectId(projectId)) {
        sendJson(res, 400, { error: 'Missing conversationId or message' });
        return;
      }
      execAgentApi(['send-message', targetId, message], { projectId: projectId || undefined });
      // Invalidate LS cache & optimistically mark running so UI updates immediately
      lsNextRequestAt = 0;
      const prev = prevSessionSnapshot.get(targetId);
      prevSessionSnapshot.set(targetId, { running: true, waiting: false, subIds: prev?.subIds || new Set(), repliedAt: Date.now() });
      sendJson(res, 200, { ok: true });
      return;
    }

    // Start a brand-new Antigravity background conversation from floating overlay / sidecar
    if (req.method === 'POST' && pathname === '/api/sessions/new') {
      const data = await readJsonBody(req);
      const message = String(data.message || '').trim();
      const projectId = String(data.projectId || '').trim();
      const title = String(data.title || '').trim();
      const model = String(data.model || '').trim();
      if (!validAgentInput(message) || !validProjectId(projectId) || (title && !validAgentInput(title,80)) || (model && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(model))) {
        sendJson(res, 400, { error: 'Invalid agent input' });
        return;
      }
      const args = ['new-conversation'];
      if (model && /^[a-zA-Z0-9._-]+$/.test(model)) args.push(`--model=${model}`);
      if (title) args.push(`--title=${title.slice(0, 80)}`);
      args.push(message);
      execAgentApi(args, { projectId: projectId || undefined });
      lsNextRequestAt = 0;
      sendJson(res, 200, { ok: true });
      return;
    }

    // Live state snapshot (also updates Sidecar iframe liveness & delivers poll-fallback focus)
    if (req.method === 'GET' && pathname === '/api/state') {
      const rawConv = url.searchParams.get('conversationId') || '';
      const convId = rawConv || process.env.ANTIGRAVITY_CONVERSATION_ID || resolveActiveConversationId();
      const bridgeId = url.searchParams.get('bridgeId') || '';
      const isVisible = url.searchParams.get('visible') === '1';
      const pageVisible = url.searchParams.get('pageVisible') !== '0';
      if (bridgeId) {
        updateBridgeMeta(bridgeId, { visible: isVisible, pageVisible, conversationId: rawConv });
      }
      const snap = await buildLiveSnapshot(convId);

      // Guaranteed poll-fallback delivery if SSE was buffered by a reverse proxy or disconnected
      if (bridgeId && pageVisible && pendingFocus && !pendingFocus.delivered) {
        const age = Date.now() - pendingFocus.ts;
        if (age < 5000 && (uiBridgeClients.size === 0 || age >= 260)) {
          pruneStalePollers();
          const hasOtherVisiblePoller = !isVisible && [...pollingBridges.entries()].some(
            ([bid, info]) => bid !== bridgeId && info.visible && info.pageVisible && (Date.now() - info.lastActiveTs < 3500)
          );
          if (!hasOtherVisiblePoller) {
            pendingFocus.delivered = true;
            snap.pendingFocus = {
              reqId: pendingFocus.reqId,
              conversationId: pendingFocus.conversationId,
              parentConversationId: pendingFocus.parentConversationId,
            };
            console.log('[agy-pet] focus delivered via poll');
          }
        }
      }

      sendJson(res, 200, snap);
      return;
    }

    // Native transparent floating overlay controls
    if (req.method === 'GET' && pathname === '/api/overlay/status') {
      sendJson(res, 200, getOverlayStatus());
      return;
    }
    if (req.method === 'POST' && pathname === '/api/overlay/toggle') {
      const data = await readJsonBody(req);
      sendJson(res, 200, isOverlayRunning() ? stopOverlay(true) : startOverlay(data.lang));
      return;
    }
    if (req.method === 'POST' && pathname === '/api/overlay/start') {
      const data = await readJsonBody(req);
      sendJson(res, 200, startOverlay(data.lang));
      return;
    }
    if (req.method === 'POST' && pathname === '/api/overlay/stop') {
      sendJson(res, 200, stopOverlay(true));
      return;
    }

    // Care interactions & preferences (pet, feed, select pet, change scene, toggle subagents, sound)
    if (req.method === 'POST' && pathname === '/api/interact') {
      const data = await readJsonBody(req);
      const profile = readProfile();
      const action = String(data.action || '');
      if (action === 'pet') {
        profile.petsGiven = (profile.petsGiven || 0) + 1;
        profile.affinity = Math.min(100, (profile.affinity ?? 50) + 2);
        profile.xp = (profile.xp || 0) + 3;
      } else if (action === 'feed') {
        profile.treatsFed = (profile.treatsFed || 0) + 1;
        profile.affinity = Math.min(100, (profile.affinity ?? 50) + 5);
        profile.xp = (profile.xp || 0) + 8;
      } else if (action === 'select-pet' && typeof data.petId === 'string') {
        const chosen = discoverAllPets().find(p => p.id === data.petId);
        if (chosen) profile.activePetId = chosen.id;
      } else if (action === 'set-scene' && ['minimal', 'desk', 'garden', 'night'].includes(data.scene)) {
        profile.scene = ['minimal', 'desk', 'garden', 'night'].find(scene => scene === data.scene);
        if (typeof data.enableOverlayBackdrop === 'boolean') {
          profile.overlayBackdrop = data.enableOverlayBackdrop;
        }
      } else if (action === 'toggle-overlay-backdrop') {
        profile.overlayBackdrop = Boolean(data.enabled);
      } else if (action === 'toggle-subagents') {
        profile.showSubagents = Boolean(data.enabled);
      } else if (action === 'toggle-sound') {
        profile.soundEnabled = Boolean(data.enabled);
      } else if (action === 'set-scale') {
        const raw = Number(data.scale);
        if (Number.isFinite(raw)) {
          profile.petScale = Math.round(Math.min(1.65, Math.max(0.6, raw)) * 100) / 100;
        }
      }
      writeProfile(profile);
      const convId = data.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || resolveActiveConversationId();
      sendJson(res, 200, await buildLiveSnapshot(convId));
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { error: 'Internal server error' });
  }
});

server.listen(PORT, BIND_HOST, () => {
  ACTIVE_PORT = server.address().port;
  console.log(`[agy-pet] listening on http://${BIND_HOST}:${ACTIVE_PORT}`);
  if (
    process.platform === 'darwin' &&
    PORT !== 0 &&
    UI_TOKEN.trim() &&
    process.env.ANTIGRAVITY_PET_NO_AUTO_OVERLAY !== '1' &&
    readProfile().overlayAutoStart === true
  ) {
    startOverlay();
  }
});
