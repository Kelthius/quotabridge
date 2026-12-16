# QuotaBridge

[![CI](https://github.com/Kelthius/quotabridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Kelthius/quotabridge/actions/workflows/ci.yml)
[![Node >= 18](https://img.shields.io/badge/Node-%3E%3D%2018-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-brightgreen)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Use all the AI plans you already pay for.** When one plan runs low, QuotaBridge hands the task to another and brings back a short answer.

[Quick Start](#quick-start) · [How it works](#how-it-works) · [Connect a web AI](#connect-a-web-ai) · [Safety](#safety) · [Documentation](#documentation)

It works with **Antigravity (Gemini and Claude models), Codex, OpenCode Go, and Claude Code**, using each provider's official app and your own login. It does not raise any limit, share accounts, or copy browser cookies.

![Terminal recording: QuotaBridge sends a review of src/cart.js to Codex, which finds two bugs. A second task with --write fixes both, and git diff shows the changes.](docs/images/demo.gif)

*A sample project with two planted bugs, handed to Codex. The output is real; only the waiting (22 and 45 seconds) is shortened.*

> Based on [Easy MCP](https://github.com/doc-shashank/easy-mcp) by Anh Phong. The server, dashboard, and file tools come from that project; delegation and [many security changes](docs/HARDENING_CHANGELOG.md) were added here.

---

## Quick Start

You need [Node.js](https://nodejs.org) 18 or newer, Git, and at least one of `agy`, `codex`, `opencode`, or `claude` installed and signed in. Nothing else to install.

```bash
git clone https://github.com/Kelthius/quotabridge.git
cd quotabridge

node quotabridge.js quota            # what is ready, and what is left
node quotabridge.js install claude   # add the skill (or: antigravity, codex, opencode)
```

Start a new session in that app and hand over a task. In Claude Code, type `/delegate`; in the other apps, start with "Delegate this:".

```text
/delegate find every place that reads the config file and list which ones ignore errors
```

**In Antigravity**, `install antigravity` adds a plugin. Restart the desktop app and open **Plugins → QuotaBridge** to see what quota is left, start tasks, and read the answers. [What works in which Antigravity app](docs/DELEGATION.md#antigravity-panel)

Or run a task yourself from any project folder:

```bash
node /path/to/quotabridge/quotabridge.js run "Review src/login.js for bugs. List path:line and the problem."
```

Two common tasks are ready-made:

```bash
node /path/to/quotabridge/quotabridge.js review             # review my uncommitted changes
node /path/to/quotabridge/quotabridge.js log build.log      # explain this log
```

Each answer ends with what the other plan used and whether the files and lines it names exist. Tasks are read-only unless you add `--write`. The **[Delegation Guide](docs/DELEGATION.md)** explains which plans really add quota, how a plan is chosen, and what protects you.

---

## How It Works

```mermaid
flowchart LR
    you["You, or the AI app<br/>you work in"] -->|"task"| qb["QuotaBridge<br/>picks a plan with quota left"]
    qb --> agy["Antigravity<br/>Gemini or Claude models"]
    qb --> codex["Codex<br/>ChatGPT plan"]
    qb --> opencode["OpenCode<br/>Go plan"]
    qb --> claude["Claude Code<br/>Claude plan"]
    agy --> answer["Short answer<br/>+ list of changed files"]
    codex --> answer
    opencode --> answer
    claude --> answer
    answer -->|"you check it"| you
```

One plan does each task. The other app reads your files and spends its own quota; only the answer comes back. Remaining quota can be read for Antigravity and, with your key, for OpenCode Go. Simple searches go to a quick model and demanding work to a strong one: see [which model does what, and why](docs/MODELS.md).

QuotaBridge has a second part, for people who work with an AI in the browser:

| | **Delegate** | **Connect a web AI** |
|---|---|---|
| Command | `quotabridge.js run` | `quotabridge.js serve` |
| What it does | Sends a task to another AI app on this computer | Lets Gemini, Claude, or ChatGPT on the web work in one project folder |
| Automatic? | Yes | No, you chat in the browser and approve access |
| Opens a public address? | No | Yes, unless you add `--no-tunnel` |

---

## Connect a Web AI

```bash
# Look around first, on this computer only
node quotabridge.js serve /path/to/your/project --no-tunnel

# For a web AI: public HTTPS address, approval before every change, closes after 60 idle minutes
node quotabridge.js serve /path/to/your/project --tunnel-idle-minutes 60 --confirm-writes --audit-log
```

**Check first:** web apps limit custom MCP servers by plan, country, or account type: see [which plans allow it](docs/DELEGATION.md#1-check-that-the-plan-allows-it).

Your browser opens the dashboard at `http://127.0.0.1:9494/`. Only this computer can reach it. New here? Follow the [step-by-step tutorial](docs/TUTORIAL.md).

<details>
<summary><strong>Three ways to sign in a client</strong></summary>

1. **OAuth 2.1 (Recommended — no token in URL):**
   - Copy the bare `/mcp` URL (`URL Only · OAuth 2.1`) and paste it into your AI client's Custom MCP Connector settings.
   - Verify the 6-character confirmation code in the local dashboard modal and click **Yes — Approve Access**.
2. **Scoped Ephemeral Token (Recommended for quick read-only reviews):**
   - Open **Security → Scoped Ephemeral Tokens**, choose `Read Only (mcp:read)` and a TTL (e.g. `1 hour`), click **Mint Token**, and pass it as `Authorization: Bearer <token>`.
3. **Direct Master Token (Fallback for clients without OAuth/headers):**
   - Use `/mcp/<token>` only when a client cannot send `Authorization: Bearer` headers. Keep the link strictly private — anyone holding it has the same access as the AI.

</details>

<details>
<summary><strong>Supported clients</strong></summary>

| Client | Auth method | Recommended link mode |
|---|---|---|
| **Claude Web** | OAuth 2.1 (6-char code match) | Cloudflare Quick Tunnel — bare `/mcp` URL, no token in URL |
| **ChatGPT** | OAuth 2.1 (6-char code match) | Cloudflare Quick Tunnel — bare `/mcp` URL, no token in URL |
| **Gemini Web** | OAuth 2.1 (6-char code match) | Cloudflare Quick Tunnel — bare `/mcp` URL, no token in URL |
| **Antigravity** | Scoped ephemeral token (`Authorization: Bearer`) | Local loopback (`--no-tunnel`) or tunnel when remote |
| **Gemini CLI** | Scoped ephemeral token (`Authorization: Bearer`) | Local loopback (`http://127.0.0.1:9494/mcp`) |
| **Cursor** | Scoped ephemeral token (`Authorization: Bearer`) | Local loopback or tunnel (`mcpServers` JSON in Tutorial Step 3) |

See [docs/TUTORIAL.md](docs/TUTORIAL.md) Step 3 for concrete per-client setup, including the OAuth verification-code flow and ready-to-paste JSON snippets.

</details>

---

## Safety

**Delegated tasks** are read-only unless you add `--write`, and never skip permission checks. They run inside the other app, under that app's rules: the protections below do not apply to them, and the files they read go to that app's provider. See [what protects you](docs/DELEGATION.md#what-protects-you).

**A connected web AI** can only reach one project folder. By default it cannot open `.env` files or private keys, and it cannot run shell commands. It **can** change files unless you start with `--read-only`; add `--confirm-writes` to approve each change first.

<details>
<summary><strong>All default protections for a connected web AI</strong></summary>

- **Loopback-only HTTP bind:** Listens strictly on `127.0.0.1` (`server/index.js`). Admin routes (`/`, `/dashboard`, `/api/*`) reject any request containing tunnel/proxy headers or a non-loopback `Host`, and all `/api/*` endpoints require the per-process `X-Quotabridge-Admin` secret.
- **Folder Jail: ON** — Resolves symlinks and dangling symlinks along every path component; blocks path traversal and Windows NTFS Alternate Data Streams (`:stream`).
- **Secret Guard: ON** — Blocks reading, writing, searching, and git-diffing `.env*`, private keys (`.pem`, `.key`, `id_rsa`, `id_ed25519`), `.ssh/`, `.aws/credentials`, `.npmrc`, `.netrc`, and any custom patterns in `.quotabridgeignore`.
- **Arbitrary Shell: OFF** — `execute_command` is disabled unless you pass `--enable-shell` or toggle it in the dashboard. Use **Profiles** (`C#`, `Rust`, `Node.js`, `Python`, `CLI Sandbox`) or **Allowlisted Presets** (`run_preset`, `shell: false`) instead.
- **No silent outbound calls** — No telemetry, no Google Fonts, no launch-time GitHub checks unless `--check-updates` is explicitly enabled.

</details>

<details>
<summary><strong>Block more files with <code>.quotabridgeignore</code></strong></summary>

Drop a `.quotabridgeignore` file in your project root to extend Secret Guard with project-specific patterns (`.gitignore`-style syntax, up to 1,000 rules, hot-reloaded automatically):

```gitignore
# Protect cloud credentials, Terraform state, and local DBs
service-account*.json
*.tfstate
*.sqlite
private_vault/
/internal-keys.yaml
```

Matched files are blocked across `read_file`, `write_file`, `edit_file`, `move_file`, `delete_file`, `search_files` (ripgrep, git-grep, and JS fallback), `git diff`, and `git show`.

</details>

<details>
<summary><strong>Every network connection it makes</strong></summary>

**Delegating:** The app it starts (`agy`, `codex`, `opencode`, or `claude`) connects to its own provider. QuotaBridge itself sends nothing, with one exception: if you set `OPENCODE_API_KEY`, it asks `opencode.ai` what is left of your Go plan.

**Connecting a web AI:** `quotabridge.js serve` only makes these connections. Programs you let the AI run can make their own.

1. **Tunnel transport (only when tunnel is enabled):** `cloudflared` (Cloudflare Quick Tunnel) or `tailscale funnel` forwards public HTTPS requests to `127.0.0.1:<port>`. Use `--no-tunnel` for 100% offline local operation.
2. **One-time `cloudflared` download (only if Cloudflare mode is selected and `cloudflared` is not installed):** Downloads from `github.com` / `*.githubusercontent.com` with mandatory SHA-256 verification and tar-slip checks. Supports explicit version/hash pinning via `QUOTABRIDGE_CLOUDFLARED_VERSION` + `QUOTABRIDGE_CLOUDFLARED_SHA256`.
3. **AI-directed `fetch_url` tool (only when invoked by a connected AI):** Strictly `https://` only, embedded credentials rejected, DNS-pinned against private/loopback/link-local/CGNAT IPv4 & IPv6 ranges. Can be disabled in the dashboard or gated behind `--confirm-writes`.
4. **Opt-in update check (OFF by default):** Only hits `api.github.com` if you pass `--check-updates` or set `QUOTABRIDGE_CHECK_UPDATES=1`.

</details>

---

## Documentation

| Document | Contents |
|---|---|
| [docs/DELEGATION.md](docs/DELEGATION.md) | Hand tasks to your other AI plans (Gemini, Codex, Claude) with one command, a ready-made skill, or a web chat |
| [docs/MODELS.md](docs/MODELS.md) | Which model does which kind of task, with benchmarks, our own tests, and their limits |
| [docs/TUTORIAL.md](docs/TUTORIAL.md) | Complete hands-on tutorial: install, local-only run, `.quotabridgeignore`, all client setups, approval gate, safe testing, production hygiene, troubleshooting |
| [docs/SECURITY.md](docs/SECURITY.md) | Complete threat model, auth flows, defense-in-depth architecture, and egress audit |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System diagram, request lifecycle, module map, and `~/.quotabridge/` storage model |
| [docs/CLI_OPTIONS.md](docs/CLI_OPTIONS.md) | Complete CLI flags and environment variables reference |
| [docs/TOOLS.md](docs/TOOLS.md) | All 39 MCP tools, scopes, output budgets, and safety boundaries |
| [docs/PROFILES.md](docs/PROFILES.md) | Ecosystem profiles (`C#`, `Rust`, `Node.js`, `Python`), CLI Sandbox, and REPL engine |
| [docs/HARDENING_CHANGELOG.md](docs/HARDENING_CHANGELOG.md) | Detailed breakdown of every change compared with Easy MCP |
| [SECURITY.md](SECURITY.md) | Vulnerability reporting policy |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development workflow, zero-dependency rules, and PR security checklist |

---

## Testing

```bash
node --test --test-concurrency=2 test/*.test.js
```

---

## Credits and License

QuotaBridge is a modified version of [`doc-shashank/easy-mcp`](https://github.com/doc-shashank/easy-mcp) `v2.7.1` by Anh Phong. Both are under the [MIT License](LICENSE). QuotaBridge is independent and is not affiliated with Easy MCP, Google, OpenAI, or Anthropic.
