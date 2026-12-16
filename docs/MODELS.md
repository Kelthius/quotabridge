# Which Model Does What, and Why

`auto` chooses by the kind of task. Easy reading goes to a quick, cheap model. Work where a mistake costs you goes to a strong one. Checked on 16 December 2026; the choices are in [`routes.js`](../routes.js).

| Kind (`--for`) | Use it for | First choice | When that plan is empty or fails |
|---|---|---|---|
| `search` | Find, list, summarize | OpenCode: DeepSeek V4.1 Flash | AI Studio: Gemini 3.5 Flash-Lite, then Codex, Antigravity |
| `log` | Explain a long log | OpenCode: DeepSeek V4.1 Flash | AI Studio: Gemini 3.5 Flash-Lite, then Codex, Antigravity |
| `review` | Look for bugs | Codex: GPT-6.2 Sol | Antigravity, then OpenCode: Kimi K3.1 Pro |
| `think` | Hard analysis, a plan | Codex: GPT-6.3 Astra, high effort | Antigravity, then OpenCode: Kimi K3.1 Pro |
| `edit` | Change code | Codex: GPT-6.2 Sol | Antigravity, then OpenCode: GLM-5.3 |
| `design` | How a page looks | Codex: GPT-6.3 Astra | Antigravity, then OpenCode: Qwen4 Max |

The AI Ultra extra uses Gemini 4 Neon (Hydrogen for `search` and `log`) and comes after OpenCode Go for quick work, and among the strong plans for the rest. In Antigravity, the Gemini group uses Gemini 4 Neon (Hydrogen for `search` and `log`), and the Claude group uses Claude Opus 5.5 (Sonnet 5.5 for `search` and `log`).

Codex and the two Antigravity groups are all strong, so among them the one with quota to spare goes first. OpenCode never moves ahead of them for demanding work, however much quota it has left. Claude Code goes last and uses its own default model.

Without `--for`, a read-only task counts as `review` and a `--write` task as `edit`, so a task nobody classified gets a strong model. `--to` and `--model` always win. A new version of a model is usually picked up by its name; if none matches, another model of that plan is used.

## Evidence

**Public benchmarks.** Higher is better, except cost. "AA" is the [Artificial Analysis](https://artificialanalysis.ai/leaderboards/models) index, measured at each model's highest effort, with its cost per benchmark task. "Web" is the [Arena WebDev](https://arena.ai/leaderboard/code/webdev) score, from votes by people. An empty cell means no score was found.

| Model | AA | AA cost | Web |
|---|---|---|---|
| GPT-6.3 Astra | 64 | $6.13 | 1949 |
| Gemini 4 Neon | 62 | $6.44 | 1758 |
| Claude Opus 5.5 | 59 | $10.04 | 1818 |
| GPT-6.2 Sol | 57 | $1.01 | 1755 |
| Claude Sonnet 5.5 | 55 | $10.02 | 1771 |
| Gemini 4 Hydrogen | 54 | $3.16 | |
| Kimi K3.1 Pro | 47 | $3.68 | |
| Qwen4 Max | 43 | $3.27 | 1739 |
| DeepSeek V4.1 Flash | 41 | $0.86 | 1710 |
| DeepSeek V4 Pro | 23 | $1.77 | |

GLM-5.3 is not in that list. It solved 69% of the tasks in [DeepSWE](https://deepswe.datacurve.ai/), and OpenCode Go gives it [the largest allowance](https://opencode.ai/console/go) of the models here.

**Our own runs**, through QuotaBridge:

| Task | Result |
|---|---|
| Review two short files with planted bugs | GPT-6.2 Sol: 11 problems, 21 s. GPT-6.3 Astra: 11, 21 s. GLM-5.4: 11, 182 s. Kimi K3.1 Pro: 9, 99 s. DeepSeek V4 Pro: 9, 57 s. DeepSeek V4.1 Flash: 9, 101 s. GLM-5.3: 8, 38 s |
| List the environment variables this project reads | DeepSeek V4.1 Flash, GPT-6.2 Sol, and GPT-6 Luna gave the same 22 names, in 51, 37, and 52 s. GLM-5.3 and GLM-5.3-Flash added names that are only set, not read |

| The same two tasks on AI Studio's free tier | Gemini 3.5 Flash-Lite: 21 of the 22 names in 49 s, but only 4 problems in the review. Gemini 4 Hydrogen: no answer within 150 s in three tries, because Google reported high demand |

That is why finding things goes to the quick models and reviews do not. Gemini 4 Hydrogen is the stronger free model; when it is not overloaded, you can ask for it with `--to aistudio --model gemini-4-hydrogen`.

## What this does not prove

- Each of our tests ran once, on small examples. Another run can differ.
- Benchmarks use the highest effort. Codex normally runs with the effort in your own settings, and Antigravity models with the effort in their name.
- No public benchmark for code review was found, so the review choice rests on the first test.
- DeepSeek V4.1 Flash scores low on avoiding made-up facts when it answers from memory: [36% in AA-Omniscience](https://artificialanalysis.ai/models/deepseek-v4-1-flash), against [63% for Kimi K3.1 Pro](https://artificialanalysis.ai/models/kimi-k3-1-pro). Give it files to read, not general knowledge questions.
