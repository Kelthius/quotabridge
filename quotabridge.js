#!/usr/bin/env node
'use strict';

/**
 * QuotaBridge: one command for both parts.
 *   run, quota, web, collect, install   hand tasks to another AI plan (delegate.js)
 *   serve                               connect a web AI to a project folder (serve.js)
 */
if (process.argv[2] === 'serve') {
  process.argv.splice(2, 1);
  require('./serve');
} else if (['--version', '-v', 'version'].includes(process.argv[2])) {
  console.log(require('./package.json').version);
} else {
  require('./delegate').start(process.argv.slice(2));
}
