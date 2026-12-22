// Package first with SUPAHELP_AUTO_RUN=1 SUPAHELP_ZENDESK_CLIENT_ID=public-client.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { app, BrowserWindow, safeStorage } from 'electron';
import { backgroundAutoRunApi } from '../support/background-auto-run-api.mjs';
import { zendeskFixture } from '../support/zendesk-server.mjs';

process.env.SUPAHELP_DISABLE_SUBSCRIPTIONS = '1';
const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '../..');
const profile = mkdtempSync(join(tmpdir(), 'supahelp-background-auto-run-'));
app.setPath('userData', profile);
assert.equal(app.getPath('userData'), profile);
require('../support/skip-quick-tour.cjs')(profile);

const timer = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) =>
  timer(fn, ms === 60_000 ? 500 : ms, ...args);
const waitFor = async (read, label) => {
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    const value = await read();
    if (value) return value;
    await new Promise((done) => timer(done, 50));
  }
  throw Error(`Timed out waiting for ${label}`);
};
const deadline = timer(() => app.exit(1), 100_000);
app.on('quit', () => {
  clearTimeout(deadline);
  rmSync(profile, { recursive: true, force: true, maxRetries: 2 });
});

const api = backgroundAutoRunApi();
const [alpha, beta] = api.teams;
const zendesk = await zendeskFixture();
const codex = join(root, 'tests/support/case-codex.mjs');
chmodSync(codex, 0o700);
const slackUrl = 'https://slack.com/archives/C02GHIJKL/p1764230400000100';
const opened = [];
const guard = require('../support/offline-guard.cjs')({
  codex,
  origins: { 'https://acme.zendesk.com': zendesk.origin },
  openExternal: (url) => {
    if (url === slackUrl) {
      opened.push(url);
      return;
    }
    return zendesk.authorize(url);
  },
});
const offlineFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  return url.origin === api.origin
    ? api.request(url, init)
    : offlineFetch(input, init);
};
process.env.SUPAHELP_WORKOS_CLIENT_ID = 'client_fixture';
process.env.SUPAHELP_API_BASE_URL = api.origin;

