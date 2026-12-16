# Start Here

For people with a Google AI Pro or Ultra plan who work in Antigravity. Setting it up takes about 10 minutes, once.

![The steps below, recorded in the panel](images/demo.gif)

## 1. Set it up

1. Follow [Set It Up in 3 Steps](../README.md#set-it-up-in-3-steps) and answer the questions of `setup`.
2. Restart Antigravity.

## 2. Open the panel

In the Antigravity desktop app, open **Plugins → QuotaBridge**. Or open it in your browser:

```bash
node /path/to/quotabridge/quotabridge.js panel /path/to/your/project
```

**Quota left** shows how much remains in each Antigravity group and when it resets.

## 3. Hand over your first task

1. Under **What to do**, keep "Find or summarize something".
2. Write the task. The other AI does not see your chat, so name the files and the answer you want: `What does each function in src/cart.js do? One line each, cite path:line.`
3. Press **Start task**. "Automatic" picks a fitting plan that still has quota.
4. The answer appears under **Tasks in this project**.

In an Antigravity chat, the same works with `/delegate` followed by the task.

## 4. Use your Gemini web quota

1. Under **Plan**, choose **Gemini web**.
2. Write the task and name the files or folders. You can also name images, PDFs, and Word, Excel, or PowerPoint files.
3. Press **Prepare task**, then **Copy and open Gemini**. On Windows, you can open the installed Gemini app instead.
4. Paste with Ctrl+V (on a Mac Cmd+V). If there are files to attach, press **Show files to attach** and drag them in. Send it.
5. When Gemini is done, press the copy button under its answer. The answer appears in the panel by itself.

If it does not appear, paste it into the field in the panel and press **Save answer**.

While it waits, at most 15 minutes, QuotaBridge looks at your clipboard. It only takes a text that ends with the number of this task and forgets everything else at once. You can switch this off with the checkbox.

## Questions

### How much Gemini web quota is left?

Open Gemini, then **Settings → Usage Limits**. Google [offers no way](https://support.google.com/gemini/answer/16275805) for other programs to read it, so the panel cannot show it.

### Can Gemini web be fully automatic?

Not everywhere, and not through tricks. Tools that control the website or copy its cookies go against Google's terms and can cost you the account, so QuotaBridge does neither. Google has two official ways, with limits (checked on 16 December 2026):

| Way | Where it works | What it does |
|---|---|---|
| [Custom apps](https://support.google.com/gemini/answer/17209137) in Gemini web | US only, 18 or older, in English, personal account | Gemini reads your project itself through [QuotaBridge's server](../README.md#connect-a-web-ai) |
| [Tasks](https://support.google.com/gemini/answer/17094507) in the Gemini app | Not in the EU/EEA, Switzerland, the UK, or Nigeria | Google advertises work in local folders. Not connected to QuotaBridge |

### Browser or the Gemini app for Windows?

Both use your Gemini plan, and the steps are the same. The app opens quickly with Alt+Space, so it is handy if you use Gemini often. The browser needs no installation.

### Which limits will I meet?

- Gemini refreshes its limit every 5 hours until a weekly limit is reached.
- A message takes up to 10 files of 100 MB each. QuotaBridge copies up to 1 MB of text per task.
- Gemini web cannot change your files. It answers, and you or Antigravity make the change.

### Does it save quota with images and PDFs?

Yes, if you would otherwise show them to Antigravity: Gemini web reads them on its own limit. Key formats are removed from text, but not from images, PDFs, or Office files, so check those yourself.
