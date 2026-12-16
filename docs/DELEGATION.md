# Delegation Guide: Use the Quota You Already Pay For

If you have more than one AI plan, one often runs out while another sits unused. This guide shows how to hand tasks from one to another and get a short answer back.

It does not raise any limit. It spreads work over **your own** plans, through each provider's official app.

## Three ways to delegate

| | **A. Command line** (recommended) | **B. Web chat through QuotaBridge** | **C. Copy and paste** |
|---|---|---|---|
| How | `quotabridge.js run` starts the official app, waits, and returns the answer | You paste a prompt into the web chat, which reads your files through QuotaBridge | One text holds the task and its files. You paste it into the web chat and bring the answer back |
| Automatic? | Yes. Your AI assistant can do it for you | No. Someone must paste the prompt and approve changes | No. Two copies by hand |
| Works with | Antigravity (`agy`), Codex (`codex`), OpenCode (`opencode`), Claude Code (`claude`) | Gemini web, Claude web, ChatGPT, if your plan and country allow it | Any web chat, in any country it serves |
| Can change files? | Yes, with `--write` | Yes, after your approval | No |
| Needs QuotaBridge running? | No | Yes, with a tunnel | No |

QuotaBridge cannot open a web chat or send a message there, so B and C always need a person.

## Which plans give you extra quota?

Two apps from the same provider can draw on the same limit. Moving work between those saves nothing. Checked on 16 December 2026; providers change this often.

