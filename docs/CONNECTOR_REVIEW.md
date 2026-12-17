# QuotaBridge and fxckmcp

Engineering review, 17 December 2026. This compares the local QuotaBridge source with the [fxckmcp repository and documentation](https://github.com/zackruce/fxckmcp). I did not install fxckmcp or independently reproduce its benchmarks. The provider assessments are practical engineering guidance. A legal determination would require the intended deployment and agreements.

## Which one to choose

For handing a coding task from Antigravity to another app and collecting the answer, I would keep QuotaBridge. It already tracks each task, delegates to installed CLIs, and has a dedicated return path. For a local desktop client that primarily needs document extraction or large searches, I would evaluate fxckmcp first.

| Need | QuotaBridge | fxckmcp |
| --- | --- | --- |
| Asynchronous delegation | CLI routing, saved task history, web handoff and collection | Its published tool list focuses on interactive workspace access. I found no equivalent one-answer submission tool there. |
| Local connections | Antigravity plugin over stdio and a separate HTTP project server | General local stdio transport for project tools, useful without a tunnel |
| Documents | The paste workflow can prepare attachments for manual upload | Native handling of images, PDF, DOCX and XLSX |
| Large repositories | Offset-based search, file outlines, grouped reads, output limits | Paged search sessions, directory trees and optional Rust acceleration with a Node fallback |
| Approvals | Scoped access, local confirmation, selected project edits and a create-only answer tool | Documents destructive command controls and an optional flag that describes writes and shell actions as read-only |

See [fxckmcp's tool reference](https://github.com/zackruce/fxckmcp#readme) and [QuotaBridge's tool reference](TOOLS.md). Feature counts and self-reported timings cannot establish which implementation is faster or safer.

## Provider rules

| Route | Assessment and operating boundary |
| --- | --- |
| Antigravity | **Explicitly supported for this use.** The [Antigravity terms, section 6](https://antigravity.google/terms/) and [FAQ](https://antigravity.google/docs/faq/) allow headless delegation through the unmodified harness. QuotaBridge calls `agy` with a task, model and mode in [delegate.js](../delegate.js). Keep authentication inside the official runtime. Do not expose a raw inference proxy or pool personal plans across users. |
| Gemini web | **Conditional.** Google documents [custom MCP apps](https://support.google.com/gemini/answer/17209137?hl=en), [schedules](https://support.google.com/gemini/answer/17094710?hl=en) and [saved action permissions](https://support.google.com/gemini/answer/18766567?hl=en). Its custom app page lists personal accounts, age 18+, US location, English and History enabled. Its tasks page excludes the EEA, including Belgium and Germany. Choose an eligible installed CLI where these features are unavailable. Respect [Google's service restrictions](https://policies.google.com/terms?hl=en). |
| Google AI Studio | **Review before distributing.** [Gemini API terms](https://aistudio.google.com/docs/terms) cover professional and business use and require paid services when making API clients available to users in the EEA, Switzerland or UK. The optional free-key route through OpenCode should not be marketed as universally available. Whether a particular distribution is an API client needs separate assessment. |
| OpenCode with Ultra | [Google lists OpenCode](https://aistudio.google.com/docs/google-ai-plan-in-other-apps) for a pilot through 9 January 2027. Check eligibility again after that date. This is a separate grant from Antigravity. |
| Codex and Claude Code | [Codex documents scripted execution](https://developers.openai.com/codex/noninteractive/). [Anthropic distinguishes native CLI use from third-party products](https://code.claude.com/docs/en/legal-and-compliance). Keep users signed in through their own official apps. For a hosted Claude integration, use supported developer authentication and check the applicable agreement. |

## What to adopt

1. **Connection diagnostics first.** Distinguish an unreachable tunnel, an app permission prompt, a local approval timeout and an already submitted answer. Each needs a different recovery action. Show the most recent successful call and the last failure next to the connector.
2. **A local stdio option for the project tools.** Reuse the existing tool registry and path checks. Decide how to present write consent when no dashboard is running. Start with read-only access.
3. **Search sessions for repeated queries.** [QuotaBridge already supports offsets](../server/tools/core/search.js). Measure repeat scans before adding a continuation handle. Bind any saved search to the current client, project and permissions. Expire it on project changes or inactivity.
4. **Document extraction only with size and resource limits.** Start with formats users actually request. Benchmark representative projects before adding a native build.

Keep MCP annotations accurate. The optional fxckmcp `--auto-approve` behavior described in its README conflicts with the [meaning of readOnlyHint](https://modelcontextprotocol.io/specification/2025-06-18/schema#toolannotations). Prefer the narrow tool and explicit client permission. fxckmcp lists MIT licensing. Retain applicable notices if reusing its code. No fxckmcp code was copied here.

## What the tests establish

Gemini sent a complete answer using `write_file` on a later scheduled run with a saved action permission. A clean repeat timed out at QuotaBridge's local approval step. A separate attempt encountered an HTTP 530 before reading the task. A stable address and a working tunnel both matter.

Two scheduled Gemini runs on one temporary task-only connection returned complete answers. The first required permission for each tool. The second required no interaction. Separate loopback tests verified OAuth persistence after a process restart. Gemini’s own saved approvals across a restart remain unverified.
