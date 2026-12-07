<div align="center">

<img src="assets/logo.svg" width="84" height="84" alt="AGY Pet Logo" />

# AGY Pet (`agy-pet`)

**Codex-style frameless floating companion, 1-PNG instant animated pet, multi-session monitor & 32-bit pixel Swarm terrarium for Google Antigravity.**

[![Version](https://img.shields.io/badge/version-0.6.3-3b82f6.svg)](plugin.json)
[![Platform](https://img.shields.io/badge/Antigravity-Community%20Plugin-10b981.svg)](plugin.json)
[![Zero Patch](https://img.shields.io/badge/Host%20Patching-Zero-8b5cf6.svg)](#architecture)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b.svg)](LICENSE)

English | **[简体中文](./README.zh-CN.md)**

</div>

<p align="center">
  <img src="assets/demo.gif" width="100%" alt="AGY Pet Live Demo — Floating Pixel Stage, Context Guard & Screen Edge-Peek" />
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="sidecars/pet/public/scenes/desk-light.jpg" alt="Day Desk — 32-bit Pixel Studio" width="100%" /><br />
      <sub><b>Day Desk</b> · Auto-matched Light Theme</sub>
    </td>
    <td align="center" width="50%">
      <img src="sidecars/pet/public/scenes/desk-dark.jpg" alt="Dark Desk — 32-bit Pixel Studio" width="100%" /><br />
      <sub><b>Dark Desk</b> · Auto-matched Dark Theme</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="sidecars/pet/public/scenes/garden.jpg" alt="Sakura Garden — 32-bit Pixel Stage" width="100%" /><br />
      <sub><b>Sakura Garden</b> · Floating Blossom Stage</sub>
    </td>
    <td align="center" width="50%">
      <img src="sidecars/pet/public/scenes/night.jpg" alt="Starry Night — 32-bit Pixel Stage" width="100%" /><br />
      <sub><b>Starry Night</b> · Late-Night Coding Stage</sub>
    </td>
  </tr>
</table>

---

## ✨ Features

- **🖼️ 1-PNG Instant Animated Companion (with Auto Background Cutout)**
  - Upload **any** single PNG / WebP / JPG straight from the Wardrobe drawer — built-in **1-click solid/white background auto-cutout** (border flood-fill + anti-aliased edge de-spill + bottom-flush crop) strips white/solid backgrounds in `<30ms` with zero external dependencies, then brings your character to life with procedural breathing, parabolic hopping walk, work micro-motion, victory bounce, nap squash, error shake, and gentle cursor tilt. Hover any custom card's top-left `×` button to remove it cleanly.
- **🧹 Per-Session `>150k` Context Badge & Jump-to-Compact Hint**
  - Tracks live conversation context size & prompt-cache hit rate from local `transcript.jsonl` (`input + cache_read + output` tokens). When any session crosses `150k` tokens, its corresponding **session banner row** highlights a **`🧹 172k`** badge and gentle `/compact` reminder — click that session card to jump straight to the conversation and compact at your own pace (never auto-fires `/compact`).
- **🎨 4 Handcrafted 32-Bit Pixel-Art Room Scenes & Multi-Agent Swarm**
  - Ships offline with 4 original pixel companions (**Mochi** Calico Cat, **Bibo** Astro-Bot, **Kuro** Shiba Inu, **Pip** Penguin), **4 atmospheric 32-bit pixel rooms** (`Studio` / `Desk` auto light & dark / `Sakura` / `Night`), a live 2-column `<canvas>` pet gallery, physics treats, XP/affinity progression, and flanking mini-pets for active Subagents & `/swarm` workers.
- **🪟 Codex-Style Frameless Transparent Floating Mode (macOS Native)**
  - Pop out a native borderless, 100% transparent macOS overlay (`NSPanel` + `WKWebView`, ~160 KB zero-dependency Swift binary) that floats cleanly across Spaces or attaches exclusively to the Antigravity window.
  - **Auto-Hide in Fullscreen Apps & Games**: Enabled by default — automatically steps aside whenever another app or game enters true macOS fullscreen and restores cleanly upon exit (toggleable via right-click **`Window & Hotkeys` → `Auto-Hide in Fullscreen Apps`**).
  - **Right-Click Hide + Menu Bar Restore**: Hide the floating pet anytime via right-click **`Hide Pet`** or **`⌃⌥P`** — a subtle pawprint icon appears in your macOS menu bar so you can restore your companion in one click.
  - **Smooth Continuous Zoom (`60%–165%`), Mini Backdrop & Zero-TCC Power Controls**: Optional **Mini Pixel Stage** card right behind the floating pet (synced with Sidecar stages), trackpad pinch-to-zoom, `⌘` + scroll wheel, global Carbon hotkeys (**`⌃⌥P`** show/hide, **`⌃⌥K`** quick compose/reply, **`⌃⌥M`** Mini Capsule Mode), Dynamic-Island **Mini Capsule**, **Side-Tilted Screen Edge-Peek**, transparent click-through, and 16-angle cursor gaze tracking.
- **📊 Codex-Style Stacked & Expandable Banners + 3-Action Pill Dock**
  - Connects to Antigravity's official `ConversationService` + real-time lifecycle hooks to float stacked session banners right above your pet (`Title` + live activity, swipe-to-dismiss, `+N` indicator) and a 3-action dock below (`[ ✎ | ılı | ∧ ]`).
  - **Proactive Alerts, New Task / Inline Quick Reply & `<5ms` Jump**: Promotes completed, waiting-for-input, errored, or subagent events to the top of the stack; fan out cards upward to jump directly to any session/subagent (`toggleConversation` via SSE + poll-fallback bridge), launch a new background task (`agentapi new-conversation`), or reply inline with full CJK IME support.
- **🐾 Full Codex Pets Compatibility (v1 & v2) + `/hatch-pet` AI Hatching**
  - Auto-discovers `~/.codex/pets/*/pet.json` + `spritesheet.webp`/`.png` (`8×9` v1 and `8×11` v2 `192×208` grids with alpha frame counting & 16-angle gaze rows), or describe any character via `/hatch-pet` to generate & pack a custom spritesheet automatically.
- **🛡️ Community Plugin Architecture (Zero Host Patching & Lossless Migration)**
  - Uses only `plugin.json`, read-only `hooks.json` (`PreToolUse` intentionally omitted), `sidecars/pet`, and `skills/hatch-pet`. Upgrading from legacy `antigravity-pet` automatically migrates your XP, affinity, overlay prefs, and custom pets without data loss.

---

## Security-hardened fork (preview)

This community fork is not endorsed by Google. Agent actions, transcript monitoring and session titles are disabled by default; see [SECURITY.md](SECURITY.md) for opt-in settings, limitations, and verification instructions. The hardened branch is a review candidate, not an approved release. Host SDK integration also requires explicit opt-in; see the security documentation for compatibility details. Do not install it for sensitive work until CI and manual host tests pass.

## 🚀 Installation

### Option 1: One-Line Install via Antigravity CLI (`agy`)

```bash
agy plugin install https://github.com/marspater/agy-pet
```

### Option 2: Git Clone & Symlink (Live Hot-Reload)

Clone the repository and symlink it into Antigravity's global plugins directory (hot-loaded live without restarting Antigravity):

```bash
git clone https://github.com/marspater/agy-pet.git
mkdir -p ~/.gemini/config/plugins
ln -sfn "$(pwd)/agy-pet" ~/.gemini/config/plugins/agy-pet
```

### Quick Start
1. Click **`+`** in Antigravity's right-hand auxiliary pane and select **Pet** (**AGY Pet**).
2. Click **Float (`悬浮`)** in the topbar to pop out the transparent floating companion (you can close the auxiliary pane afterward — Antigravity keeps the `<5ms` jump bridge alive automatically).
3. Open the **Wardrobe** drawer to switch between the 4 pixel stages, upload any **1-PNG** character, or run `/hatch-pet`; **right-click** the floating pet for the native macOS SF Symbols menu (`Hide Pet`, fullscreen auto-hide, size zoom, window anchoring, treats).

> **Requirements**: Node.js 20+. On macOS, Xcode Command Line Tools (`swiftc`) compiles the native overlay into a fresh private directory on each start. Optional `/hatch-pet` spritesheet packing uses Python 3 + `Pillow` (`pip install pillow`).

---

## 🏗️ Architecture

```text
agy-pet/
├── plugin.json                     # Antigravity plugin manifest
├── hooks.json                      # Read-only lifecycle hooks (SessionStart, PreInvocation, PostToolUse, Stop)
├── hooks/record-event.mjs          # <15ms zero-dep hook state recorder -> PLUGIN_DATA/hook_state.json
├── sidecars/pet/
│   ├── sidecar.json                # Official Aux Pane Web UI sidecar config
│   ├── main.mjs                    # Loopback server: 1-PNG upload/delete, Codex scan, alerts, SSE bridge, migration
│   └── public/                     # HiDPI Canvas terrarium, 4 pixel scenes, 1-PNG & Codex v1/v2 renderers, banners
├── native/macos/PetOverlay.swift   # Native macOS NSPanel + WKWebView + fullscreen auto-hide + menu bar restore
├── skills/hatch-pet/               # /hatch-pet AI pet generator skill + Pillow spritesheet packer
├── scripts/floating-pet.mjs        # Standalone CLI launcher for floating overlay mode
└── test/smoke.mjs                  # Automated hook + HTTP/Auth + 1-PNG E2E + focus bridge smoke tests
```

---

## 🧪 Development & Testing

```bash
node --test test/security-unit.mjs test/security-http.mjs test/security-hooks.mjs
node test/smoke.mjs
```

Generate a source integrity manifest from a clean checkout with `node scripts/verify-release.mjs`. Review the commit and CI results before any release.

---

## 📄 License

[MIT](./LICENSE) © RZRZ-Q
