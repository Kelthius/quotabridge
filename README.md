<p align="center">
  <img src="docs/images/banner.svg" alt="QuotaBridge: use all the AI plans you already pay for. Antigravity, Google AI Studio, Gemini web, Codex, Claude Code, and OpenCode Go lead to one answer." width="100%">
</p>

<p align="center">
  <a href="https://github.com/Kelthius/quotabridge/actions/workflows/ci.yml"><img src="https://github.com/Kelthius/quotabridge/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white" alt="Node.js 18 or newer"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/npm%20packages-0-2ea44f" alt="No npm packages"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue" alt="MIT License"></a>
</p>

<p align="center">
  <a href="#set-it-up-in-3-steps"><b>Set up</b></a> &bull;
  <a href="#get-the-most-from-google-ai-pro-or-ultra"><b>Google AI Pro and Ultra</b></a> &bull;
  <a href="docs/START.md"><b>Tutorial</b></a> &bull;
  <a href="#use-it">Use it</a> &bull;
  <a href="#how-it-works">How it works</a> &bull;
  <a href="#connect-a-web-ai">Connect a web AI</a> &bull;
  <a href="#safety">Safety</a> &bull;
  <a href="#documentation">Docs</a>
</p>

# QuotaBridge

**You pay for several AI plans, but one runs out while the others sit unused.** QuotaBridge hands a task from the app you work in to another plan and brings back a short answer.

