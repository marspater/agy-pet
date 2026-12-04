# Security and privacy (hardening branch)

This fork defaults to passive monitoring. The original host's security and tool approval policies still apply.

Environment variables for the **sidecar process** (restart after changing):

| Setting | Default | Effect when set to `1` |
| --- | --- | --- |
| `AGY_PET_ENABLE_TRANSCRIPTS` | Off | Reads local transcripts and swarm metadata for context tokens, detailed activity, XP and subagent display. Response text, command summaries, filenames and role text are not returned by the UI API. |
| `AGY_PET_ENABLE_AGENT_ACTIONS` | Off | Allows quick replies, background tasks and hatch requests through the authenticated backend. May initiate tools subject to Antigravity's approval settings. |
| `AGY_PET_SHOW_SESSION_TITLES` | Off | Displays conversation titles rather than generic session labels. |

Basic lifecycle animation and session status work without transcript monitoring. Some context statistics, XP and subagent features need transcript opt-in. Hatch copies a prompt instead of submitting it when agent actions are off. The local language service still provides session IDs and status; the sidecar does not retain its entire response. Existing hook logs and profile files are not retroactively erased.

The frontend uses the same server-side messaging policy for hatch, reply and new task. This is not a sandbox for the host SDK. Do not expose the sidecar to other machines or enable permissive agent tool approvals.

Run `node --test test/security-unit.mjs test/security-http.mjs` and `node test/smoke.mjs` with Node.js 20+. Full Antigravity and native macOS integration testing remain required. This is a hardening branch, not a certified secure release.

## Native overlay hardening

The macOS overlay is compiled from source into a fresh private temporary directory on each start using the system compiler; cached checkout executables are ignored. The build directory is removed on exit/stop. The native process receives a fresh 256-bit per-launch token over stdin, not via argv, and does not inherit the host credential environment. Its token is revoked when the overlay exits. Native overlay navigation and bridge messages are restricted to its own loopback origin and main frame. Its web document uses a separate local preload, a nonpersistent WebView store, and a restrictive Content Security Policy. The host sidecar keeps its original SDK and a less restrictive policy for compatibility.

Image requests still use read-only query tokens, and the host's SDK may supply a URL token for its own UI. This does not isolate a malicious process already running as the same OS user. Native compilation and actual host WebView compatibility require macOS testing. A fresh compile may add startup latency.
