# For AI Agents

## Setting up QuotaBridge for a user

Only if the user asked you to install it. Show each command before you run it, and stop if one fails.

1. Check `node -v` (18 or newer) and `git --version`. If one is missing, ask the user to install it from https://nodejs.org or https://git-scm.com.
2. If this folder is not on the computer yet: `git clone https://github.com/Kelthius/quotabridge.git` in the user's home folder. Keep the folder: the installed plugin is a copy, but the panel and updates start from here.
3. Run `node quotabridge.js setup --check`. It changes nothing and lists every AI app as ready, not signed in, or not installed, with the command for it. One ready app is enough.
4. For a Google plan, the `agy` command must be ready. If it is missing, show the user the install command from step 3 and run it only after a yes. The user signs in: ask them to run `agy` in their own terminal.
5. Run `node quotabridge.js install antigravity` (or `claude`, `codex`, `opencode`).
6. Tell the user to restart that app, and then to type `/delegate find every place that reads the config file`.

Optional extras from Google need the user's own decision: ask them to run `node quotabridge.js setup` in a terminal.

**Never** ask for, read, or type a key, password, or sign-in code. Do not run `serve`: it opens a public address, and only the user should decide that.

## Working on this repository

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). No npm packages. Run `node --test` before you finish.
