# Start Here

For people with a Google AI Pro or Ultra plan who work in Antigravity. Setting it up takes about 10 minutes, once.

<p align="center">
  <img src="images/demo.gif" alt="Five steps: see what is left, write the task, read the answer, use Gemini web by copying the task, and copy the answer back." width="620">
</p>

## 1. Set it up

1. Follow [Set It Up in 3 Steps](../README.md#set-it-up-in-3-steps) and answer the questions of `setup`.
2. Restart Antigravity.

## 2. Open the panel

In the Antigravity desktop app, open **Plugins → QuotaBridge**. Or open it in your browser. On Windows, double-click `panel.bat` in the QuotaBridge folder. Otherwise:

```bash
node /path/to/quotabridge/quotabridge.js panel /path/to/your/project
```

At the top, check that the right project is chosen. Below it you see how much is left in each Antigravity group, this week and for 5 hours. **Quota left**, at the bottom, also shows when it resets.

## 3. Hand over your first task

1. Under **What to do**, keep "Find or summarize something".
2. Write the task. The other AI does not see your chat, so name the files and the answer you want: `What does each function in src/cart.js do? One line each, cite path:line.`
3. Press **Start task**. The line below it names the project the task runs in. "Automatic" picks a fitting plan that still has quota.
4. Follow it under **Tasks in this project**: the plan and model at work, the time, and **Stop task**. The answer appears there too, with **Copy answer**. If a plan failed first, the task says which one and why.

In an Antigravity chat, the same works with `/delegate` followed by the task.

## 4. Use your Gemini web quota

1. Under **Plan**, choose **Gemini web**.
2. Write the task and name the files or folders. You can also name images, PDFs, and Word, Excel, or PowerPoint files.
3. Press **Prepare task**, then **Copy and open Gemini**. On Windows, you can open the installed Gemini app instead.
4. Paste with Ctrl+V (on a Mac Cmd+V). If there are files to attach, press **Show files to attach** and drag them in. Send it.
5. When Gemini is done, press the copy button under its answer. The answer appears in the panel by itself.

If it does not appear, paste it into the field in the panel and press **Save answer**.

While it waits, at most 15 minutes, QuotaBridge looks at your clipboard. It only takes a text that ends with the number of this task and forgets everything else at once. The panel shows "Waiting for your Gemini answer" the whole time, with a button to stop it. Switch off "Automatically pick up answers after I copy a task" and it never starts by itself.

If copying is blocked, the panel names the file with the text. Upload that to Gemini, then press "Start waiting for answer", or paste the answer by hand.

## 5. Or let a web AI work in your project directly

No copying: you chat in the browser, and the AI reads and edits the files itself. It uses the limits of that web plan, not those of Antigravity.

| Web AI | Who can connect it (checked on 16 December 2026) |
|---|---|
| Claude | [All plans](https://support.claude.com/en/articles/11175166), also Free |
| Gemini | [In the US](https://support.google.com/gemini/answer/17209137), 18 or older, in English, personal account, History on |
| ChatGPT | [Business, Enterprise, and Edu](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt) |

<p align="center">
  <img src="images/connect.gif" alt="Five steps: start QuotaBridge for one project, copy the address, open Customize, Connectors, + Custom in Gemini, paste the address, then compare the code and approve." width="620">
</p>

1. Start it for one project. Your browser opens the dashboard:
   ```bash
   node /path/to/quotabridge/quotabridge.js serve /path/to/your/project
   ```
2. Copy the **URL Only · OAuth 2.1** address and add it in the web AI:
   - **Claude:** Connectors → Add → Add custom connector.
   - **Gemini:** Customize → [Connectors](https://gemini.google.com/customize/connectors) → **+ Custom**. Paste the address and press **Next**.
   - **ChatGPT:** Plugins → plus button → Add custom MCP server.
3. Compare the 6-character code with the one in the dashboard, then approve.
4. In a new chat, ask: `List the files in my project and summarize what it does.`
5. At the first change, approve it once, or click **Allow all normal edits** so it stops asking for normal files.

This opens a public address to your project, protected by your approval. It changes at every start. For a permanent one, use [Tailscale Funnel](TUTORIAL.md#tailscale-funnel-setup-persistent-url).

## Questions

### Something does not work

| What you see | What to do |
|---|---|
| A plan is missing or "signed out" | Run `node quotabridge.js setup --check`. It names the command to sign in |
| OpenCode shows "update" | Run `opencode upgrade`. QuotaBridge needs version 2 |
| The panel in Antigravity looks old | `setup --check` compares the versions. Run `node quotabridge.js install antigravity` and restart Antigravity |
| A task failed | Open it to read the reason. **Reuse task** fills in the form again, so you can choose another plan. Nothing starts until you press **Start task** |
| "Could not check what is left" | You can still start a task. Press **Refresh** later |

### How do I close, update, or remove it?

- **Close:** the browser panel stops with Ctrl+C in its window. The panel in Antigravity closes with the app.
- **Update:** [two steps](../README.md#update), then restart Antigravity.
- **Remove:** run `agy plugin uninstall quotabridge`, then delete the QuotaBridge folder and `.quotabridge` in your home folder. Your tasks and answers are in the `.delegate` folder of each project, until you delete them.

### My Antigravity limit is used up. Can I keep working?

Yes, in most cases. The panel opens in your browser and needs no Antigravity quota itself.

1. **The other group in Antigravity.** If the Gemini models are empty, the Claude and GPT models may still have quota, and the other way round. Automatic takes care of it.
2. **Gemini web.** It has its own limit. It can explain, find bugs, plan, and write code for the files you send. You put the code into your project yourself. Only with the [direct connection](#5-or-let-a-web-ai-work-in-your-project-directly) does it change the files itself.
3. **Another plan or a free key.** Codex, Claude Code, or OpenCode can also change files. Google AI Studio has a free daily limit.

### How much Gemini web quota is left?

Open Gemini, then **Settings → Usage Limits**. Google [documents no way](https://support.google.com/gemini/answer/16275805) for other programs to read it, even when you are signed in with the same account. Antigravity has its own separate limits, and those are the ones in the panel.

### Can Gemini web be fully automatic?

Not everywhere, and not through tricks. Tools that control the website or copy its cookies go against Google's terms and can cost you the account, so QuotaBridge does neither. Google has two official ways, with limits (checked on 16 December 2026):

| Way | Where it works | What it does |
|---|---|---|
| [Custom apps](https://support.google.com/gemini/answer/17209137) in Gemini web | In the US, 18 or older, in English, personal account, History on | Gemini reads and edits your project itself: [step 5](#5-or-let-a-web-ai-work-in-your-project-directly) |
| [Tasks](https://support.google.com/gemini/answer/17094507) in the Gemini app | Not in the EU/EEA, Switzerland, the UK, or Nigeria | Google advertises work in local folders. Not connected to QuotaBridge |

Google does not say how it decides that you are in the US. To see whether you have it, open [Gemini's connectors](https://gemini.google.com/customize/connectors) (in the app: Customize → Connectors) and look for **+ Custom**. Your Gemini activity must be on. Google may then use your chats for training.

### Browser or the Gemini app for Windows?

Both use your Gemini plan, and the steps are the same. The app opens quickly with Alt+Space, so it is handy if you use Gemini often. The browser needs no installation.

### Which limits will I meet?

- Gemini refreshes its limit every 5 hours until a weekly limit is reached.
- A message takes up to 10 files of 100 MB each. QuotaBridge copies up to 1 MB of text per task.
- Gemini web cannot change your files. It answers, and you or Antigravity make the change.

### Does it save quota with images and PDFs?

Yes, if you would otherwise show them to Antigravity: Gemini web reads them on its own limit. Key formats are removed from text, but not from images, PDFs, or Office files, so check those yourself.
