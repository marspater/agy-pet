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