**This is a beta.** [What is tested and what is not](#beta-what-is-tested)

It starts each provider's official app with your own login. It does not raise any limit, share accounts, or copy browser cookies.

<p align="center">
  <img src="docs/images/demo.gif" alt="Five steps: see what is left, write the task, read the answer, use Gemini web by copying the task, and copy the answer back." width="620">
</p>

<p align="center"><sub>Real screens with a sample project and sample numbers. Gemini's page is a drawing. <a href="docs/START.md">The same steps in words</a></sub></p>

---

## Set It Up in 3 Steps

**1. Install what you need.** [Node.js](https://nodejs.org) 18 or newer, [Git](https://git-scm.com), and at least one AI app.

For a Google plan that is Antigravity, plus its `agy` command, which is a [separate install](https://antigravity.google/docs/cli):

```powershell
# Windows, in PowerShell
irm https://antigravity.google/cli/install.ps1 | iex
```

```bash
# macOS and Linux
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

Then run `agy` once and sign in. [OpenCode](https://opencode.ai/download) is optional and free: it adds the last two rows of [the picture below](#get-the-most-from-google-ai-pro-or-ultra).

**2. Download QuotaBridge and start the guided setup.**

On Windows: [download QuotaBridge.zip](https://github.com/Kelthius/quotabridge/releases/latest/download/QuotaBridge.zip), right-click it and choose **Extract All**, put the folder where it can stay, and double-click `setup.bat`.

On macOS and Linux, or if you prefer Git:

```bash
git clone https://github.com/Kelthius/quotabridge.git
cd quotabridge
node quotabridge.js setup
```

It checks your apps, offers the optional Google extras, adds `/delegate` to the app you work in, and runs one small test. It asks before every change and never asks for a key or password.

<details>
<summary><strong>Or let Antigravity do steps 1 and 2 for you</strong></summary>

Paste this into an Antigravity chat and approve what it wants to run. You still sign in yourself.

```text
Download https://github.com/Kelthius/quotabridge to my home folder and set it up for Antigravity on this computer. Follow its AGENTS.md exactly.
```

</details>

**3. Restart that app and hand over a task.**

```text
/delegate find every place that reads the config file and list which ones ignore errors
```

**Prefer buttons?** Open the panel in your browser. It shows what is left, runs tasks, and prepares tasks for Gemini web. On Windows, double-click `panel.bat`. Or:

```bash
node quotabridge.js panel /path/to/your/project
```

<details>
<summary><strong>See the whole panel</strong></summary>

<p align="center">
  <img src="docs/images/panel.png" alt="The QuotaBridge panel: the project with the quota that is left, a form for a new task, and the list of tasks with a Gemini web task waiting for copy and paste." width="480">
</p>

Sample project and sample numbers. The panel has its own secret address, so only you can open it.

</details>

Something not working? `node quotabridge.js setup --check` shows what is ready and what is missing, and changes nothing.

---

## Get the Most from Google AI Pro or Ultra

<p align="center">
  <img src="docs/images/google-plans.svg" alt="One Google plan, several separate limits. On Pro and Ultra: Antigravity's Gemini models, Antigravity's Claude and GPT models, Gemini web by copy and paste, and Google AI Studio with a free key. Only on Ultra: an extra allowance through OpenCode, a trial until 9 January 2027." width="100%">
</p>

- **Antigravity** has two groups of models with their own weekly and 5-hour limits. Tasks from your chat go to the other group first.
- **Gemini web** has [its own limits](https://support.google.com/gemini/answer/16275805): 4 times the normal ones on Pro, and 5 or 20 times those of Pro on Ultra. You paste the task there and copy the answer; the panel does the rest. You can drag in images, PDFs, and Office files too. [Why it is not fully automatic](docs/START.md#can-gemini-web-be-fully-automatic)
- **Google AI Studio** is free with your own key, up to a daily limit. Google offers it [to adults for professional use](https://aistudio.google.com/docs/terms), not as a consumer service. It is sometimes overloaded and not for confidential code.
- **AI Ultra members** get an [extra monthly allowance](https://aistudio.google.com/docs/google-ai-plan-in-other-apps) for Gemini 4 in OpenCode, a trial until 9 January 2027. [What to know before turning it on](docs/DELEGATION.md#google-ai-ultra-extra)
- **Family members** [share one Antigravity limit](https://support.google.com/googleone/answer/9004015). The Claude models need a paid plan, not a free trial.

**A good routine:**

1. Work in Antigravity as usual.
2. Say `/delegate` for searching, summarizing, and logs. These go to a quick or free model.
3. For one big question about many files, choose **Gemini web** as the plan in the QuotaBridge panel. It copies the task and the files for you, and picks up the answer.
4. Keep Antigravity's strong models for writing code and for checking.

### What does it really save?

We gave the same three tasks to one AI, done by itself and handed over with a chat command. Both ways gave correct answers.

| Task | Use of the main plan when handed over | Time |
|---|---|---|
| Find one setting | 14% **more** | 18 s instead of 5 s |
| Explain an error in a long log | 11% less | 40 s instead of 8 s |
| List all 36 settings in the code | 25% less | 105 s instead of 19 s |

- **From a chat, only big reading tasks pay off.** The chat itself costs quota too.
- **From the panel, your main plan spends nothing,** unless the task goes to that same plan. Choose another plan or Gemini web there for the largest saving.
- **If you have only Antigravity and no other plan,** what you gain is its second group of models, Gemini web, and the overview.

*One small test on 16 December 2026 with Claude Sonnet 5.5 as the main AI and OpenCode Go as the helper, compared by API price. These are the numbers of the second round; the first looked better for QuotaBridge, but included one-time start-up costs. Yours will differ.*

<details>
<summary><strong>Included in your Google plan but not connected here</strong></summary>

- **[Jules](https://jules.google/docs/usage-limits/)** works on GitHub repositories on its own, with 100 tasks a day on Pro and 300 on Ultra. Use it directly for fixes and tests that can wait.
- **[$10 of Google Cloud credit a month](https://support.google.com/googleone/answer/14534406)**. Google does not clearly say whether it pays for AI Studio, and using it needs a project with billing. QuotaBridge does not need it.

Checked on 16 December 2026. Google changes this often.

</details>

---

## Use It

### Auto delegation by project

Open **Plugins → QuotaBridge → Auto delegation** in Antigravity. Manual is the default. For the EEA or if Gemini schedules are unavailable, select an installed CLI such as Antigravity Gemini, Codex or Claude Code. The worker uses its own provider and quota. No tunnel is needed.

Eligible Gemini web users can select Balanced and copy the schedule prompt. For self-contained briefs, `serve <project> --tasks-only --cloudflare` opens a temporary public address protected by OAuth. The connector can only claim a queued task and return its answer.

[Setup prompt and walkthrough](docs/DELEGATION.md#auto-delegation) · [Provider requirements](docs/CONNECTOR_REVIEW.md#provider-rules)

### Commands

| You want to | In the app | In a terminal |
|---|---|---|
| Hand over any task | `/delegate …` | `node quotabridge.js run "…"` |
| Find or summarize something | `/delegate …` | `node quotabridge.js run --for search "…"` |
| Review your uncommitted changes | `/delegate review my changes` | `node quotabridge.js review` |
| Explain a long log | `/delegate explain build.log` | `node quotabridge.js log build.log` |
| Let another plan change files | Ask for the change | `node quotabridge.js run --write "…"` |
| See what is left | Open the panel in Antigravity | `node quotabridge.js quota` |
| Open the panel in a browser | | `node quotabridge.js panel` |

In a terminal, start it from your project folder and use the full path to `quotabridge.js`. In Codex and OpenCode, write "Delegate this:" instead of `/delegate`.

**In the Antigravity desktop app**, open **Plugins → QuotaBridge** for a panel with your quota, tasks, and answers. [What works in which Antigravity app](docs/DELEGATION.md#antigravity-panel)

Each answer ends with the tokens the other plan used, and whether the files and lines it names exist. Tasks are read-only unless you allow edits.

---

## How It Works

<p align="center">
  <img src="docs/images/how-it-works.svg" alt="You work in Antigravity. QuotaBridge looks at the kind of task and the quota that is left. A search goes to quick models, a review to strong models, and long reading to Gemini web by copy and paste. Only a short answer comes back." width="100%">
</p>

**The layers, one by one:**

<p align="center">
  <img src="docs/images/layers.svg" alt="The layers. You work in Antigravity, another AI app, the browser, or a terminal. QuotaBridge chooses a plan, protects your files, and checks the answer. The official apps do the work with your own login. A short answer comes back. Separately, a web AI can work in one project folder through a secure address." width="100%">
</p>

- **Easy work goes to quick models, demanding work to strong ones.** The choice rests on public benchmarks and our own tests: [which model does what, and why](docs/MODELS.md).
- **Quota that would expire goes first,** where an app reports what is left (Antigravity, and OpenCode Go with your key).
- **If a plan is empty or overloaded, the next one takes over,** unless files were already changed.

The [Delegation Guide](docs/DELEGATION.md) explains which plans really add quota and what protects you.

<details>
<summary><strong>Why is there no Rust core?</strong></summary>

Almost all the waiting is for the AI model, usually 10 to 60 seconds. A faster program on your computer would not shorten that. File search for a connected web AI uses [ripgrep](https://github.com/BurntSushi/ripgrep), which is written in Rust, when it is installed.

</details>

---

## Connect a Web AI

This is a separate, optional part: it lets Gemini, Claude, or ChatGPT in the browser work in one project folder. You chat there and approve access. Unlike delegating, it opens a public address unless you add `--no-tunnel`.

```bash
# Look around first, on this computer only
node quotabridge.js serve /path/to/your/project --no-tunnel

# For a web AI: opens a public address, asks you before every change, closes after 60 idle minutes
node quotabridge.js serve /path/to/your/project
```

**Check first:** web apps limit custom MCP servers by plan, country, or account type: see [which plans allow it](docs/DELEGATION.md#1-check-that-the-plan-allows-it).

Your browser opens the dashboard at `http://127.0.0.1:9494/`. Only this computer can reach it.

<p align="center">
  <img src="docs/images/connect.gif" alt="Five steps: start QuotaBridge for one project, copy the address, open Customize, Connectors, + Custom in Gemini, paste the address, then compare the code and approve." width="620">
</p>

**Gemini** offers this [in the US only](https://support.google.com/gemini/answer/17209137). **Claude** offers it on [all plans](https://support.claude.com/en/articles/11175166): the steps are the same, under "Add custom connector".

<details>
<summary><strong>See the dashboard</strong></summary>

<p align="center">
  <img src="docs/images/dashboard.png" alt="The web dashboard: the address to copy, links to add it to Claude, ChatGPT, or Gemini, the project folder, and the security switches." width="640">
</p>

</details>

New here? Follow the [step-by-step tutorial](docs/TUTORIAL.md).

For a connected web chat, run `node quotabridge.js web "Review src/login.js"` from your project. The printed prompt uses [`submit_result`](docs/DELEGATION.md#3-hand-over-a-task) to return one answer without a dashboard prompt. If the app asks for permission, grant it only for **Submit Task Result**. Keep confirmation enabled for general writes.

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

**A connected web AI** can only reach one project folder. By default it cannot open `.env` files or private keys, and it cannot run shell commands. It asks you in the dashboard before each change. To save time, you can allow all normal edits from one AI with a single click. `--read-only` turns changes off.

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

**Delegating:** The app it starts (`agy`, `codex`, `opencode`, or `claude`) connects to its own provider. QuotaBridge itself sends nothing, with two exceptions: if you set `OPENCODE_API_KEY`, it asks `opencode.ai` what is left of your Go plan, and `setup` sends one tiny request to Google to find out whether your `GEMINI_API_KEY` is free.

**Connecting a web AI:** `quotabridge.js serve` only makes these connections. Programs you let the AI run can make their own.

1. **Tunnel transport (only when tunnel is enabled):** `cloudflared` (Cloudflare Quick Tunnel) or `tailscale funnel` forwards public HTTPS requests to `127.0.0.1:<port>`. With `--no-tunnel` there is no public address, but the AI can still open web pages with `fetch_url`, after your approval.
2. **One-time `cloudflared` download (only if Cloudflare mode is selected and `cloudflared` is not installed):** Downloads from `github.com` / `*.githubusercontent.com` with mandatory SHA-256 verification and tar-slip checks. Supports explicit version/hash pinning via `QUOTABRIDGE_CLOUDFLARED_VERSION` + `QUOTABRIDGE_CLOUDFLARED_SHA256`.
3. **AI-directed `fetch_url` tool (only when invoked by a connected AI):** Strictly `https://` only, embedded credentials rejected, DNS-pinned against private/loopback/link-local/CGNAT IPv4 & IPv6 ranges. Can be disabled in the dashboard or gated behind `--confirm-writes`.
4. **Opt-in update check (OFF by default):** Only hits `api.github.com` if you pass `--check-updates` or set `QUOTABRIDGE_CHECK_UPDATES=1`.

</details>

---

## Beta: What Is Tested

| Part | State |
|---|---|
| Handing tasks to Codex and OpenCode | Used many times with real accounts on Windows |
| Handing tasks to Antigravity's models and Google AI Studio | Worked in a few real runs on Windows. AI Studio was often overloaded |
| Handing tasks to Claude Code | Automatic tests only |
| Panel in the browser, copy and paste | Tested on Windows with a sample project |
| macOS and Linux | Automatic tests only |
| Connecting Claude, ChatGPT, or Gemini to your files | Tested with a simulated client and with Gemini scheduled tasks using `read_file` and `write_file`. The new `submit_result` path has local MCP coverage only |
| Google AI Ultra extra allowance | Not tested with a real Ultra plan |

Did something not work, or did it work on an untested part? Please [open an issue](https://github.com/Kelthius/quotabridge/issues).

### Update

With the ZIP, download the new one, replace the folder, and run `setup.bat` again. With Git, run `git pull` in the `quotabridge` folder, then `node quotabridge.js install antigravity` (or your app), and restart that app. `node quotabridge.js --version` shows your version.

---

## Documentation

| Document | Contents |
|---|---|
| [docs/START.md](docs/START.md) | Start here: the first tasks step by step, and questions about Gemini web |
| [docs/DELEGATION.md](docs/DELEGATION.md) | Hand tasks to your other AI plans (Gemini, Codex, Claude) with one command, a ready-made skill, or a web chat |
| [docs/CONNECTOR_REVIEW.md](docs/CONNECTOR_REVIEW.md) | Provider rules, results from scheduled tasks and a comparison with fxckmcp |
| [docs/MODELS.md](docs/MODELS.md) | Which model does which kind of task, with benchmarks, our own tests, and their limits |
| [docs/TUTORIAL.md](docs/TUTORIAL.md) | Complete hands-on tutorial: install, local-only run, `.quotabridgeignore`, all client setups, approval gate, safe testing, production hygiene, troubleshooting |
| [docs/SECURITY.md](docs/SECURITY.md) | Complete threat model, auth flows, defense-in-depth architecture, and egress audit |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System diagram, request lifecycle, module map, and `~/.quotabridge/` storage model |
| [docs/CLI_OPTIONS.md](docs/CLI_OPTIONS.md) | Complete CLI flags and environment variables reference |
| [docs/TOOLS.md](docs/TOOLS.md) | All 41 MCP tools, scopes, output budgets, and safety boundaries |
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

QuotaBridge is a modified version of [`doc-shashank/easy-mcp`](https://github.com/doc-shashank/easy-mcp) `v2.7.1` by Anh Phong. Both are under the [MIT License](LICENSE). Some ideas, such as the picture of the layers and the step cards, were inspired by [FxckMcp](https://github.com/zackruce/fxckmcp). QuotaBridge is independent and is not affiliated with Easy MCP, Google, OpenAI, or Anthropic.
