# AGY Pet — Developer & Agent Architecture Guide

## Overview
`agy-pet` (AGY Pet, part of the AGY plugin series alongside `agy-superagent`) is a community, zero-host-patch Google Antigravity plugin providing both an **Aux Pane Sidecar Terrarium** and a **macOS Frameless Transparent Floating Overlay (`?overlay=1`)** with 1-PNG instant animated companions, Codex Pets (v1 & v2) compatibility, 4 pixel-art stages, fullscreen app auto-hide, multi-session monitoring, proactive alerts, quick reply, and subagent/swarm companions.

## Key Modules
- `plugin.json`: Official plugin manifest (`name: "agy-pet"`). **Hot-reload tip**: When symlinked into `~/.gemini/config/plugins/agy-pet`, bumping `"version"` in `plugin.json` triggers Antigravity's Language Server to hot-restart `sidecars/pet/main.mjs` (and auto-restart the macOS floating overlay if `overlayAutoStart` is enabled).
- `hooks.json` & `hooks/record-event.mjs`: Read-only lifecycle hooks (`SessionStart`, `PreInvocation`, `PostToolUse`, `Stop`; never hook `PreToolUse`). Uses cross-cwd `PLUGIN_ROOT` lookup (with fallback only for the current `agy-pet` plugin dir) and writes atomically to `PLUGIN_DATA/hook_events/` in `<15ms`.
- `sidecars/pet/main.mjs`: Zero-dependency Node ESM HTTP server (`127.0.0.1`).
  - Automatically migrates legacy `~/.gemini/antigravity/sidecar_data/antigravity-pet/pet/data` into `agy-pet/pet/data` losslessly on startup (`migrateLegacyDataIfNeeded`).
  - Discovers spritesheet & `single_image` pets from `~/.codex/pets/*`, `<DATA_DIR>/pets/*`, `~/.gemini/config/pets/*`, plus 4 procedural pixel pets; serves `POST /api/pets/upload` (1-PNG ≤4 MB) and `POST /api/pets/delete`.
  - Queries official `ConversationService/ListConversations` (`ANTIGRAVITY_LS_ADDRESS` + `ANTIGRAVITY_CSRF_TOKEN`) merged with `hook_events/` and `transcript.jsonl` to track all sessions, subagents, and state transitions (`alerts`).
  - Exposes `/api/ui/events` (SSE) + `/api/ui/focus` so the standalone floating overlay triggers `window.sidecar.ui.toggleConversation(id)` in `<5ms` via mounted Sidecar iframes (note: Antigravity keeps closed Sidecar iframes mounted at `0x0` with `document.hidden === false`).
  - Exposes `/api/sessions/reply` and `/api/sessions/new` wrapping `ANTIGRAVITY_AGENTAPI_EXE` (`agentapi`).
- `sidecars/pet/public/`:
  - `sprites.js`: `CodexSpriteSheet` (v1 `8×9` & v2 `8×11` of `192×208` cells, alpha-scan frame counting, v2 16-angle gaze rows 9–10) + 4 procedural pixel pets.
  - `engine.js`: `PetTerrarium` HiDPI Canvas engine (4 handcrafted 32-bit pixel-art backdrop scenes in `public/scenes/*.jpg`, procedural 1-PNG animation renderer, transparent `overlayMode`, depth-layered wing slots for subagent companions, physics treats).
  - `app.js` / `index.html` / `styles.css` / `i18n.js`: Sidecar UI + Overlay session banners, 3-action dock, proactive alert banner, 1-PNG upload/delete wardrobe controls, expandable multi-session/subagent tree & inline quick-reply popover.
- `native/macos/PetOverlay.swift`: Native macOS borderless transparent `NSPanel` + `WKWebView` (`agy-pet-overlay`, gitignored and auto-compiled via `swiftc -O`). Implements multi-monitor CoreGraphics-to-AppKit window anchoring, occlusion & fullscreen app/game auto-hide (`hideInFullscreen`), menu bar status item restore on Hide Pet, multi-rect `ignoresMouseEvents` click-through, 25Hz global cursor gaze push, placement by the visible pet (`home`) rather than its transparent panel, with banners above or (near the top of the screen) below it, and macOS 14+ `yieldActivation` / Chinese IME focus handoff.
- `skills/hatch-pet/`: `/hatch-pet` skill (`SKILL.md` + `scripts/build_sheet.py`).

## Verification & Publishing Rules
- Always run `node test/smoke.mjs` after backend/hook/UI changes.
- Recompile Swift overlay on macOS edits:
  `swiftc -O native/macos/PetOverlay.swift -o native/macos/agy-pet-overlay -framework AppKit -framework WebKit -framework CoreGraphics -framework Carbon`
- Keep `native/macos/agy-pet-overlay` binary gitignored; never commit personal local paths, private tokens, or third-party copyrighted spritesheets.
- This security-hardened fork belongs to `marspater/agy-pet`; original project attribution remains RZRZ-Q.
