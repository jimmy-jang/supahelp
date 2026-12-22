// Packaged Autopilot smoke (macOS). The whole packaged app runs with a temporary
// profile, a stubbed Zendesk and a controlled model. Package first with the
// Autopilot switch and the stub's public client ID, then run it:
//   SUPAHELP_AUTO_RUN=1 SUPAHELP_ZENDESK_CLIENT_ID=public-client \
//     SUPAHELP_OUTLOOK_CLIENT_ID=fixture-outlook-desktop npm run package
//   npm run test:auto-run:e2e
// That build is for this test only: package again before using it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { app, BrowserWindow, dialog, nativeTheme } from 'electron';

const require = createRequire(import.meta.url);
process.env.SUPAHELP_DISABLE_SUBSCRIPTIONS = '1';
process.env.SUPAHELP_OUTLOOK_CLIENT_ID = 'fixture-outlook-desktop';

// Never the user's profile: this branch migrates the case database.
const profile = realpathSync(mkdtempSync(join(tmpdir(), 'supahelp-auto-run-')));
app.setPath('userData', profile);
const installed = join(app.getPath('appData'), 'Supahelp');
const assertIsolated = () => {
  assert.equal(app.getPath('userData'), profile);
  assert.ok(profile.startsWith(realpathSync(tmpdir()) + sep));
  assert.ok(!`${profile}${sep}`.startsWith(`${installed}${sep}`));
};
assertIsolated();

const root = resolve(import.meta.dirname, '../..');
require('../support/skip-quick-tour.cjs')(profile);
writeFileSync(
  join(profile, 'models.json'),
  JSON.stringify({
    selected: { provider: 'chatgpt', model: 'fixture-model' },
  }),
);
const codex = join(root, 'tests/support/case-codex.mjs');
chmodSync(codex, 0o700);

const { zendeskFixture } = await import('../support/zendesk-server.mjs');
const zendesk = await zendeskFixture();
const openedTickets = [];
const openedProfiles = [];
const outlookConsents = [];
// Before the app code: the only remote host it can reach is the stub.
const guard = require('../support/offline-guard.cjs')({
  codex,
  origins: { 'https://acme.zendesk.com': zendesk.origin },
  openExternal: async (url) => {
    const address = new URL(url);
    if (address.hostname === 'login.microsoftonline.com') {
      outlookConsents.push(address);
      return;
    }
    if (url.startsWith('https://acme.zendesk.com/agent/users/')) {
      openedProfiles.push(url);
      return;
    }
    if (url.startsWith('https://acme.zendesk.com/agent/tickets/')) {
      openedTickets.push(url);
      return;
    }
    assert.ok(
      url.startsWith('https://acme.zendesk.com/oauth/authorizations/new?'),
    );
    await zendesk.authorize(url);
  },
});
const guardedFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    url.hostname === 'login.microsoftonline.com' &&
    url.pathname.endsWith('/token')
  )
    return Response.json({
      access_token: 'outlook-fixture-token',
      scope: outlookConsents.at(-1).searchParams.get('scope'),
    });
  if (url.origin === 'https://graph.microsoft.com') {
    if (url.pathname === '/v1.0/me')
      return Response.json({
        id: 'fixture-user',
        mail: 'support@example.test',
      });
    if (url.pathname === '/v1.0/me/mailFolders/inbox')
      return Response.json({ id: 'inbox-fixture' });
    if (url.pathname === '/v1.0/me/mailFolders')
      return Response.json({
        value: [{ id: 'inbox-fixture', displayName: 'Support inbox' }],
      });
  }
  return guardedFetch(input, init);
};
// Intake polls Zendesk every 60 s; this smoke does not wait that long.
const timeout = globalThis.setTimeout;
globalThis.setTimeout = (run, ms, ...rest) =>
  timeout(run, ms === 60_000 ? 500 : ms, ...rest);

let failures = 0;
app.on('web-contents-created', (_event, contents) => {
  contents.on('preload-error', () => failures++);
  contents.on('render-process-gone', () => failures++);
});
const deadline = timeout(() => {
  console.error('Autopilot smoke timed out');
  app.exit(1);
}, 150_000);
app.on('quit', () => {
  clearTimeout(deadline);
  rmSync(profile, { recursive: true, force: true, maxRetries: 2 });
});

const entry = join(
  process.env.SUPAHELP_TEST_PACKAGE_DIR ?? join(root, 'out'),
  `Supahelp-darwin-${process.arch}/Supahelp.app/Contents/Resources/app.asar/.vite/build/main.cjs`,
);
assert.ok(existsSync(entry), 'package the app first');
require(entry);

