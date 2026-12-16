# Changes Compared with Easy MCP `v2.7.1`

Branched from [`doc-shashank/easy-mcp@f95e763`](https://github.com/doc-shashank/easy-mcp) (`v2.7.1`). Every change below maintains 100% backwards compatibility with existing MCP clients, OAuth 2.1 flows, and upstream tests.

QuotaBridge was renamed from that fork: `easy-mcp.js` is now `quotabridge.js serve`, `.easy-mcpignore` is `.quotabridgeignore`, `~/.easy-mcp/` is `~/.quotabridge/`, and `EASY_MCP_*` variables are `QUOTABRIDGE_*`. The old names are **not** read.

## Overview

| Security / Reliability Layer | Easy MCP `v2.7.1` | QuotaBridge |
|---|---|---|
| **Dashboard CSP** | `frame-ancestors 'none'` only | Strict `default-src 'self'; script-src-elem 'self'; script-src-attr 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'` |
| **External Phone-Home** | GitHub update check every launch + Google Fonts on dashboard | **Zero silent network calls**: Google Fonts removed; update check opt-in (`--check-updates`) |
| **URL Query Token (`?token=`)** | Accepted on all routes | **Disabled by default** (`--allow-query-token` opt-in; RAM-only SSE session tokens unaffected) |
| **Scoped Ephemeral Tokens** | Permanent master token or OAuth 2.1 | One-click **TTL-expiring, scoped tokens** (`mcp:read`, `mcp:write`, `mcp`), stored as SHA-256 hashes in RAM only |
| **Prompt-Injection Defense** | OAuth consent + manual toggles | Optional **Interactive Dashboard Approval Gate** (`--confirm-writes`) pausing writes, shell, and `fetch_url` for human confirmation |
| **Custom Secret Guard** | Fixed extension/basename denylist | Built-in Secret Guard **plus per-project `.quotabridgeignore`** enforced across file tools, `search_files`, `git diff`, and `git show` |
| **In-Memory Secret Redaction** | Redacted `fullResult` only | Redacts `fullArgs`, `fullError`, `fullResult`, and `summary` in `recentCalls` + approval previews |
| **Windows File Permissions** | POSIX `chmod 0600` skipped on `win32` | **SID-based NTFS ACL tightening (`icacls`)** on `~/.quotabridge/`, keys, tokens, OAuth state, and audit logs |
| **Rate-Limit & Anti-DoS** | Global cap could lock out valid clients; untrusted proxy headers | Tunnel-mode-aware client IP extraction (rightmost `X-Forwarded-For`); unauthenticated scanner floods cannot DoS authenticated sessions |
| **CLI Sandbox Guard** | 14-shell basename denylist | Symlink-resolved denylist (`28` shells/hosts) **+ bare scripting interpreter guard** (`python`/`node`/`perl`/`ruby`/`php`/`awk`) + Windows `.cmd` delimiter quoting |
| **Tunnel Hygiene** | Unpinned `cloudflared` latest; stays open indefinitely | GitHub redirect host allowlist + `tar`-slip inspection + optional `QUOTABRIDGE_CLOUDFLARED_VERSION`/`SHA256` pinning + **Tunnel Idle Auto-Stop** (`--tunnel-idle-minutes`) |
| **Audit Trail** | RAM-only call history | Optional rotated, redacted **JSONL audit log** (`--audit-log` → `~/.quotabridge/audit.jsonl`) |

---

## Security Fixes

1. **Strict Dashboard Content Security Policy (`server/index.js`, `dashboard/app.js`):**
   - Replaced `Content-Security-Policy: frame-ancestors 'none'` with `default-src 'self'; script-src-elem 'self'; script-src-attr 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`.
   - Replaced dynamic inline `onchange="..."` in revert modal HTML with a delegated event listener.
2. **Eliminated Silent External Network Calls (`dashboard/index.html`, `serve.js`):**
   - Removed Google Fonts `<link>` tags from `dashboard/index.html`.
   - Gated the launch-time GitHub release check behind `--check-updates` / `QUOTABRIDGE_CHECK_UPDATES=1`.
3. **Disabled `?token=` Query Auth by Default (`server/index.js`):**
   - Master, OAuth, and ephemeral tokens are no longer accepted via `?token=` unless `--allow-query-token` / `QUOTABRIDGE_ALLOW_QUERY_TOKEN=1` is explicitly passed.
   - RAM-only SSE session tokens bound to `sessionId` remain functional for `/messages` and `/mcp` SSE streams.
4. **Full In-Memory Secret Redaction (`server/index.js`):**
   - Applied `redactLogSecrets()` to `fullArgs`, `fullError`, `args`, `error`, and `summary` in `recordCall()` (previously only `fullResult` was redacted), plus interactive approval previews.
5. **Windows SID-Based NTFS ACL Hardening (`server/security.js`, `serve.js`, `server/index.js`, `server/oauth.js`):**
   - Added `tightenWin32Acl()` resolving the current user's Windows SID via `whoami /user /fo csv /nh` and applying `icacls /inheritance:r /grant:r *<SID>:F` (or `:(OI)(CI)F` on directories) to `~/.quotabridge/`, `token`, `keys.json`, `config.json`, `oauth-clients.json`, `oauth-tokens.json`, and `audit.jsonl`.
6. **Tunnel-Mode-Aware Rate Limiting & Anti-DoS Isolation (`server/security.js`, `server/index.js`):**
   - `getClientRateKey(req, { tunnelMode })` only trusts `cf-connecting-ip` in `cloudflare` mode, uses the rightmost `x-forwarded-for` hop behind tunnels, and ignores forwarded headers in `--no-tunnel` mode.
   - Added `checkKeyOnly()` so authenticated clients are not DoS'd when an unauthenticated scanner exhausts the global auth-failure bucket (`maxGlobal`).
7. **CLI Sandbox Symlink & Bare-Interpreter Guard (`server/profiles.js`):**
   - Expanded `SHELL_BINARY_BASENAMES` to 28 shell/host executables (including extensionless `cmd`, `powershell`, `wsl`, `dash`, `ash`, `ksh`, `csh`, `tcsh`, `busybox`, `env`, `ssh`, `rundll32.exe`, `regsvr32.exe`) with `fs.realpathSync` symlink resolution.
   - Added `isBareInterpreterPath()` blocking bare `python`/`node`/`perl`/`ruby`/`php`/`awk` profiles (empty `defaultArgs` or dangling `-c`/`-e` eval flags) unless `allowShellBinary: true`.
8. **Windows `.cmd`/`.bat` Delimiter Quoting (`server/tools/shared/runner.js`):**
   - Updated `quoteCmdArg` to quote `cmd.exe` batch delimiters (`,`, `;`, `=`, `(`, `)`) in addition to whitespace.
9. **Hardened `cloudflared` Installer (`server/tunnel.js`):**
   - Restricted download redirects to trusted GitHub HTTPS hosts (`github.com`, `*.githubusercontent.com`).
   - Added `tar -tzf` archive inspection rejecting absolute paths, backslashes, drive letters, and `..` traversal before extracting with `--no-same-owner`.
   - Added optional explicit `QUOTABRIDGE_CLOUDFLARED_VERSION` + `QUOTABRIDGE_CLOUDFLARED_SHA256` pinning.
10. **`.quotabridgeignore` Self-Disable Fix (`server/security.js`, `server/tools/core/file-write.js`, `server/tools/core/file-edit.js`, `server/tools/shared/fs-helpers.js`):**
   - MCP file tools can no longer create, edit, move, or delete `.quotabridgeignore`. Previously a client with write access could empty the rules and then read the files they protected.
11. **Complete Approval Window (`server/hardening.js`, `dashboard/`):**
   - The approval window previously cut arguments at 600 characters without saying so. It now loads everything that will run through `/api/approvals/details`.
12. **Interruptible Regex Search (`server/tools/shared/regex-matcher.js`, `server/tools/core/search.js`, `server/tools/shared/fs-helpers.js`):**
   - Regexes run on a worker thread that is terminated on timeout, so one pattern can no longer freeze the server. Wildcard filters and `.gitignore` patterns no longer use regexes.
13. **Byte-Preserving Edits (`server/tools/shared/fs-helpers.js`, `server/tools/core/file-edit.js`, `server/tools/core/file-write.js`):**
   - ASCII edits to non-UTF-8 files keep every other byte, and undo restores the exact original. Edits or rewrites that would lose characters are refused.
14. **`.quotabridgeignore` Fails Closed (`server/security.js`):**
   - UTF-16 files and `[...]` classes now work. A file that is too large, unreadable, or contains an invalid rule blocks file access with a visible reason instead of protecting nothing.
15. **Background Approval Alerts (`dashboard/app.js`):**
   - A hidden dashboard tab keeps listening for approvals, changes its title, and can show a desktop notification.
16. **Bounded Rule Matching (`server/wildcard.js`, `server/security.js`, `server/hardening.js`):**
   - `.quotabridgeignore` patterns, code outlines, and approval windows can no longer freeze the server or dashboard on hostile input. `a**b` inside one folder name is now reported as an invalid rule; write `a/**/b`.
17. **Misspelled Options Stop the Start (`server/cli-options.js`):**
   - Unknown options were ignored, so `--confirm-write` started a public server without the approval gate. They now stop with an error, and `--help` works.
18. **File Permissions From Git Bash (`server/security.js`):**
   - On Windows, the private-file permissions were skipped when the server was started from Git Bash. `whoami` and `icacls` now run from System32.

---

## High-Value Features Added

1. **Per-Project `.quotabridgeignore` (`server/security.js`, `server/tools/core/search.js`, `server/tools/core/git.js`):**
   - Hot-reloaded `.gitignore`-style secret protection rules enforced across all file tools, `search_files`, `git diff`, and `git show`.
2. **Scoped Ephemeral Tokens (`server/hardening.js`, `server/index.js`, `dashboard/`):**
   - Mint TTL-expiring (`1–1440` min), scoped (`mcp:read`, `mcp:write`, `mcp`) tokens stored solely as SHA-256 hashes in RAM, manageable via dashboard Security drawer and `/api/ephemeral-tokens/*`.
3. **Interactive Per-Call Approval Gate (`server/hardening.js`, `server/index.js`, `dashboard/`):**
   - Optional `--confirm-writes` mode pausing write/delete/move/shell/CLI/`fetch_url` calls until approved or denied in the local dashboard modal.
4. **Tunnel Idle Auto-Shutdown (`server/hardening.js`, `server/index.js`, `dashboard/`):**
   - Optional `--tunnel-idle-minutes <n>` watchdog automatically closing public tunnels after `n` minutes of MCP inactivity.
5. **Redacted Persistent JSONL Audit Log (`server/hardening.js`, `server/index.js`, `dashboard/`):**
   - Optional `--audit-log` appending redacted JSONL call entries to `~/.quotabridge/audit.jsonl` with 5 MB auto-rotation and `0600`/Win32 SID ACLs.
6. **Cross-Platform CI & Hardening Test Suite (`.github/workflows/ci.yml`, `test/hardening.test.js`):**
   - Added GitHub Actions CI matrix (Ubuntu, macOS, Windows × Node 18/20/22) and comprehensive unit + live-server tests covering every security fix and feature above.
7. **Delegation (`quotabridge.js`, `delegate.js`, `skills/delegate/`, `docs/DELEGATION.md`):**
   - Hands a task to another AI plan through its official CLI, or prepares it for a web chat connected through QuotaBridge.
8. **Antigravity Plugin (`antigravity/`):**
   - Shows remaining quota and runs delegated tasks from a panel in the Antigravity desktop app, or with `/delegate` in its chat.
9. **OpenCode Go, Ready-Made Tasks, and Answer Checks (`delegate.js`, `tasks.js`):**
   - OpenCode works as a worker with a locked-down agent. `review` and `log` need no brief. Each answer shows the tokens used and whether its file references exist.
10. **Model Choice by Task and Gemini Web (`routes.js`, `docs/MODELS.md`, `antigravity/`):**
   - `--for` sends searches and logs to a quick model, and reviews, edits, analysis, and design to strong ones. A task can also be copied into Gemini web and its answer pasted back.
11. **Guided Setup and Google AI Studio (`setup.js`, `delegate.js`):**
   - `setup` checks the installed apps, adds the skill, and runs a test. A free Google API key can do searches and logs, after a check that it costs nothing. A plan that keeps refusing requests is left within seconds.
12. **Panel in the Browser and Google AI Ultra (`panel.js`, `delegate.js`, `setup.js`):**
   - `panel` opens the Antigravity panel in a normal browser, on this computer only, with a secret per start and a sandboxed frame. The panel has the colours of the dashboard, and the dashboard shows the local address when there is no tunnel. Ultra members can add their extra allowance in OpenCode.
13. **Shorter Way to Gemini Web, Images, and a Security Review (`webchat.js`, `safe-run.js`):**
   - The panel picks up the answer when you copy it in Gemini. Images, PDFs, and Office files can go along, and `read_file` shows images to a connected web AI.
   - Fixed after a review: Git settings and hooks of a project could run commands during a task, planted links in `.delegate` could lead to other files, another user of the same computer could open the browser panel, and a chat could name a project that was not open.
14. **After Comparing Again with Easy MCP and FxckMcp:**
   - An approval in the dashboard expires after 50 seconds instead of 2 minutes, before a web AI gives up. `read_file` can read the end of a file. `AGENTS.md` lets a local AI do the setup.
15. **After an Independent Review:**
   - `serve` now asks before every change and closes an unused public address after 60 minutes without extra options. `--no-confirm-writes` turns the question off.
   - The check of file references no longer opens credential files.
16. **One Click for Normal Edits:**
   - The approval window can allow all normal edits from one AI in the current project, until QuotaBridge stops. Everything riskier still asks.
17. **First Beta, `1.0.0-beta.1`:**
   - `--version`, update steps, and a table of what is tested and what is not.
18. **`1.0.0-beta.2`, a Download for Windows:**
   - `setup.bat` and `panel.bat` start the setup and the panel with a double-click. They replace `quotabridge.bat`, which opened a public address at once.
   - The macOS workflow was removed. It passed once, on 16 December 2026.
19. **`1.0.0-beta.3`, Fixes from a Second Independent Review:**
   - Switching the project in the dashboard refuses every change that was waiting for approval. Before, an approval could write into the new project.
   - After a failed edit, no second AI continues if any file changed, also without Git and in files Git ignores.
   - A chat can only use open folders or those a person chose in the panel, also when the app does not name the open folders.
   - The panel stays on the project you choose, and a Gemini answer no longer stays on "Loading…".
   - Attachments from different folders no longer replace each other.
   - If the system does not end a task, "Stop" says so after 8 seconds.
20. **`1.0.0-beta.4`, Fixes from a Third Independent Review:**
   - While "Other folder…" was open, "Start" still used the old project. Now it waits until the new folder is confirmed, and the panel names the project next to the button.
   - Looking at a project in the panel no longer gives chats access to it. Only choosing it does, until Antigravity or the panel closes.
   - OpenCode 1 is refused also when a task names a model. It would ignore the read-only rules.
   - The panel shows the task form first, works also when the quota check fails, keeps error messages, fits narrow windows, and can delete finished tasks.
   - "Stop" can no longer hang on Windows, and a crash cannot leave a half-written task status.
21. **`1.0.0-beta.4.1`, Corrections after a Fourth Independent Review:**
   - A question about deleting tasks ends when you change the project. Before, the second click could delete in the new project. It names the project and the number, and deletes exactly those tasks.
   - Deleting finished tasks leaves every record alone that cannot be read for certain, such as a damaged one.
   - A late answer no longer erases the next task you are writing.
   - "Start" is off when no plan can do the task, and stays on when the quota is only unknown.
   - The panel shows when it waits for a copied Gemini answer in another project, and can stop that.
   - "Stop" takes at most 8 seconds in total, and the panel keeps working meanwhile.
   - A worker that writes endlessly is stopped instead of filling the memory.
22. **`1.0.0-beta.5`, Easier to Follow:**
   - A running task shows its step, plan, model, and time, with "Stop task" in the list. Running and waiting tasks come first. When another plan had to take over, the task says which one failed and why.
   - The quota names each limit ("31% left this week"), says in how many hours it resets, and explains why Automatic leaves a plan out.
   - Answers have a copy button, and a failed task can be written into the form again.
   - `install antigravity` starts the copy once and says if it is incomplete. `setup` recognises an OpenCode that is too old and an installed plugin that is out of date.
   - The dashboard says whether only this computer or a public address can reach it, and whether changes are asked for. Its windows and tiles work with the keyboard.
   - Fixed: `server/index.js`, started directly, ignored `--no-tunnel` and opened a public address. `quotabridge.js serve --no-tunnel` was never affected.
23. **`1.0.0-beta.5.1`, Corrections after a Fifth Independent Review:**
   - Running and waiting tasks stay in the list however many newer ones there are. A task started elsewhere says why it has no "Stop task".
   - Waiting for a copied Gemini answer is always visible, with the project and the end time, and can always be stopped. The checkbox is only a preference: it starts nothing by itself. A copy that is blocked no longer ends the waiting for another task, and shows the file to upload.
   - A task whose process number is missing or odd is not taken for finished, so it is not offered for deletion. "Delete finished tasks" never deletes one that waits for an answer.
   - A deletion that gets stuck halfway is reported as such, stays listed, and can be finished with "Try again".
   - The quota shows when it was read. It is read again after a reset, after a task, and when you come back. Old numbers are marked and no longer switch "Start" off.
   - Going to another project and back while a task starts no longer empties the form.
   - The dashboard says "free shell blocked" instead of "shell off", because commands you allowed can still run, and shows what each restart does. It fits a phone, also with a long folder name.
24. **`1.0.0-beta.6`, a Clearer Panel and Dashboard:**
   - The panel starts with the project and a short comparison of what is left. "Nothing left" and "under 1%" are different, and a plan that Automatic skips says so.
   - The Gemini steps are numbered, with the notices about your data and your clipboard before the first one.
   - The task list has filters with counts, a search, and "Show older tasks". Work under way is never hidden without a hint.
   - "Reuse task" fills in the form again for every kind of task, with the plan you chose. It starts nothing and says what is missing.
   - "View task" goes to the task you just started, also from another project. Text you select or type stays when the list changes.
   - "Delete finished tasks" no longer blocks the panel in projects with thousands of tasks. Such a project needs some seconds in the background until all older tasks are counted.
   - The dashboard shows the address and the workspace first. The address service, a new token, and restarting are behind one line. Escape closes only the window on top, and never a question from an AI.
   - The light theme of the dashboard is readable: its text has a contrast of at least 4.5 : 1, as in the dark one.
