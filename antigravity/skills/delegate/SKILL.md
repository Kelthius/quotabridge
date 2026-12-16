---
name: delegate
description: Hand a task to ANOTHER AI plan on this computer (Codex, OpenCode Go, Claude Code, or Antigravity's other quota group) to save this conversation's quota. Use whenever the user says "delegate", "offload", "save quota", or "use Codex/Claude/another plan for this". Built-in subagents do not replace it, because they spend the same quota.
---

# Delegate a task

Use the QuotaBridge tools below, not a built-in subagent: a subagent spends the same quota as you do. The worker runs in its own context, and only its short answer returns here.

## Decide

Delegate work that reads a lot and returns little: searching a codebase, summarizing long files or logs, a first review, drafting tests or docs, a well-described edit.

**Gemini web first, when it fits.** The Gemini app has its own limits, so it saves every plan, but the user must copy the task there and the answer back. Offer it in one sentence when all of this is true: the task only reads, you know which files it needs, they are many or long, and the user is present. If they agree, call `delegate_web`. If they decline or do not answer, use the tools below and do not offer it again in this conversation.

Do it yourself when the task takes one or two file reads, depends on this conversation, or is a decision about security or design. Never delegate secrets, deployments, payments, messages, or deletions. The task text and the files the worker opens go to that worker's provider, so ask first if the user has said the project is confidential.

## Run

1. Do not open the files the worker will read: that spends the quota you want to save. Write a brief that makes sense without this conversation: the goal, the exact files or folders, the limits, what "done" means, and the answer format.
2. Call `delegate_task` for anything that only reads. Call `delegate_edit` only when the user wants files changed; run one at a time and do not edit files yourself meanwhile.
   - `folder` is the project's full path.
   - `kind` picks the plan and model. For `delegate_task`: `search` to find, list, or summarize; `review` to look for bugs; `think` for hard analysis or a plan. For `delegate_edit`: `edit`, or `design` for how a page looks. When unsure, leave it out: you then get a strong model.
   - Leave `worker` out, unless the user names one: `codex`, `opencode`, `claude`, `agy-claude` (Antigravity's Claude/GPT group), `aistudio` (Google AI Studio, searches and logs only), `ultra` (AI Ultra extra, only if the user set it up), or `gemini`.
3. For two common cases there is no brief to write: `delegate_review` reviews the uncommitted changes, and `delegate_log` explains a long log file. Both only read.
4. If the task is still running, call `delegate_result` with its id until it is finished.

`delegate_web` takes a `task` and the `files` or folders to include. Then tell the user to open the QuotaBridge panel, press **Copy and open Gemini**, paste it there, and press the copy button under Gemini's answer. The panel then picks the answer up. When they say it is done, call `delegate_result` with the id. Never open Gemini web and send the task yourself: automating the site can cost the user their account.

If these tools are missing, tell the user to check that the QuotaBridge plugin is enabled. Do not replace it with your own commands.

## Check

The answer is a claim, not a fact. The result says whether its `path:line` references exist; do not use a part whose reference does not. Open the lines it cites for anything you will rely on. After `delegate_edit`, read `git diff` and run the tests yourself. Then tell the user which worker did the task and what you verified.

If it fails, report the reason. Do not retry the same brief more than once.

`quotabridge_panel` shows what quota is left, and opens the panel in the Antigravity desktop app.