const waitFor = async (run, label) => {
  for (let i = 0; i < 200; i++) {
    const result = await run();
    if (result) return result;
    await new Promise((done) => timeout(done, 50));
  }
  throw Error(`Timed out waiting for ${label}`);
};

app
  .whenReady()
  .then(async () => {
    const window = await waitFor(
      () => BrowserWindow.getAllWindows()[0],
      'window',
    );
    const evaluate = (code) => window.webContents.executeJavaScript(code);
    const see = (code, label = code) =>
      waitFor(() => evaluate(code).catch(() => false), label);
    const press = async (selector) => {
      await see(`!!(${selector}) && !(${selector}).disabled`, selector);
      await evaluate(`(${selector}).click()`);
    };
    const button = (text, scope = 'document') =>
      `[...${scope}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
    const labelled = (label) =>
      `document.querySelector('button[aria-label=${JSON.stringify(label)}]')`;
    const rail = (name) =>
      press(
        `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find((b) => b.textContent.startsWith(${JSON.stringify(name)}))`,
      );
    const settings = '[data-settings-scroll]';
    const heading = (text) =>
      see(
        `document.querySelector('${settings} h1')?.textContent === ${JSON.stringify(text)}`,
        `${text} page`,
      );
    const openSettings = async (name) => {
      await rail('Settings');
      await press(button(name));
      await heading(name);
    };
    const section = (label) =>
      `document.querySelector('section[aria-label=${JSON.stringify(label)}]')?.textContent ?? ''`;
    const shot = async (name) => {
      for (const theme of ['light', 'dark']) {
        nativeTheme.themeSource = theme;
        await new Promise((done) => timeout(done, 150));
        writeFileSync(
          join(tmpdir(), `supahelp-auto-run-${name}-${theme}.png`),
          (await window.webContents.capturePage()).toPNG(),
        );
      }
    };
    const call = async (expression) => {
      const reply = await evaluate(expression);
      assert.equal(reply.ok, true, `${expression}: ${reply.error}`);
      return reply.value;
    };
    const autoRun = () => call('window.supahelp.getAutoRun()');
    const cases = async () =>
      (
        await call(
          'window.supahelp.getAccount().then((r) => window.supahelp.getCases(r.value.context))',
        )
      ).cases;
    const caseTitled = async (title) =>
      (await cases()).find((c) => c.title === title);

    await see(
      '!!window.supahelp && !!document.querySelector("textarea[data-composer]")',
      'the New chat composer',
    );
    assert.ok(window.webContents.getURL().startsWith('file:'));
    assert.equal(
      (await autoRun()).available,
      true,
      'package with SUPAHELP_AUTO_RUN=1',
    );
    await call(
      "window.supahelp.setProviderApiKey('chatgpt', 'controlled-fixture-api-key-only')",
    );
    const project = join(profile, 'project-smoke');
    mkdirSync(project);
    const projectFile = join(project, 'notes.txt');
    writeFileSync(projectFile, 'project smoke marker\n');
    const openDialog = dialog.showOpenDialog;
    try {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [project],
      });
      await press(button('Project'));
      await press(button('Use an existing folder'));
      await see(`!!(${button('project-smoke')})`);
    } finally {
      dialog.showOpenDialog = openDialog;
    }
    const sendProjectPrompt = async (text) => {
      await evaluate(
        `document.querySelector('textarea[data-composer]').focus()`,
      );
      await window.webContents.insertText(text);
      await press(labelled('Send'));
      await see(
        `!!(${button('Approve change')})`,
        'project file approval',
      ).catch(async (error) => {
        throw Error(
          `${error.message}: ${await evaluate('document.querySelector("main").innerText')}`,
        );
      });
      assert.equal(readFileSync(projectFile, 'utf8'), 'project smoke marker\n');
    };
    await sendProjectPrompt('PROJECT_SMOKE decline');
    await press(button('Decline'));
    await see(
      `document.body.textContent.includes('Controlled project result: declined')`,
    );
    assert.equal(readFileSync(projectFile, 'utf8'), 'project smoke marker\n');
    await sendProjectPrompt('PROJECT_SMOKE approve');
    await press(button('Approve change'));
    await see(
      `document.body.textContent.includes('Controlled project result: edited')`,
    );
    assert.equal(readFileSync(projectFile, 'utf8'), 'approved project edit\n');
    // Connect from Autopilot, then choose a view in the resumed source setup.
    const sourceTool = (name) =>
      `[...document.querySelectorAll('${settings} button')].find((b) => [...b.querySelectorAll('span')].some((s) => s.textContent === ${JSON.stringify(name)}))`;
    await openSettings('Autopilot');
    await press(button('Add source'));
    await heading('Add source');
    await press(sourceTool('Zendesk'));
    await heading('Add connection');
    await press('document.querySelector(\'button[data-tool="zendesk"]\')');
    const workspace = 'input[aria-label="Zendesk workspace"]';
    await see(`!!document.querySelector(${JSON.stringify(workspace)})`);
    await evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(workspace)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'acme');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      const access = document.querySelector('select[aria-label="Zendesk access"]');
      access.value = 'Read + changes';
      access.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await press(button('Connect Zendesk'));
    await see(
      'window.supahelp.getZendesk().then((r) => r.value?.state === "connected")',
      'Zendesk connected',
    );
    const connected = await call('window.supahelp.getZendesk()');
    assert.equal(connected.state, 'connected', connected.message);
    assert.ok(connected.scopes.includes('ticket_views:read'));
    assert.equal(connected.access, 'write');
    const viewOption = `[...document.querySelectorAll('${settings} label')].find((l) => l.textContent.includes('Escalations'))?.querySelector('input')`;
    await see(`!!(${viewOption})`, 'Zendesk view picker after connection');
    assert.deepEqual((await autoRun()).settings.sources, []);
    await press(button('Add source'));
    await heading('Add source');
    await press(sourceTool('Zendesk'));
    await press(viewOption);
    await press(button('Add 1 view'));
    await heading('Autopilot');
    assert.deepEqual((await autoRun()).settings.sources, [
      { kind: 'zendesk-view', site: 'acme', id: 11, name: 'Escalations' },
    ]);
    await shot('sources');

    // An existing connection keeps the catalog behind Add connection.
    for (const [id, name] of [
      ['slack', 'Slack'],
      ['gmail', 'Gmail'],
      ['outlook', 'Outlook'],
    ]) {
      await openSettings('Autopilot');
      await press(button('Add source'));
      await heading('Add source');
      await press(sourceTool(name));
      await heading('Add connection');
      await see(
        `document.querySelector('input[aria-label="Search connections"]')?.value === ${JSON.stringify(name)} && !!document.querySelector('button[data-tool="${id}"]')`,
        `${name} in Add connection`,
      );
      await press(button('Back to Add source'));
      await heading('Add source');
      await press(button('Done'));
      await heading('Autopilot');
    }

    await openSettings('Connections');
    await press(button('Add connection'));
    await heading('Add connection');
    await press(button('Done'));
    await heading('Connections');

    // Catalog connections also resume setup, including after canceled sign-in.
    await openSettings('Autopilot');
    await press(button('Add source'));
    await press(sourceTool('Outlook'));
    await heading('Add connection');
    await press('document.querySelector(\'button[data-tool="outlook"]\')');
    await press(button('Sign in with Microsoft'));
    await waitFor(() => outlookConsents.length === 1, 'first Outlook sign-in');
    await press(button('Cancel sign-in'));
    await press(button('Sign in with Microsoft'));
    await waitFor(() => outlookConsents.length === 2, 'second Outlook sign-in');
    const consent = outlookConsents.at(-1);
    const callback = new URL(consent.searchParams.get('redirect_uri'));
    assert.ok(['localhost', '127.0.0.1'].includes(callback.hostname));
    callback.searchParams.set('state', consent.searchParams.get('state'));
    callback.searchParams.set('code', 'outlook-fixture-code');
    const callbackReply = await guardedFetch(callback);
    assert.equal(callbackReply.status, 200);
    await callbackReply.text();
    await see(
      `[...document.querySelectorAll('${settings} label')].some((label) => label.textContent.includes('Support inbox') && label.querySelector('input[type="checkbox"]'))`,
      'Outlook folder picker after connection',
    );
    assert.equal((await autoRun()).settings.sources.length, 1);
    await press(button('Cancel'));
    await heading('Add source');

    // The first read only records what the view already holds; a second read
    // means the first is stored. Then two tickets arrive.
    const reads = () =>
      zendesk.requests.filter((r) => r.path.endsWith('/views/11/tickets.json'))
        .length;
    const before = reads();
    await waitFor(() => reads() >= before + 2, 'intake to read the view');
    const arrived = new Date().toISOString();
    for (const [id, subject] of [
      [124, 'Refund for double charge'],
      [125, 'Password reset loop'],
      [126, 'Closed before investigation'],
    ])
      zendesk.queued.push({
        id,
        subject,
        description: `${subject}: please help.`,
        status: 'open',
        created_at: new Date(
          Date.parse(arrived) - (126 - id) * 1000,
        ).toISOString(),
        updated_at: arrived,
        requester_id: 456,
      });
    await waitFor(
      async () =>
        (await cases()).filter((c) => c.fromSource && c.status === 'new')
          .length === 3,
      'three New cases',
    );

    // Both entry points show setup while the configured model is disconnected.
    const savedSettings = (await autoRun()).settings;
    await call(
      `window.supahelp.saveAutoRun(${JSON.stringify({
        ...savedSettings,
        model: { provider: 'claude', model: 'sonnet' },
      })})`,
    );
    await openSettings('Models');
    await call("window.supahelp.disconnectProvider('chatgpt')");
    assert.equal((await autoRun()).modelReady, false);
    await rail('Cases');
    const connectModel = button('Connect AI model');
    const newCases = 'document.querySelector(\'section[aria-label="New"]\')';
    await see(
      `!!(${connectModel}) && !(${labelled('Run Refund for double charge')}) &&
        ${newCases}?.textContent.includes('Fixture Requester · please help.')`,
    );
    assert.match(
      await evaluate(`(${newCases}).textContent`),
      /Closed before investigation.*Password reset loop.*Refund for double charge/s,
    );
    assert.equal(
      await evaluate(
        `(${newCases}).contains(${connectModel}) || (${newCases}).textContent.includes('Customer ·')`,
      ),
      false,
    );
    assert.equal(
      await evaluate(`!!(${labelled('Dismiss Refund for double charge')})`),
      false,
    );
    await press(connectModel);
    await heading('Models');
    await press(labelled('Back (Esc)'));
    await press(button('Refund for double charge'));
    const newCard = `document.querySelector('section[aria-label="Nobody has run this yet"]')`;
    const casePanel = `document.querySelector('aside[aria-label^="Case #"]')`;
    const caseProperties = `${casePanel}?.querySelector('[aria-label="Case properties"]')`;
    const stand = `${casePanel}?.querySelector('[aria-label="Where it stands"]')`;
    await see(
      `${caseProperties}?.textContent.includes('New') && ${stand}?.textContent.includes('Request received from Zendesk.')`,
      'hand-off brief with intake context on an unrun case',
    );
    assert.equal(
      await evaluate(
        `${casePanel}.querySelector('#case-sec-problem').textContent.includes('Refund for double charge: please help.')`,
      ),
      true,
    );
    assert.equal(
      (await caseTitled('Refund for double charge')).runStartedAt,
      undefined,
    );
    await see(
      `!!(${newCard}) && !!(${button('Connect AI model', newCard)}) && !(${button('Run', newCard)})`,
    );
    await press(button('Connect AI model', newCard));
    await heading('Models');
    assert.equal((await caseTitled('Refund for double charge')).status, 'new');
    await press(labelled('Back (Esc)'));
    await see(`!!(${newCard}) && !!(${button('Connect AI model', newCard)})`);
    // Provider setup can finish after the person has already returned.
    await call(
      "window.supahelp.setProviderApiKey('chatgpt', 'controlled-fixture-api-key-only')",
    );
    await see(`!!(${newCard}) && !!(${button('Run', newCard)})`);
    const connectedRun = await autoRun();
    assert.equal(connectedRun.settings.model.provider, 'claude');
    assert.equal(connectedRun.modelReady, true);
    assert.equal('model' in connectedRun, false);

    await openSettings('Models');
    await see(
      `!!document.querySelector('select[aria-label="Default ChatGPT model"]')`,
    );
    await openSettings('Autopilot');
    const autoRunPicker = `document.querySelector('select[aria-label="Model for Autopilot"]')`;
    await see(`!!(${autoRunPicker})`);
    assert.equal(await evaluate(`(${autoRunPicker}).value`), 'sonnet');
    assert.equal(
      await evaluate(
        'document.body.textContent.includes("while the default provider is disconnected")',
      ),
      false,
    );

    // A custom REST API on this machine is the catalog destination the run
    // prepares a change for. Each PATCH it receives is a real write.
    const apiWrites = [];
    const api = createServer(async (request, response) => {
      assert.equal(request.headers.authorization, 'Bearer fixture-api-secret');
      response.setHeader('Content-Type', 'application/json');
      if (request.method === 'PATCH') {
        let text = '';
        for await (const chunk of request) text += chunk;
        apiWrites.push(JSON.parse(text));
      }
      response.end(
        JSON.stringify({
          id: 'customer-1',
          status: apiWrites.at(-1)?.status ?? 'open',
        }),
      );
    });
    await new Promise((done) => api.listen(0, '127.0.0.1', done));
    app.on('quit', () => api.close());
    await openSettings('Connections');
    await press(button('Add connection'));
    await heading('Add connection');
    await press('document.querySelector(\'button[data-tool="custom-api"]\')');
    const field = (tag, label) =>
      `document.querySelector('${tag}[aria-label=${JSON.stringify(label)}]')`;
    const fill = (tag, label, value) =>
      evaluate(`(() => {
        const el = ${field(tag, label)};
        const type = { input: HTMLInputElement, select: HTMLSelectElement, textarea: HTMLTextAreaElement }[${JSON.stringify(tag)}];
        Object.getOwnPropertyDescriptor(type.prototype, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event(${JSON.stringify(tag === 'select' ? 'change' : 'input')}, { bubbles: true }));
      })()`);
    await see(`!!(${field('select', 'Credential type')})`, 'custom API form');
    await fill('select', 'Credential type', 'Bearer token');
    await fill('select', 'How to describe the API', 'Add endpoints by hand');
    await see(`!!(${field('textarea', 'Operations JSON')})`, 'operations');
    await fill('input', 'Name', 'Your REST API');
    await fill(
      'input',
      'API base address',
      `http://127.0.0.1:${api.address().port}`,
    );
    await fill('input', 'Token', 'fixture-api-secret');
    const record = {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    };
    await fill(
      'textarea',
      'Operations JSON',
      JSON.stringify([
        {
          name: 'read_record',
          description: 'Read a customer record',
          method: 'GET',
          path: '/records/{id}',
          inputSchema: record,
          readOnly: true,
        },
        {
          name: 'change_record',
          description: 'Change the reviewed customer status',
          method: 'PATCH',
          path: '/records/{id}',
          inputSchema: {
            ...record,
            properties: { ...record.properties, status: { type: 'string' } },
            required: ['id', 'status'],
          },
          readOnly: false,
        },
      ]),
    );
    await fill('select', 'Your REST API access', 'Read + changes');
    await press(button('Connect Your REST API'));
    await see(
      `document.body.textContent.includes('Disconnect Your REST API')`,
      'custom API connected',
    );

    // Open Cases and run one New case to Handed off.
    await rail('Cases');
    await see(`(${section('New')}).includes('Refund for double charge')`);
    await see(
      `document.querySelector('aside[aria-label="Filter by status"]').textContent.includes('Escalations')`,
    );
    await shot('cases-new');
    await press(labelled('Run Refund for double charge'));
    const renamedTitle = 'Refund request for duplicate charge';
    await waitFor(
      async () => (await caseTitled(renamedTitle))?.status === 'handoff',
      'the run to hand off with its new title',
    );
    const { handoff, ticket } = await caseTitled(renamedTitle);
    assert.equal(ticket, 'ZD #124');
    assert.equal(handoff.next, 'Reply to the customer with the refund status.');
    // The controlled model tried add_internal_note first: refused by the gate,
    // with no approval card (no pending action or receipt).
    assert.deepEqual(handoff.notDone, [
      'Autopilot can only read. Note this for the person in the hand-off.',
    ]);
    assert.deepEqual((await call('window.supahelp.getZendesk()')).actions, []);
    assert.equal(
      await evaluate(
        `[...document.querySelectorAll('button')].some((b) => b.textContent.trim().startsWith('Approve'))`,
      ),
      false,
    );
    assert.equal(handoff.stoppedReason, undefined, 'the run was not stopped');
    await see(
      `(${section('Handed off')}).includes(${JSON.stringify(renamedTitle)})`,
    );
    assert.ok(guard.spawned.length > 0, 'the controlled model ran');

    // Signed out, the owner is the OS user.
    await see(`(${section('Handed off')}).includes('Fixture Person')`);
    await press(button(renamedTitle));
    await see(
      `${caseProperties}?.textContent.includes('Handed off') && ${stand}?.textContent.includes(${JSON.stringify(handoff.notDone[0])})`,
      'the same brief with the completed run’s hand-off notes',
    );
    assert.equal(
      await evaluate(
        `${stand}.textContent.includes('Request received from Zendesk.')`,
      ),
      false,
    );

    // The run's plan and decision in the case chat.
    const { decision } = handoff;
    assert.equal(
      decision.options[0].id,
      'ask',
      'options stored in input order',
    );
    assert.equal(decision.options.find((o) => o.recommended).id, 'change');
    assert.equal(decision.outcome, undefined);
    assert.deepEqual(apiWrites, [], 'the run only prepared the change');
    const decisionCard = `document.getElementById(${JSON.stringify(`decision-${decision.id}`)})`;
    const plan = `document.querySelector('section[aria-label="Investigation plan"]')`;
    // The decision card is the one place to act on its draft.
    const draftCard = `[...document.querySelectorAll('h2')].some((h) => h.textContent === 'Change Record draft')`;
    await see(`!!(${decisionCard}) && !!(${plan})`, 'plan and decision');
    await see(
      `[...document.querySelectorAll('main dt')].some((dt) => dt.textContent === 'Recommended' && dt.nextElementSibling.textContent === 'Mark the record refunded')`,
      'hand-off Recommended row',
    );
    assert.equal(await evaluate(draftCard), false, 'no separate draft card');
    await press(button('Review decision'));
    await see(
      `document.activeElement === (${decisionCard})`,
      'Review decision focuses the decision',
    );
    const planText = await evaluate(`(${plan}).textContent`);
    for (const text of [
      'Find out whether the customer was charged twice',
      'Read the ticket',
      'Skipped: Stripe is not connected.',
    ])
      assert.ok(planText.includes(text), `plan shows ${text}`);
    assert.equal(planText.includes('What Supa checked'), false);
    const decisionText = await evaluate(`(${decisionCard}).textContent`);
    for (const text of [
      'The customer reports a double charge for one order',
      'Billing · medium confidence',
      'Not checked',
      'Charges in Stripe',
      'Recommended',
      'Prepared action',
      'refunded',
    ])
      assert.ok(decisionText.includes(text), `decision shows ${text}`);
    assert.equal(
      await evaluate(
        `(() => {
          const radios = [...(${decisionCard}).querySelectorAll('input[type="radio"]')];
          return radios[0].checked && radios[0].closest('label').textContent.includes('Mark the record refunded');
        })()`,
      ),
      true,
      'the recommended option is preselected and listed first',
    );
    assert.equal(
      await evaluate(`!!(${button('Ask about this', decisionCard)})`),
      false,
      'decision card omits Ask about this',
    );
    // Decline needs a reason; Cancel keeps the decision open.
    await press(button('Decline', decisionCard));
    await see(`!!(${decisionCard}).querySelector('textarea')`, 'reason field');
    await press(button('Decline', decisionCard));
    await see(
      `(${decisionCard}).querySelector('[role="alert"]')?.textContent === 'Write why you are declining.' && (${decisionCard}).querySelector('textarea').getAttribute('aria-invalid') === 'true'`,
      'the required reason error',
    );
    await press(button('Cancel', decisionCard));
    // At the minimum width the case panel would cover the chat; close it.
    await press(`${casePanel}?.querySelector('button[aria-label="Close"]')`);
    const [width, height] = window.getSize();
    window.setSize(960, height);
    await press(button('Review decision'));
    await shot('decision');
    // Confirm opens the existing approval card; nothing is written until Approve.
    await press(button('Review action', decisionCard));
    const approval = `document.activeElement?.closest('[data-connection-action-id]')`;
    await see(
      `!!(${approval}) && !!(${button('Approve Your REST API action', approval)})`,
      'Confirm focuses the existing approval card',
    );
    await see(
      `(${decisionCard}).querySelector('[role="status"]')?.textContent === 'Confirmed: Mark the record refunded'`,
      'the confirmed status',
    );
    assert.deepEqual(apiWrites, [], 'nothing is written before approval');
    assert.equal(await evaluate(draftCard), false, 'still one place to act');
    await shot('approval');
    await press(button('Approve Your REST API action'));
    await waitFor(() => apiWrites.length === 1, 'the approved write');
    // Had to dig is enabled once the approval is answered.
    await press(
      `[...(${decisionCard}).querySelectorAll('label')].find((l) => l.textContent.trim() === 'Had to dig').querySelector('input')`,
    );
    await waitFor(
      async () =>
        (await caseTitled(renamedTitle)).handoff.decision.outcome?.hadToDig,
      'Had to dig on the case',
    );
    assert.deepEqual(
      (({ kind, optionId, hadToDig }) => ({ kind, optionId, hadToDig }))(
        (await caseTitled(renamedTitle)).handoff.decision.outcome,
      ),
      { kind: 'accepted', optionId: 'change', hadToDig: true },
    );
    assert.equal(apiWrites.length, 1, 'exactly one write');
    assert.equal(apiWrites[0].status, 'refunded');
    assert.equal(await evaluate(draftCard), false, 'no draft card after it');
    await shot('decision-confirmed');
    window.setSize(width, height);
    await rail('Cases');

    // Dismiss is an explicit action inside the case.
    assert.equal(
      await evaluate(`!!(${labelled('Dismiss Password reset loop')})`),
      false,
    );
    await press(button('Password reset loop'));
    await press(button('Dismiss', newCard));
    await waitFor(
      async () =>
        (await caseTitled('Password reset loop')).status === 'dismissed',
      'the dismissal',
    );
    await see(
      `!!(${labelled('Run Closed before investigation')}) && !document.querySelector('main').textContent.includes('Password reset loop')`,
    );
    await shot('cases-handoff');

    // Stop before the chat exists, then open the case for human review.
    zendesk.queued.find((ticket) => ticket.id === 126).status = 'closed';
    await press(labelled('Run Closed before investigation'));
    await waitFor(async () => {
      const record = await caseTitled('Closed before investigation');
      return (
        record?.status === 'handoff' &&
        record.handoff?.stoppedReason === 'closed'
      );
    }, 'closed ticket handed off');
    await see(
      `(${section('Handed off')}).includes('Closed before investigation')`,
    );
    const importedCase = await caseTitled('Closed before investigation');
    const directory = await call(
      'window.supahelp.getAccount().then((r) => window.supahelp.getCustomers(r.value.context))',
    );
    const savedRequester = directory.customers.find(
      (customer) => customer.name === 'Fixture Requester',
    );
    assert.ok(
      savedRequester,
      'intake saves the requester in the customer directory',
    );
    assert.deepEqual(
      directory.links.find((link) => link.caseId === importedCase.id),
      { caseId: importedCase.id, customerId: savedRequester.id },
    );
    await press(button('Closed before investigation'));
    await see(
      `document.querySelector('section[aria-label="Stopped early: Closed in Zendesk"] > div:nth-child(2) > span')?.innerText === 'Handed off'`,
    );
    await see(
      `document.querySelector('button[title="Look up status"]')?.innerText === 'Handed off'`,
    );
    await see('!!document.querySelector("main textarea:not([disabled])")');
    const customerField = `document.querySelector('button[title="Look up customer"]')`;
    await see(
      `${customerField}?.textContent.trim() === 'Fixture Requester'`,
      'Zendesk requester in the Customer field',
    );
    assert.equal(
      await evaluate(
        `[...${casePanel}.querySelectorAll('#case-sec-problem span')].some((span) =>
          ['Customer', 'Protected result'].includes(span.textContent.trim())
        )`,
      ),
      false,
      'the original request has no duplicate customer label or protection badge',
    );
    const properties =
      'document.querySelector(\'[aria-label="Case properties"]\')';
    assert.equal(
      await evaluate(
        `(${properties}).textContent.includes('Zendesk requester')`,
      ),
      false,
    );
    await see(
      `document.querySelector('button[title="Look up ticket"]')?.textContent.trim() === 'ZD #126'`,
      'the ticket reference appears in the header',
    );
    assert.ok(
      await evaluate(`(() => {
        const fields = [...(${properties}).querySelectorAll('button[title^="Look up"]')];
        const centers = fields.map((field) => {
          const { top, height } = field.getBoundingClientRect();
          return top + height / 2;
        });
        return fields.length === 3 && Math.max(...centers) - Math.min(...centers) < 1;
      })()`),
      'status, customer and ticket share a line in the case panel',
    );
    await shot('case-header');
    await press(labelled('Open requester in Zendesk'));
    await waitFor(() => openedProfiles.length, 'Zendesk requester to open');
    assert.deepEqual(openedProfiles, [
      'https://acme.zendesk.com/agent/users/456',
    ]);
    assert.equal(
      (await caseTitled('Closed before investigation')).customer.confirmed,
      false,
    );
    await press(customerField);
    const search = ':popover-open input[aria-label="Search customer"]';
    await evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(search)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Manual Customer');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await press(button('Create customer'));
    await press(button('Create and link'));
    await see(
      `${customerField}?.textContent.trim() === 'Manual Customer'`,
      'a manually linked customer takes precedence',
    );
    const ticketLookup =
      'document.querySelector(\'button[title="Look up ticket"]\')';
    await press(ticketLookup);
    await see(
      '!!document.querySelector(\':popover-open input[aria-label="Search ticket"]\')',
    );
    assert.deepEqual(openedTickets, []);
    await press(ticketLookup);
    await press(labelled('Open Zendesk ticket #126'));
    await waitFor(() => openedTickets.length, 'Zendesk ticket to open');
    assert.deepEqual(openedTickets, [
      'https://acme.zendesk.com/agent/tickets/126',
    ]);
    assert.equal(
      await evaluate(
        '!!document.querySelector(\':popover-open input[aria-label="Search ticket"]\')',
      ),
      false,
    );
    const renameCase = labelled('Rename case title');
    await press(renameCase);
    await evaluate(`(() => {
      const field = document.querySelector('input[aria-label="Case title"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
        field,
        'Customer cannot access their account after resetting their password and completing two-factor authentication',
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await press(labelled('Save case title'));
    await see(
      `(() => {
        const title = (${renameCase})?.firstElementChild;
        return title?.textContent.startsWith('Customer cannot access') &&
          title.getBoundingClientRect().height > parseFloat(getComputedStyle(title).lineHeight);
      })()`,
      'the long case title wraps onto multiple lines',
    );
    await shot('stopped-early-handoff');

    // A Slack channel shows with "#" in the Cases sidebar (no Slack connection,
    // so intake reads nothing from it).
    const { settings: saved } = await autoRun();
    await call(
      `window.supahelp.saveAutoRun(${JSON.stringify({
        ...saved,
        sources: [
          ...saved.sources,
          {
            kind: 'slack-channel',
            team: 'T00000001',
            id: 'C00000001',
            name: 'support',
          },
        ],
      })})`,
    );
    await rail('Insights');
    await see(
      `document.querySelector('nav[aria-label="Workspace"] button[aria-current="page"]')?.textContent.trim() === 'Insights' && document.querySelector('main').textContent.includes('Median time to hand off')`,
    );
    assert.notEqual(
      await evaluate(
        `[...document.querySelectorAll('main dt')].find((d) => d.textContent === 'Median time to hand off').nextElementSibling.textContent`,
      ),
      '—',
      'Insights counts the hand-off',
    );
    await shot('insights');
    await rail('Cases');
    await see(
      `document.querySelector('aside[aria-label="Filter by status"]').textContent.includes('#support')`,
    );

    await openSettings('General');
    await see(
      `document.body.textContent.includes('Autopilot keeps going until Supahelp quits.')`,
    );

    // Remove the source from its tool page.
    await openSettings('Autopilot');
    await press(
      `[...document.querySelectorAll('${settings} button')].find((b) => b.textContent.includes('Escalations'))`,
    );
    await press(labelled('Remove Escalations'));
    await waitFor(
      async () =>
        !(await autoRun()).settings.sources.some(
          (s) => s.kind === 'zendesk-view',
        ),
      'the view to be removed',
    );
    await press(button('Autopilot', `document.querySelector('${settings}')`));
    await heading('Autopilot');
    await see(
      `!document.querySelector('${settings}').textContent.includes('Escalations')`,
    );

    // Read-only throughout, nothing but the stub, and no file of the installed
    // app's profile open.
    assert.deepEqual(
      zendesk.requests
        .filter(
          (r) =>
            r.method !== 'GET' &&
            !(r.method === 'POST' && r.path === '/oauth/tokens'),
        )
        .map((r) => `${r.method} ${r.path}`),
      [],
    );
    assert.deepEqual(
      guard.blocked.filter((item) => !/^spawn .*claude$/.test(item)),
      [],
    );
    const open = execFileSync('/usr/sbin/lsof', [
      '-p',
      String(process.pid),
      '-Fn',
    ]).toString();
    assert.ok(
      open.includes(join(profile, 'personal')),
      'lsof sees the profile',
    );
    assert.ok(!open.includes(`${installed}${sep}`));
    assertIsolated();
    assert.equal(failures, 0);
    app.once('quit', () => {
      console.log(
        `Autopilot packaged smoke passed on darwin/${process.arch}: intake, normal and early handoffs, plan and decision, human review, Dismiss, Cases, Insights, add and remove source.`,
      );
    });
    app.quit();
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