| Move work between | Extra quota? |
|---|---|
| Claude Code and claude.ai | **No.** [They share one limit](https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan) |
| Codex and ChatGPT (Plus, Pro, Business) | **Mostly no.** [They share one allowance](https://learn.chatgpt.com/docs/pricing); instant text replies do not count |
| Antigravity's Gemini models and its Claude/GPT models | **Yes.** `agy usage` shows a separate weekly and 5-hour limit for each group |
| Antigravity and the Gemini app | **Very likely yes.** Google says [each product has its own AI usage limits](https://support.google.com/googleone/answer/16286513). Antigravity's plan page also mentions a "shared Gemini quota" without explaining it, so compare both before and after a task |
| Antigravity and Google AI Studio | **Yes.** AI Studio counts [per API project](https://aistudio.google.com/docs/rate-limits) and has a free tier |
| OpenCode Go and any other plan | **Yes.** [Go](https://opencode.ai/docs/go/) has its own 5-hour, weekly, and monthly limits |
| OpenCode signed in with ChatGPT or Claude | **No.** [It uses that plan](https://opencode.ai/docs/providers/), so QuotaBridge does not use it |
| Claude, OpenAI, and Google plans | **Yes.** They are separate companies |

## A. Command line

### 1. Set up (once)

The quickest way is `node quotabridge.js setup`. It does the steps below with you.

You need [Node.js](https://nodejs.org) 18 or newer, Git, and at least one of these apps. Install it from its provider, run it once, and sign in with your own account:

| Worker name | App | Command | Quota it uses |
|---|---|---|---|
| `gemini` | Antigravity CLI | `agy` | Gemini group of your Google AI plan |
| `agy-claude` | Antigravity CLI | `agy` | Claude/GPT group of your Google AI plan |
| `codex` | Codex CLI | `codex` | ChatGPT plan |
| `opencode` | OpenCode 2 or newer | `opencode` | OpenCode Go plan |
| `aistudio` | OpenCode 2 or newer | `opencode` | Google AI Studio, with your API key |
| `ultra` | OpenCode 2 or newer | `opencode` | Extra allowance of Google AI Ultra |
| `claude` | Claude Code | `claude` | Claude plan |

Then check what is ready. Use the full path to your copy of this repository:

```bash
node /path/to/quotabridge/quotabridge.js quota
```

```text
gemini      Antigravity: Gemini models
            62% of the weekly limit left, resets …
            100% of the 5h limit left
codex       Codex: ChatGPT plan
            Installed. Its quota is only shown in the app itself

auto would try: codex, then gemini
```

#### OpenCode Go

- QuotaBridge [picks a Go model by the kind of task](MODELS.md), and never one that may use your requests for training: "free" and "contributor" models are left out. `--to opencode --model glm-5.4` chooses another; `opencode models` lists them.
- To see what is left, set the environment variable `OPENCODE_API_KEY` to your Go key yourself. QuotaBridge sends it only to `opencode.ai`. Without it everything else still works.
- Keep **Use balance** off in the OpenCode console if you do not want to pay more. When it is on, Go continues on paid credit after the limit.

#### Google AI Studio

Google offers some Gemini models for free through an API key. QuotaBridge uses them for searches and logs only.

- Create a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) in a project **without billing**, save it as the environment variable `GEMINI_API_KEY`, and run `setup`.
- `setup` asks Google whether the key is free, tells you if it would cost money, and turns it on only after your yes. A different key has to be checked again. If you add billing to that project later, the same key starts to cost money.
- To turn AI Studio off, delete `~/.quotabridge/settings.json`.
- On the free tier, Google [may use what you send to improve its products, and people may read it](https://aistudio.google.com/docs/terms). In the EEA, Switzerland, and the UK, the stricter rules for paid use apply. Do not use it for confidential projects.
- Google's terms ask for users of 18 or older and ["professional or business purposes, not for consumer use"](https://aistudio.google.com/docs/terms). In the EEA, Switzerland, and the UK, apps made available to others may only use the paid service. Google does not say whether a private free key in OpenCode counts as that, so decide for yourself.
- The free models are sometimes overloaded. QuotaBridge then moves on to the next plan.

#### Google AI Ultra extra

Until 9 January 2027, Google gives AI Ultra members an [extra monthly allowance](https://aistudio.google.com/docs/google-ai-plan-in-other-apps) for Gemini 4 in a few apps, including OpenCode. It does not touch the limits of the Gemini app or Antigravity.

- Only for the person who pays for Ultra. AI Pro and family members cannot use it.
- Run `opencode auth login google-ai-plan`, sign in, then run `setup` and agree. Google asks you to sign in again every 7 days.
- Google may use what you send to improve its products, and people may read it. Do not use it for confidential projects.
- Google allows it only inside the listed apps and warns that other apps, unofficial plugins, or proxies may cost you this extra for good. QuotaBridge starts the real OpenCode and never touches the login, but Google does not say whether another program may start it. That is why it stays off until you agree.
- We could not test this with a real Ultra plan yet. Tell us if it fails.

### 2. Let your AI assistant do it

Install the skill into the app you work in most:

```bash
node /path/to/quotabridge/quotabridge.js install claude        # or: antigravity, codex, opencode
```

Start a new session in that app and ask in plain words:

> Delegate this: find every place that reads the config file and list which ones ignore errors.

In Claude Code, `/delegate` followed by the task is the surest way, because "delegate" can also mean its own subagents, which use the same quota. The assistant writes the brief, runs it on another plan, and checks the answer. It may ask you to allow the command. To remove the skill, delete the folder shown by `install`. If you move this repository, run `install` again.

### Panel in the browser

```bash
node /path/to/quotabridge/quotabridge.js panel /path/to/your/project
```

It is the same panel as in Antigravity, for everyone else. Its address holds a secret, so other people on your computer and other websites cannot use it. Press Ctrl+C in the terminal to close it; add `--no-open` to open the address yourself.

### Antigravity panel

`install antigravity` adds a plugin with the same skill and a panel. Restart Antigravity afterwards.

| Where | What you get |
|---|---|
| Desktop app 2.34 or newer | The panel under **Plugins → QuotaBridge**, or beside the chat when you say "open the QuotaBridge panel". `/delegate` in any chat |
| Antigravity IDE and `agy` in a terminal | `/delegate` and text answers, no panel |
| Antigravity on the web, cloud agents | Nothing: they run on Google's computers, where your other apps are not installed |

In the panel, choose the project folder and what to do, then start the task. Only **Change code** and **Design a page or interface** may edit files. **Gemini web** as the plan is [method C](#c-copy-and-paste). Answers, changed files, and a **Stop task** button are in the list below. While a task runs, the list shows the plan, the model, and the time. The list also shows tasks started from a chat or a terminal.

In a chat, Antigravity asks before it uses a tool. You can always allow `delegate_task`, `delegate_review`, `delegate_log`, and `delegate_web`, which are read-only. Keep the question for `delegate_edit`, which may change files.

The task list has filters and a search through all tasks of the project, by title, plan, state, or number, but not in the answers. Running and waiting tasks that a filter hides are counted, with a button that shows them. **Delete finished tasks** always means the whole project, also while you filter.

**Reuse task** fills in the form as it was when you started the task. It starts nothing, and it never replaces something you are writing. A review looks at the changes as they are then. Tasks from before 1.0.0-beta.6 did not record everything, so the panel says what to check.

Tasks from a chat skip the Gemini group, because your chat most likely uses it already. Tasks from the panel may use every plan.

To update, pull the repository and run `install antigravity` again. It starts the copy once to make sure it is complete. `setup --check` shows whether the installed version is up to date. To remove it, run `agy plugin uninstall quotabridge`.

### 3. Or run it yourself

Run these inside your project folder:

```bash
# Read-only question; the tool picks the plan
node /path/to/quotabridge/quotabridge.js run "Review src/login.js for bugs. List path:line and the problem."

# Say what kind of task it is, so a fitting model does it
node /path/to/quotabridge/quotabridge.js run --for search "List every place that reads the config file."

# Choose who does it
node /path/to/quotabridge/quotabridge.js run --to gemini "Summarize docs/ in 10 bullet points."

# Allow edits, then check them
node /path/to/quotabridge/quotabridge.js run --write "Add tests for src/date.js. Change only the test/ folder."
git diff
```

Two tasks are ready-made and only read:

```bash
# Review everything changed since the last commit, with an optional focus
node /path/to/quotabridge/quotabridge.js review "error handling"

# Explain a long log, with an optional question
node /path/to/quotabridge/quotabridge.js log build.log "Why does it only fail on Windows?"
```

Files such as `.env` are left out of a review, and well-known key formats are removed from the diff and the log. Other secrets in them are not recognised.

Use `--file task.md` for long tasks and `--dir` for another folder. Run `quotabridge.js help` for every option.

### What the last lines of an answer mean

```text
The worker used 16,108 tokens (plus 2,048 from its cache). The answer is about 532.
All 7 file references exist. Whether the statements are right is for you to check.
```

- **Tokens:** the first number was spent on the other plan. Your assistant reads only the answer. This is not the exact saving, because your assistant might have read less, and writing the task and checking the answer cost something too. For a small task, delegating can cost more than it saves.
- **File references:** each `path:line` was looked up. A missing one means that part was invented.

### How `auto` chooses

1. It skips apps that are not installed, and Antigravity groups or an OpenCode Go plan with less than 5% left.
2. For `search` and `log` it starts with OpenCode Go, then the AI Ultra extra, then Google AI Studio, which have quick and cheap models. For everything else it starts with the strong plans: Codex, the AI Ultra extra, and the two Antigravity groups. [The models and the reasons](MODELS.md)
3. Among those strong plans, an Antigravity group with **more quota left than time left** until its weekly reset goes first, because that quota would expire unused. Then Codex, then groups that are being used up too fast.
4. Claude Code goes last, and is skipped when the request comes from Claude Code.
5. If a worker fails without changing files, the next one is tried. If it changed any file first, also one that Git ignores, the tool stops so you can look. It also stops when it cannot check this, in a project with more than 50,000 files.

Only Antigravity and OpenCode Go report their remaining quota to scripts. For Codex and Claude, look at the usage page in the app.

### What protects you

- Tasks are **read-only** unless you pass `--write`, using each app's own read-only or plan mode. In a Git project, the tool compares files before and after and warns about any change Git can see.
- OpenCode gets a locked-down agent, because it allows everything by default: it can read and list files, edit them only with `--write`, and never run commands. The project's own `opencode.json` is ignored. It cannot open `.env` files or keys, and in a project that has some, it also gets no text search, which would show their content.
- Git settings and hooks inside a project are switched off while QuotaBridge reads it. The AI apps have their own rules for this, so do not hand over tasks in a project you do not trust.
- A chat in Antigravity can only use folders that are open there or that you chose in the panel. If Antigravity does not say which folders are open, it can use none until you choose one.
- It never uses the "skip all permissions" options, and only one `--write` task runs per project.
- It never reads login files. It uses `OPENCODE_API_KEY` only if you set it, and `GEMINI_API_KEY` only after you agreed in `setup`. It hides API-key variables such as `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` from the workers, so a task cannot use a pay-per-use key from your environment by mistake.
- Tasks and answers stay in `.delegate/` inside the project, which Git ignores. In the panel, you can delete one task or all finished ones. If a program still has one of the files open, the panel says which part is left and offers to try again. You can also delete the whole folder when no task is running.

`.quotabridgeignore` and the approval window protect the QuotaBridge server only. **They do not apply to method A.** The worker is told not to open credentials, but nothing forces it, and what it reads goes to its provider. Do not run it in a folder with secrets you cannot share.

## B. Web chat through QuotaBridge

Use this when a person has a web plan but none of the command-line apps.

### 1. Check that the plan allows it

| Web app | Custom MCP server |
|---|---|
| Gemini web | [Personal account, 18 or over, in the US, English, History on](https://support.google.com/gemini/answer/17209137?hl=en). Not for work or school accounts. Asks before every write |
| Claude web | [All plans](https://support.claude.com/en/articles/11175166); Free allows one custom connector |
| ChatGPT web | [Business, Enterprise, and Edu](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt). The page does not list Free, Go, Plus, or Pro |

### 2. Connect (once per address)

1. Start the server for one project:
   ```bash
   node quotabridge.js serve /path/to/your/project
   ```
2. In the dashboard, copy the **URL Only · OAuth 2.1** address.
3. Add it in the web app:
   - **Gemini:** Customize → [Connectors](https://gemini.google.com/customize/connectors) → + Custom.
   - **Claude:** Connectors → Add → Add custom connector.
   - **ChatGPT:** Plugins → plus button → Add custom MCP server.
4. Compare the 6-character code with the one in the dashboard, then approve.

A free Cloudflare address changes when the tunnel restarts, and then you must connect again.

### 3. Hand over a task

1. In your project folder, prepare it:
   ```bash
   node /path/to/quotabridge/quotabridge.js web "Review src/login.js for bugs. List path:line and the problem."
   ```
2. Paste the printed text into the web chat. In Gemini, type `@` first and pick the app.
3. Keep the dashboard open and approve the write of `result.md`. Each request expires after 50 seconds, because web AIs do not wait much longer. Tell the AI to try again if you missed it.
4. When the chat says "done", print the answer with the command shown in step 1:
   ```bash
   node /path/to/quotabridge/quotabridge.js collect <id>
   ```

Your other assistant can read that short answer instead of all the files. If the chat changed code, check `git diff`, or use **Undo** in the dashboard.

## C. Copy and paste

Use this to spend the limits of the Gemini app instead of those of Antigravity. It suits questions, reviews, and plans about files you can name.

**In the panel,** in Antigravity or the browser: choose **Gemini web** as the plan and prepare the task. Press **Copy and open Gemini**, paste, and send. When you press the copy button under Gemini's answer, the panel picks it up. [All steps](START.md#4-use-your-gemini-web-quota) In a chat, the assistant may offer this itself for long reading tasks. Tell it when you have saved the answer.

**In a terminal:**

```bash
node /path/to/quotabridge/quotabridge.js web --with src --with README.md "Where could an order be lost? Cite path:line."
node /path/to/quotabridge/quotabridge.js collect <id> --file answer.txt
```

- The text holds up to 1 MB. If it is too long to paste, upload the file that is shown.
- Images, PDFs, and Office files that you name are copied into one folder, so you can drag them into Gemini. Files inside a folder you name are not attached.
- Files such as `.env` are left out, and well-known key formats are removed. Other secrets are not recognised.
- Google [may use Gemini chats for training, and people may read some](https://support.google.com/gemini/answer/13594961). Temporary chats are not used for training.

Nothing opens or fills in the website for you, on purpose: see [Stay within the rules](#stay-within-the-rules).

## Get the most out of your plans

- **Delegate work that reads a lot and answers briefly.** Searching, summarizing, and first reviews save the most. A two-line fix costs more to explain than to do.
- **Write the task for someone who knows nothing about your chat.** Name the files, the limits, and the answer format. "Table only" or "max. 10 bullets" keeps your main plan's cost low.
- **Keep your strongest model for decisions and checking.**
- **Use expiring quota first.** Run `quota` at the start of the day.
- **Say what kind of task it is** with `--for`, so simple work does not use a strong model.
- **Always check the result.** A wrong answer you have to redo costs twice.

## Stay within the rules

- Each person uses their own account. Google's [Antigravity terms](https://antigravity.google/terms) allow calling its CLI from another tool and running it without a window. They forbid sharing or pooling accounts, and using its login in other software.
- Do not rotate several accounts to get around a limit.
- Avoid tools that copy browser cookies or call a web app's private interface. They can get an account suspended, and anyone who obtains the cookies can use the account.

## Problems

| Message | What to do |
|---|---|
| The panel is missing in Antigravity | Update the desktop app to 2.34 or newer, restart it, and check that the plugin is enabled |
| `Interrupted` in the panel | Antigravity or the computer was closed while the task ran. Start it again |
| `not installed` | Open a new terminal. If `agy`, `codex`, `opencode`, or `claude` does not start there, install it. The Antigravity desktop app does not replace [`agy`](https://antigravity.google/docs/cli) |
| `quota could not be read` | Run `agy` once and sign in |
| `a tool required the "command" permission` | Antigravity blocks shell commands when nobody can approve them. Reword the task so it only needs files, or use `--to codex` |
| `No OpenCode Go models found` | Run `opencode auth login` and choose OpenCode Go |
| `timed out` | Make the task smaller, or add `--timeout 30` |
| `Another --write task … is still running` | Wait for it, or stop that process |
| `This is already a delegated task` | A worker tried to delegate again. This is blocked on purpose |
| Gemini has no "Custom apps" | Your account, country, or language is not supported yet. Use method A |
| `No answer yet for task` | Approve the write in the dashboard, or ask the chat to save `result.md` again |