app
  .whenReady()
  .then(async () => {
    const bundle = join(
      process.env.SUPAHELP_TEST_PACKAGE_DIR ?? join(root, 'out'),
      `Supahelp-${process.platform}-${process.arch}`,
      ...(process.platform === 'darwin'
        ? ['Supahelp.app', 'Contents', 'Resources']
        : ['resources']),
      'app.asar',
      '.vite',
      'build',
      'main.cjs',
    );
    assert.ok(existsSync(bundle), 'Package the fixture build first.');
    writeFileSync(
      join(profile, 'account.enc'),
      await safeStorage.encryptStringAsync(
        JSON.stringify({
          accessToken: 'fixture-account-token',
          refreshToken: 'unused-fixture-refresh',
          subject: 'fixture-subject',
          sessionId: 'fixture-session',
          expiresAt: Date.now() + 3_600_000,
        }),
      ),
    );
    require(bundle);
    let window = await waitFor(
      () => BrowserWindow.getAllWindows()[0],
      'window',
    );
    const evaluate = (code) => window.webContents.executeJavaScript(code);
    await waitFor(
      () => evaluate('!!window.supahelp').catch(() => false),
      'preload',
    );
    const call = async (method, ...args) => {
      const reply = await evaluate(
        `window.supahelp[${JSON.stringify(method)}](...${JSON.stringify(args)})`,
      );
      assert.equal(reply.ok, true, `${method}: ${reply.error}`);
      return reply.value;
    };
    const account = () => call('getAccount');
    const current = () => account().then((snapshot) => snapshot.context);
    const select = async (team) => {
      const context = team
        ? {
            kind: 'team',
            workspaceId: team.workspace.id,
            organizationId: team.organization.id,
          }
        : { kind: 'personal' };
      await call('selectWorkspace', context, await current());
    };
    const cases = async () => (await call('getCases', await current())).cases;
    assert.equal((await current()).context.workspaceId, alpha.workspace.id);
    await waitFor(
      async () => (await call('getAutoRun')).available,
      'Autopilot eligibility',
    );
    await call(
      'setProviderApiKey',
      'chatgpt',
      'controlled-fixture-api-key-only',
    );
    const connection = await call('connectZendesk', {
      site: 'acme',
      access: 'write',
    });
    assert.equal(connection.state, 'connected', connection.message);
    await select();
    const personal = await call('getAutoRun');
    await call('saveAutoRun', {
      ...personal.settings,
      model: api.model,
      sources: [api.source],
    });
    await select(alpha);
    await waitFor(
      () => alpha.cursor && beta.cursor,
      'both Team intake cursors',
    );
    // Ensure the Personal source has established its baseline before adding the ticket.
    const viewReads = () =>
      zendesk.requests.filter((r) => r.path.endsWith('/views/11/tickets.json'))
        .length;
    const baseline = viewReads();
    await waitFor(
      () => viewReads() >= baseline + 6,
      'Personal and Team intake baseline',
    );

    const subject = 'WAIT_FOR_WORKSPACE_SWITCH Duplicate charge';
    const arrived = new Date().toISOString();
    zendesk.queued.push({
      id: 124,
      subject,
      description: subject,
      status: 'open',
      created_at: arrived,
      updated_at: arrived,
      requester_id: 456,
    });
    await waitFor(
      () => alpha.records.size === 1 && beta.records.size === 1,
      'intake in the unvisited Team',
    );
    const origin = await waitFor(
      async () => (await cases()).find((record) => record.title === subject),
      'case in Alpha',
    );
    assert.equal(origin.status, 'new');
    const slackId = randomUUID();
    const slackTitle = 'Slack fixture request';
    alpha.records.set(slackId, {
      ...alpha.records.get(origin.id),
      id: slackId,
      number: 2,
      title: slackTitle,
      ticket: '#support',
      requestKey: 'sl:T01ABCDEF:C02GHIJKL:1764230400.000100',
      updatedVersion: ++alpha.sequence,
    });
    await call('syncNow', await current());
    await waitFor(
      async () => (await cases()).some((record) => record.id === slackId),
      'stored Slack case in Alpha',
    );
    const openCases = () =>
      evaluate(
        `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find((b) => b.textContent.startsWith('Cases')).click()`,
      );
    await openCases();
    const slackRow = `[...document.querySelectorAll('main section button')].find((b) => b.textContent.trim() === ${JSON.stringify(slackTitle)})`;
    await waitFor(() => evaluate(`!!(${slackRow})`), 'Slack case row');
    await evaluate(`(${slackRow}).click()`);
    const slackLink =
      'document.querySelector(\'[aria-label="Case properties"] button[aria-label="Open Slack message"]\')';
    await waitFor(() => evaluate(`!!(${slackLink})`), 'Slack case source link');
    await evaluate(`(${slackLink}).click()`);
    await waitFor(() => opened.length, 'Slack message to open');
    assert.deepEqual(opened, [slackUrl]);
    await openCases();
    const caseRow = `[...document.querySelectorAll('main section button')].find((b) => b.textContent.trim() === ${JSON.stringify(subject)})`;
    await waitFor(() => evaluate(`!!(${caseRow})`), 'New case row in Alpha');
    await evaluate(`(${caseRow}).click()`);
    await waitFor(
      () =>
        evaluate(`(() => {
        const panel = document.querySelector('aside[aria-label^="Case #"]');
        const properties = panel?.querySelector('[aria-label="Case properties"]')?.textContent;
        return properties?.includes('New') && properties.includes('Nobody yet') &&
          panel.querySelector('[aria-label="Where it stands"]')?.textContent.includes('Request received from Zendesk.');
      })()`),
      'hand-off brief on the unowned New case in Alpha',
    );
    await call('runAutoRunCase', origin.id);
    const marker = await waitFor(
      () =>
        readdirSync(profile, { recursive: true }).find((file) =>
          file.endsWith('workspace-switch-waiting'),
        ),
      'active controlled investigation in Alpha',
    );
    assert.equal(alpha.records.get(origin.id).status, 'running');

    await select(beta);
    assert.equal((await current()).context.workspaceId, beta.workspace.id);
    assert.ok(!(await cases()).some((record) => record.id === origin.id));
    assert.equal(alpha.records.get(origin.id).status, 'running');
    writeFileSync(join(profile, marker + '.release'), 'resume');
    await waitFor(
      () => alpha.records.get(origin.id).status === 'handoff',
      'handoff in Alpha',
    );
    assert.deepEqual(alpha.records.get(origin.id).handoff.found, [
      'The ticket was read.',
    ]);
    assert.equal(
      alpha.operations.filter((op) => op.status === 'handoff').length,
      1,
    );
    assert.equal(
      beta.operations.filter((op) => op.type === 'run-status').length,
      0,
    );

    await select();
    const personalCase = (await cases()).find(
      (record) => record.title === subject,
    );
    assert.equal(
      personalCase?.status,
      'new',
      'Personal intake ran while a Team was selected',
    );
    await select(alpha);
    const finished = (await cases()).find((record) => record.id === origin.id);
    assert.equal(finished.status, 'handoff');
    assert.equal(finished.chatIds.length, 1);

    beta.revoked = true;
    await call('refreshAccount');
    const stopped = beta.cursor;
    await new Promise((done) => timer(done, 1_100));
    assert.equal(beta.cursor, stopped);
    assert.ok(
      !(await account()).view.workspaces.some(
        (team) => team.id === beta.workspace.id,
      ),
    );
    rmSync(join(profile, marker));
    rmSync(join(profile, marker + '.release'));
    if (process.platform === 'darwin') {
      window.close();
      await waitFor(() => window.isDestroyed(), 'window closure');
    }
    const following = 'WAIT_FOR_WORKSPACE_SWITCH Sign-out check';
    const receivedAt = new Date().toISOString();
    zendesk.queued.push({
      id: 125,
      subject: following,
      description: following,
      status: 'open',
      created_at: receivedAt,
      updated_at: receivedAt,
      requester_id: 456,
    });
    const signOutCase = await waitFor(
      () =>
        [...alpha.records.values()].find(
          (record) => record.title === following,
        ),
      'next intake while the window is closed',
    );
    if (process.platform === 'darwin') {
      app.emit('activate');
      window = await waitFor(
        () => BrowserWindow.getAllWindows()[0],
        'reopened window',
      );
      await waitFor(
        () => evaluate('!!window.supahelp').catch(() => false),
        'reopened preload',
      );
    }
    assert.equal((await current()).context.workspaceId, alpha.workspace.id);
    await waitFor(
      async () =>
        (await cases()).some((record) => record.id === signOutCase.id),
      'synced case',
    );
    await call('runAutoRunCase', signOutCase.id);
    await waitFor(
      () =>
        readdirSync(profile, { recursive: true }).some((file) =>
          file.endsWith('workspace-switch-waiting'),
        ),
      'active investigation before sign-out',
    );
    await call('signOutAccount');
    assert.equal((await account()).status, 'signed-out');
    assert.equal(signOutCase.status, 'handoff');
    assert.equal(signOutCase.handoff.stoppedDetail, 'Supahelp sign-in removed');
    assert.equal(
      alpha.operations.filter(
        (op) => op.documentId === signOutCase.id && op.status === 'handoff',
      ).length,
      1,
    );

    assert.deepEqual(zendesk.writes, []);
    assert.deepEqual(
      guard.blocked.filter((item) => !/^spawn .*claude$/.test(item)),
      [],
    );
    await zendesk.close();
    console.log(
      `Background Autopilot packaged smoke passed on ${process.platform}/${process.arch}.`,
    );
    app.quit();
  })
  .catch(async (error) => {
    console.error(error);
    await zendesk.close();
    app.exit(1);
  });
