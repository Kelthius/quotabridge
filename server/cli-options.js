'use strict';

const VALUE_OPTIONS = ['--port', '--token', '--tunnel-idle-minutes'];
const SWITCHES = [
  '--cloudflare', '--funnel', '--no-tunnel', '--no-open', '--read-only', '--enable-shell', '--disable-shell',
  '--allow-secrets', '--dangerously-skip-jail', '--confirm-writes', '--no-confirm-writes', '--audit-log', '--allow-query-token',
  '--rotate-token', '--check-updates', '--tasks-only'
];

const HELP = `Usage: node quotabridge.js serve [project-folder] [options]

Connection:
  --port <n>                  Local port (default 9494)
  --cloudflare                Public address through Cloudflare (default)
  --funnel                    Public address through Tailscale Funnel
  --no-tunnel                 This computer only, no public address
  --tunnel-idle-minutes <n>   Close the public address after n idle minutes (default 60, 0 = never)
  --no-open                   Do not open the dashboard in a browser

Protection:
  --tasks-only                Only claim queued tasks and return answers via project-specific OAuth
  --read-only                 Turn off every tool that changes files or runs commands
  --confirm-writes            Ask in the dashboard before each change (default)
  --no-confirm-writes         Let the AI change files without asking
  --audit-log                 Record tool calls in ~/.quotabridge/audit.jsonl
  --rotate-token              Create a new master token and sign out all clients

All options: docs/CLI_OPTIONS.md`;

/**
 * Stops on --help and on options that do not exist. A misspelled --confirm-writes or
 * --no-tunnel must never start a public server without the protection that was asked for.
 */
function checkCliOptions(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    process.exit(0);
  }
  if (argv.includes('--tasks-only') && argv.some(a => ['--enable-shell', '--dangerously-skip-jail', '--allow-secrets', '--allow-query-token'].includes(a))) {
    fail('--tasks-only requires a protected workspace and OAuth');
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (VALUE_OPTIONS.includes(arg)) {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) fail(`${arg} needs a value`);
      i++;
    } else if (arg.startsWith('-') && !SWITCHES.includes(arg)) {
      fail(`Unknown option: ${arg}`);
    }
  }
}

function fail(message) {
  console.error(`${message}\nNothing was started. Run "node quotabridge.js serve --help" to see the options.`);
  process.exit(2);
}

module.exports = { checkCliOptions };
