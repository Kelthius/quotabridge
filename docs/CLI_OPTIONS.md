# CLI Options & Environment Variables

## Auto delegation

- `node quotabridge.js auto [mode] [--dir <project>]` shows or saves the project selection. Choose `manual` (default), `cli-gemini`, `cli-codex`, `cli-claude`, or Gemini web (`balanced` or `maximum`). Only web modes permit scheduled pickup.
- `node quotabridge.js queue [--dir <project>] "brief"` queues one read-only brief in an enabled project. Use `collect <id>` in the same folder to read its result.

Neither command starts a server, opens a public address or schedules a remote run. See [Auto delegation](DELEGATION.md#auto-delegation).

## Serving a project

```bash
node quotabridge.js serve [project-folder] [options]
```

If `[project-folder]` is omitted, QuotaBridge serves the current working directory. `--help` lists the main options. An unknown or misspelled option stops the start.

---

## Core & Tunnel Flags

| Flag | Environment Variable | Default | Description |
|---|---|---|---|
| `--port <n>` | `QUOTABRIDGE_PORT` | `9494` | Local loopback HTTP port (`127.0.0.1:<port>`). Automatically finds the next free port if busy. |
| `--cloudflare` | `QUOTABRIDGE_TUNNEL=cloudflare` | *(default)* | Expose MCP via Cloudflare Quick Tunnel (ephemeral `*.trycloudflare.com` HTTPS URL). |
| `--funnel` | `QUOTABRIDGE_TUNNEL=funnel` | Off | Expose MCP via Tailscale Funnel (persistent `*.ts.net` HTTPS URL). |
| `--tasks-only` | Off | Only `claim_task` and `submit_result` through project-specific OAuth. |
| `--no-tunnel` | `QUOTABRIDGE_TUNNEL=none` | Off | Local-only mode (`127.0.0.1` only, zero outbound tunnel traffic). |
| `--tunnel-idle-minutes <n>` | `QUOTABRIDGE_TUNNEL_IDLE_MINUTES` | `60` | Auto-stop Cloudflare/Tailscale tunnel after `n` minutes (`1–1440`, `0` = never) of MCP inactivity while keeping the local dashboard alive. |
| `--no-open` | — | Off | Do not auto-open the dashboard in your default browser on launch. |

---

## Security & Hardening Flags

| Flag | Environment Variable | Default | Description |
|---|---|---|---|
| `--read-only` | `QUOTABRIDGE_READ_ONLY=1` | Off | Disable all file mutations and command execution tools. |
| `--enable-shell` | `QUOTABRIDGE_ENABLE_SHELL=1` | Off | Enable arbitrary `execute_command` shell execution (OFF by default). |
| `--allow-secrets` | `QUOTABRIDGE_PROTECT_SECRETS=0` | Off (Secret Guard ON) | Disable Secret Guard and `.quotabridgeignore` blocking. |
| `--dangerously-skip-jail` | `QUOTABRIDGE_SKIP_JAIL=1` | Off (Jail ON) | Disable Folder Jail (dashboard: "Allow Access Outside the Project") so tools can access outside the project root. |
| `--confirm-writes` | `QUOTABRIDGE_CONFIRM_WRITES=1` | **On** (turn off with `--no-confirm-writes`, `QUOTABRIDGE_CONFIRM_WRITES=0`, or in the dashboard) | Pause general writes, edits, deletes, moves, shell commands, CLI executions, and `fetch_url` calls for local approval. [Connector answers](SECURITY.md#connector-answers) have a narrow exception. |
| `--audit-log` | `QUOTABRIDGE_AUDIT_LOG=1` | Off | Write redacted JSONL tool-call audit records to `~/.quotabridge/audit.jsonl` (rotated at 5 MB, `0600` / Windows SID ACL). |
| `--allow-query-token` | `QUOTABRIDGE_ALLOW_QUERY_TOKEN=1` | Off | Opt-in legacy `?token=<token>` query string authentication (disabled by default to prevent URL log leakage). |
| `--token <token>` | `QUOTABRIDGE_TOKEN` | Saved key | Override the runtime master token (12–256 URL-safe chars) without modifying `~/.quotabridge/keys.json`. |
| `--rotate-token` | — | Off | Immediately generate a new master token and revoke saved OAuth clients/tokens before startup. |
| `--check-updates` | `QUOTABRIDGE_CHECK_UPDATES=1` | Off | Opt-in check against GitHub releases on launch (zero update pings by default). |

---

## Advanced Environment Variables

| Variable | Description |
|---|---|
| `QUOTABRIDGE_HOME` | Override state directory (default: `~/.quotabridge`). |
| `QUOTABRIDGE_CLOUDFLARED_VERSION` | Pin an exact `cloudflared` release tag (e.g. `2025.4.0`). Must be paired with `QUOTABRIDGE_CLOUDFLARED_SHA256`. |
| `QUOTABRIDGE_CLOUDFLARED_SHA256` | Expected 64-char hex SHA-256 checksum for the pinned `cloudflared` platform asset. |
| `QUOTABRIDGE_PROJECT` | Override initial project root path. |

---

## Examples

```bash
# Maximum local-only safety (zero external network, read-only)
node quotabridge.js serve ./my-repo --no-tunnel --read-only

# Hardened remote session with 60-minute tunnel auto-stop, interactive write approval, and audit logging
node quotabridge.js serve ./my-repo --audit-log

# Pin cloudflared download to a specific verified release
QUOTABRIDGE_CLOUDFLARED_VERSION=2025.4.0 \
QUOTABRIDGE_CLOUDFLARED_SHA256=<64-hex-sha256> \
node quotabridge.js serve ./my-repo --cloudflare
```
