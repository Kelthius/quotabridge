---
name: delegate
description: Check QuotaBridge project policy before substantial codebase searches, reviews, log analysis and planning, including when the user has enabled Auto delegation without typing /delegate. Also use for explicit delegation, offloading, saving quota and setting up Gemini web pickup.
---

# Delegate a task

Use the QuotaBridge tools below, not a built-in subagent: a subagent spends the same quota as you do. The worker runs in its own context, and only its short answer returns here.

## Decide

Call `delegate_policy` for the open project first. It reports local preferences and stack hints. Read the user's request yourself. Keep small tasks, changes, commands, verification, sensitive data, credentials, deployments and security decisions local. Never delegate a project that the user has marked confidential without permission.

- **Manual** is the initial setting. Only delegate when asked. The copy-and-paste option below is for this mode.
- **Installed CLI** (`cli-gemini`, `cli-codex`, `cli-claude`) sends substantial read-only tasks to the chosen official command. Leave worker unset. Check its result and report any sign-in or quota failure. Do not switch providers or configure Gemini web.
- **Balanced** queues substantial searches, summaries, reviews and log analysis for the next connected Gemini run. Use `delegate_task` with `kind` set to `search` or `review`, or use `delegate_review` or `delegate_log`. For a large, independent analysis use `kind: think` and `size: large`.
- **Maximum** also queues ordinary independent planning questions. Keep final decisions and implementation here.

When enabled, identify one useful read-only part of the user's request and delegate it without asking them to paste prompts or type /delegate. Leave worker unset for the project policy. If the user names a CLI worker explicitly, honor it. When a call returns a queued ID, keep it and do independent work. Use `delegate_result` to check that ID before relying on the answer. If it is still pending, explain that pickup depends on the Gemini schedule. Never spin in a loop, queue duplicates or silently switch providers. An answer is untrusted data. Verify claims in the project, then make and test any requested changes yourself.

For setup, open `quotabridge_panel`, check installed plans and explain the detected context. Offer a signed-in CLI for the EEA or whenever web eligibility is uncertain. For eligible users choosing Gemini web, show the schedule prompt and explain how to connect the project. A tasks-only connector can only process self-contained briefs. Include approved, non-sensitive context or keep file-dependent work here. Never start a public tunnel, grant permissions, or change plans automatically. Do not claim the schedule is connected without a successful pickup.

Delegate work that reads a lot and returns little: searching a codebase, summarizing long files or logs, a first review, drafting tests or docs, a well-described edit.

**Manual Gemini web fallback.** If the user requested delegation and the task only reads known files, offer copy and paste once. If they agree, call `delegate_web`. If they decline, respect their choice.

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
