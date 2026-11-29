// For smokes that boot the packaged main. Require this before the app code: it
// then starts no installed model CLI, reaches no host but this machine, opens no
// browser and shows no notification. Everything refused is listed in `blocked`.
process.env.SUPAHELP_DISABLE_SUBSCRIPTIONS = '1';
for (const name of Object.keys(process.env))
  if (/^(ANTHROPIC|CLAUDE)_/.test(name)) delete process.env[name];
// An inherited account API would override the one built into the app.
delete process.env.SUPAHELP_API_BASE_URL;
delete process.env.SUPAHELP_WORKOS_CLIENT_ID;
const childProcess = require('node:child_process');
const https = require('node:https');
const { basename } = require('node:path');
const { promisify } = require('node:util');
const { app, Notification, shell } = require('electron');

app.commandLine.appendSwitch(
  'host-resolver-rules',
  'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
);

// `codex` runs in place of any Codex the app finds; `origins` maps a remote
// origin to a local stub.
module.exports = ({ codex, origins = {}, openExternal } = {}) => {
  const blocked = [];
  const refuse = (what) => {
    blocked.push(what);
    throw Object.assign(Error(`Blocked in this test: ${what}`), {
      code: 'ENOENT',
    });
  };
  const spawn = childProcess.spawn;
  const spawned = [];
  childProcess.spawn = (command, ...rest) => {
    if (!codex || basename(command) !== 'codex') refuse(`spawn ${command}`);
    spawned.push(command);
    return spawn(codex, ...rest);
  };
  const execFile = (command) => refuse(`execFile ${command}`);
  // An installed Claude only has its version answered here; it is never run.
  // The OS full name gets a fixture answer.
  execFile[promisify.custom] = async (command, args) => {
    if (basename(command) === 'claude' && args?.[0] === '--version')
      return { stdout: '2.1.318 (Claude Code)\n', stderr: '' };
    if (command === '/usr/bin/id' && args?.[0] === '-F')
      return { stdout: 'Fixture Person\n', stderr: '' };
    return refuse(`execFile ${command}`);
  };
  childProcess.execFile = execFile;
  for (const name of ['exec', 'execSync', 'execFileSync', 'spawnSync', 'fork'])
    childProcess[name] = (command) => refuse(`${name} ${command}`);
  https.request = https.get = () => refuse('https.request');
  const fetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (origins[url.origin])
      return fetch(origins[url.origin] + url.pathname + url.search, init);
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      blocked.push(`fetch ${url.origin}`);
      return Promise.reject(new TypeError('fetch failed'));
    }
    return fetch(input, init);
  };
  const open =
    openExternal ??
    (async (url) => {
      blocked.push(`open ${new URL(url).origin}`);
    });
  shell.openExternal = open;
  // Fail before any app code if the browser could still open.
  if (shell.openExternal !== open) throw Error('openExternal is not stubbed');
  Notification.isSupported = () => false;
  return { blocked, spawned };
};
