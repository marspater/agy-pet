# Security and privacy (hardening branch)

This fork defaults to passive monitoring. The original host's security and tool approval policies still apply.

Environment variables for the **sidecar process** (restart after changing):

| Setting | Default | Effect when set to `1` |
| --- | --- | --- |
| `AGY_PET_ENABLE_TRANSCRIPTS` | Off | Reads local transcripts and swarm metadata for context tokens, detailed activity, XP and subagent display. Response text, command summaries, filenames and role text are not returned by the UI API. |
| `AGY_PET_ENABLE_AGENT_ACTIONS` | Off | Allows quick replies, background tasks and hatch requests through the authenticated backend. May initiate tools subject to Antigravity's approval settings. |
| `AGY_PET_SHOW_SESSION_TITLES` | Off | Displays conversation titles rather than generic session labels. Untitled conversations show Antigravity's own short summary, which it generates from the conversation contents, so it can reveal what a session is about. Works without transcript monitoring; response text is not read. |

Apps opened from the Dock do not see shell variables, so the same settings can be put in `opt-ins.json` in the sidecar's data directory (`~/.gemini/antigravity/sidecar_data/agy-pet/pet/data`), for example `{"AGY_PET_ENABLE_AGENT_ACTIONS": "1"}`. An environment variable wins over the file. The file is read once at startup and no HTTP route writes it.

Basic lifecycle animation and session status work without transcript monitoring. Some context statistics, XP and subagent features need transcript opt-in. Hatch copies a prompt instead of submitting it when agent actions are off. The local language service still provides session IDs and status; the sidecar does not retain its entire response. Existing hook logs and profile files are not retroactively erased.

The frontend uses the same server-side messaging policy for hatch, reply and new task. This is not a sandbox for the host SDK. Do not expose the sidecar to other machines or enable permissive agent tool approvals.

Run `node --test test/security-unit.mjs test/security-http.mjs` and `node test/smoke.mjs` with Node.js 20+. Full Antigravity and native macOS integration testing remain required. This is a hardening branch, not a certified secure release.

## Native overlay hardening

The macOS overlay is compiled from source into a fresh private temporary directory on each start using the system compiler; cached checkout executables are ignored. The build directory is removed on exit/stop. The native process receives a fresh 256-bit per-launch token over stdin, not via argv, and does not inherit the host credential environment. Its token is revoked when the overlay exits. Native overlay navigation and bridge messages are restricted to its own loopback origin and main frame. Its web document uses a separate local preload, a nonpersistent WebView store, and a restrictive Content Security Policy. The host sidecar keeps its original SDK and a less restrictive policy for compatibility.

Image requests still use read-only query tokens, and the host's SDK may supply a URL token for its own UI. This does not isolate a malicious process already running as the same OS user. Native compilation and actual host WebView compatibility require macOS testing. A fresh compile may add startup latency.

## Verification and release policy

GitHub Actions runs security regression and functional tests across Linux, macOS and Windows with Node 22/24, compiles the Swift overlay on macOS, and runs CodeQL for JavaScript and Python. Actions are pinned to immutable commit hashes; repository checkout credentials are not persisted. CodeQL upload may require code scanning to be enabled on this fork. Automated tests are necessary but do not validate real Antigravity SDK integration or the interactive WebView. Before merging or releasing, require successful CI, inspect CodeQL findings, test manually in a disposable host profile (including authentication and optional agent actions), review changes and generate a SHA-256 source manifest with `node scripts/verify-release.mjs` from a clean checkout. The manifest identifies source bytes; it is not a signature or proof of provenance. No release is authorized by this document.

Opt-in transcript parsing skips files larger than 16 MiB, and custom pet manifests larger than 64 KiB are rejected. This bounds ordinary oversized inputs but is not a hard memory or CPU sandbox. Report security issues privately through GitHub's private vulnerability reporting if enabled; avoid including real conversation contents or credentials in reports.

## CodeQL remediation

Manifest, static-asset and sprite reads now use a bounded open-file descriptor rather than checking a file and reopening it for reading. Canonical path checks and no-follow flags reduce symlink risk, but portable Node APIs do not guarantee isolation against concurrent replacement of ancestor directories by a malicious local process. Session counters are held in a Map and persisted as a bounded array of key/value pairs; legacy counter objects are migrated. Profile writes use an explicit schema and exclusive private temporary files followed by atomic rename. Validated UI preferences intentionally remain persistable, so a generic network-data-to-file finding may still require manual review. Focus logs omit all client-provided identifiers. No CodeQL rules are suppressed.

## Final hardening

The passive default no longer loads external SDK code from disk; the same-origin bundled preload is used. Set `AGY_PET_ENABLE_HOST_SDK=1` only if you trust the installed host SDK and need host-specific authentication or click-to-jump. This is a compatibility opt-in, not an independent SDK audit. Host installations that do not expose a UI header/token compatible with the bundled preload may need this setting. Both native and passive web documents restrict connections to the sidecar origin. Theme updates use polling and media-query changes rather than untrusted postMessage events.

Full API credentials are header-only. Separate randomly generated read credentials authorize only image/SSE resources, and the overlay's image credential is revoked at overlay exit. URL credentials can no longer authorize mutations or mint full credentials. Language-service communication uses direct Node HTTP to a validated numerical loopback address, (a literal `localhost:port` from the host is pinned to `127.0.0.1` without a name lookup), with no redirects or environment proxy routing, a 20 second deadline and a 1 MiB response cap.

Transcript and swarm data are bounded descriptor reads; cached metadata comes from the same descriptor as file contents. Agent actions still require explicit opt-in, an absolute host-provided executable path, and validated arguments; the PATH fallback is removed. Legacy executable hook fallback is removed. Host-provided plugin roots and the current installed plugin remain trusted code locations. Each hook event is a small private file, written exclusively and renamed into place; only the newest per conversation is kept, for at most 30 conversations. No third-party SDK, OS user or host process is sandboxed by this plugin. Existing installed data and local executable paths remain trust boundaries.

The CodeQL workflow now fails if its complete SARIF scan contains any finding, even one in unchanged upstream code, or if reports are missing. No rules are disabled. The bundled SDK fallback is exercised with a harmless fixture, and local credential transport is tested against a redirect. Resource read tokens are refreshed after reconnect; an image's content must match its declared file extension. Host-issued initial UI URL credentials, if any, are still outside this plugin's control. The SSE token can register a local event stream but cannot invoke API mutations. Host tool approvals and explicit host permission settings remain important.
