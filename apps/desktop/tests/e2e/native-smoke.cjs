// Run in Electron after packaging; never sends a model request.
process.env.SUPAHELP_DISABLE_SUBSCRIPTIONS = '1';
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { pathToFileURL } = require('node:url');
const {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, dialog, nativeTheme } = require('electron');

const root = path.resolve(__dirname, '../..');
const profile = mkdtempSync(path.join(tmpdir(), 'supahelp-smoke-'));
app.setPath('userData', profile);
require('../support/skip-quick-tour.cjs')(profile);
// Before the app code: no installed Codex or Claude, no network, no browser.
const guard = require('../support/offline-guard.cjs')({
  codex: path.join(__dirname, '../support/case-codex.mjs'),
});
const development = process.env.SUPAHELP_SMOKE_MODE === 'development';
const individual = process.env.SUPAHELP_SMOKE_INDIVIDUAL_BILLING === '1';
const requireSignIn = process.env.SUPAHELP_SMOKE_REQUIRE_SIGN_IN === '1';
if (requireSignIn) Object.defineProperty(app, 'isPackaged', { value: true });
const personalExportPath = path.join(profile, 'personal-export.json');
if (individual)
  dialog.showSaveDialog = async () => ({
    canceled: false,
    filePath: personalExportPath,
  });
const entry = development
  ? path.join(root, '.vite/build/main.cjs')
  : path.resolve(
      root,
      process.env.SUPAHELP_SMOKE_PACKAGE_DIR || 'out',
      `Supahelp-${process.platform}-${process.arch}`,
      process.platform === 'darwin'
        ? 'Supahelp.app/Contents/Resources'
        : 'resources',
      'app.asar/.vite/build/main.cjs',
    );
let failures = 0;
app.on('web-contents-created', (_event, contents) => {
  contents.on('preload-error', () => failures++);
  contents.on('render-process-gone', () => failures++);
});
const timer = setTimeout(() => {
  console.error('Native smoke timed out');
  app.exit(1);
}, 60000);
app.on('quit', () => {
  clearTimeout(timer);
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 2 });
  } catch (error) {
    // Windows can still hold a temporary profile file while Electron exits.
    if (
      process.platform !== 'win32' ||
      !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)
    )
      throw error;
  }
});

// Regression: the SDK's import.meta.url must remain usable in the CJS bundle.
const sdkChunk = readFileSync(entry, 'utf8').match(/sdk-[\w-]+\.cjs/)?.[0];
assert.ok(sdkChunk, 'main references its bundled SDK chunk');
assert.equal(
  typeof require(path.join(path.dirname(entry), sdkChunk)).query,
  'function',
);
const loaded = (async () => {
  const fixture = new DatabaseSync(':memory:');
  try {
    fixture.exec('CREATE VIRTUAL TABLE probe USING fts5(title)');
  } finally {
    fixture.close();
  }
  const { CaseStore } = await import(
    pathToFileURL(path.join(root, 'src/main/features/cases/store.ts')).href
  );
  const directory = path.join(profile, 'personal', 'guest');
  mkdirSync(directory, { recursive: true });
  const store = new CaseStore(path.join(directory, 'cases.db'));
  store.ready = true;
  try {
    store.insertCase({
      id: 'case-panel-smoke',
      title: 'Investigating database timeout',
      workspaceId: 'personal',
      ownerId: 'local',
      ticket: '',
      chatId: 'case-panel-smoke',
      at: '2026-11-25',
    });
  } finally {
    store.close();
  }
  require(entry);
})();

async function waitFor(run) {
  for (let i = 0; i < 200; i++) {
    const result = await run();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error('Native smoke condition timed out');
}

app.whenReady().then(async () => {
  try {
    await loaded;
    const window = await waitFor(() => BrowserWindow.getAllWindows()[0]);
    const evaluate = (expression) =>
      window.webContents.executeJavaScript(expression);
    await waitFor(() => evaluate('!!window.supahelp').catch(() => false));
    assert.equal(await evaluate('typeof window.require'), 'undefined');
    assert.equal(await evaluate('typeof window.process'), 'undefined');
    const preferences = window.webContents.getLastWebPreferences();
    assert.equal(preferences.contextIsolation, true);
    assert.equal(preferences.sandbox, true);
    assert.equal(preferences.nodeIntegration, false);
    if (requireSignIn) {
      await waitFor(() =>
        evaluate(
          "document.querySelector('h1')?.textContent.trim() === 'Sign in to Supahelp'",
        ),
      );
      assert.equal(
        await evaluate('!!document.querySelector("textarea[data-composer]")'),
        false,
      );
      const access = await evaluate(
        '(async () => (await window.supahelp.getAccount()).value)()',
      );
      assert.equal(access.signInRequired, true);
      assert.equal(access.context.accountId, null);
      const read = await evaluate(`window.supahelp.getCaseMarkdown({
        caseId: 'case-panel-smoke', context: ${JSON.stringify(access.context)}
      })`);
      assert.equal(read.ok, false);
      assert.match(read.error, /Sign in to continue/);
      assert.equal(failures, 0);
      console.log('Native packaged sign-in smoke passed.');
      app.exit(0);
      return;
    }
    if (individual) {
      await waitFor(() =>
        evaluate("document.body.textContent.includes('Personal · Read-only')"),
      );
      const access = await evaluate(
        '(async () => (await window.supahelp.getAccount()).value)()',
      );
      assert.equal(access.individualBillingRequired, true);
      assert.equal(access.personalReadOnly, true);
      const markdown = await evaluate(`window.supahelp.getCaseMarkdown({
        caseId: 'case-panel-smoke', context: ${JSON.stringify(access.context)}
      })`);
      assert.ok(markdown.ok);
      assert.match(markdown.value, /Investigating database timeout/);
      const write = await evaluate(`window.supahelp.createCase({
        title: 'Must not be created', context: ${JSON.stringify(access.context)}
      })`);
      assert.equal(write.ok, false);
      assert.match(write.error, /Plan & billing/);
      await evaluate(`[...document.querySelectorAll('button')].find(
        button => button.textContent.includes('Personal · Read-only')).click()`);
      await waitFor(() =>
        evaluate("document.body.textContent.includes('US$9 per month')"),
      );
      const result = await evaluate('window.supahelp.exportPersonalWork()');
      assert.deepEqual(result, { ok: true, value: { saved: true } });
      const backup = JSON.parse(readFileSync(personalExportPath, 'utf8'));
      assert.ok(
        backup.cases.some((record) => record.id === 'case-panel-smoke'),
      );
      assert.equal(failures, 0);
      console.log(
        'Native Individual smoke passed: read-only home, saved case reading and export, main-process write guard, and Plan & billing.',
      );
      app.exit(0);
      return;
    }
    await waitFor(() =>
      evaluate('!!document.querySelector("textarea[data-composer]")'),
    );
    const rendererUrl = window.webContents.getURL();
    assert.ok(
      rendererUrl.startsWith(development ? 'http:' : 'file:'),
      `Unexpected renderer URL: ${rendererUrl}`,
    );
    const toolbar = 'header[aria-label="Window toolbar"]';
    const viewportOverflow = () =>
      evaluate(`(() => {
        const root = document.scrollingElement;
        return [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight];
      })()`);
    const bell = 'button[aria-label^="Notifications"]';
    const workspaceTrigger = 'button[title="Switch workspace"]';
    const accountTrigger = 'button[title="Account"]';
    const hideChatSidebar =
      'section[aria-label="Chats"] button[aria-label^="Hide sidebar"]';
    const showSidebar = 'button[aria-label^="Show sidebar"]';
    assert.ok(
      await evaluate(
        `!!document.querySelector('${hideChatSidebar}') &&
          !document.querySelector('nav[aria-label="Workspace"] button[aria-label*=" sidebar"]')`,
      ),
      'the collapse button is inside the chat sidebar',
    );
    assert.ok(
      await evaluate(`(() => {
        const bar = document.querySelector('${toolbar}');
        const workspace = bar.querySelector('${workspaceTrigger}');
        const account = bar.querySelector('${accountTrigger}');
        const bell = bar.querySelector('${bell}');
        return workspace?.textContent.includes('Personal') &&
          !bar.querySelector('img, button[aria-label*=" sidebar"]') &&
          workspace.getBoundingClientRect().right < bell.getBoundingClientRect().left &&
          bell.getBoundingClientRect().right <= account.getBoundingClientRect().left &&
          !document.querySelector('nav ${workspaceTrigger}, nav ${accountTrigger}');
      })()`),
      'workspace and account controls sit on opposite ends of the toolbar',
    );
    await evaluate(`document.querySelector('${workspaceTrigger}').click()`);
    await waitFor(() =>
      evaluate(
        `document.querySelector(':popover-open [aria-current="true"]')?.textContent.includes('Personal')`,
      ),
    );
    await evaluate(
      `document.querySelector(':popover-open [aria-current="true"]').click()`,
    );
    await waitFor(() => evaluate(`!document.querySelector(':popover-open')`));
    const rail = (name) =>
      evaluate(
        `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find((button) => button.textContent.startsWith(${JSON.stringify(name)})).click()`,
      );
    const bellPosition = () =>
      evaluate(`(() => {
        const bar = document.querySelector('${toolbar}');
        const buttons = document.querySelectorAll('${bell}');
        const rail = document.querySelector('nav[aria-label="Workspace"]');
        if (!bar || buttons.length !== 1 || !bar.contains(buttons[0])) return null;
        const overlay = navigator.windowControlsOverlay;
        const bounds = bar.getBoundingClientRect();
        const button = buttons[0].getBoundingClientRect();
        return {
          x: button.x,
          y: button.y,
          separated: bounds.top === 0 && bounds.left === 0 &&
            bounds.width === innerWidth && bounds.bottom <= rail.getBoundingClientRect().top,
          outsideCaption: navigator.platform.startsWith('Win')
            ? !!overlay?.visible && button.right <= overlay.getTitlebarAreaRect().right
            : true,
        };
      })()`);
    const homeBell = await bellPosition();
    assert.ok(homeBell?.separated, 'the shared title bar sits above the rail');
    assert.ok(
      homeBell.outsideCaption,
      'the bell leaves the native caption area clear',
    );
    await evaluate(`document.querySelector('${hideChatSidebar}').click()`);
    await waitFor(() =>
      evaluate(`!document.querySelector('section[aria-label="Chats"]')`),
    );
    assert.deepEqual(await bellPosition(), homeBell);
    await evaluate(`document.querySelector('${showSidebar}').click()`);
    for (const page of ['Cases', 'Insights', 'Settings', 'Home']) {
      await rail(page);
      await waitFor(() =>
        evaluate(
          `document.querySelector('nav[aria-label="Workspace"] button[aria-current="page"]')?.textContent.startsWith('${page}')`,
        ),
      );
      assert.deepEqual(
        await bellPosition(),
        homeBell,
        `bell position on ${page}`,
      );
      assert.deepEqual(await viewportOverflow(), [0, 0], `overflow on ${page}`);
      assert.doesNotMatch(
        await evaluate(`document.querySelector('${toolbar}').innerText`),
        /Supahelp|Home|Cases|Insights|Settings/,
        `toolbar contains controls only on ${page}`,
      );
      if (page === 'Cases') {
        const filters = 'aside[aria-label="Filter by status"]';
        const hideCaseSidebar = `${filters} button[aria-label^="Hide sidebar"]`;
        await waitFor(() =>
          evaluate(`!!document.querySelector('${hideCaseSidebar}')`),
        );
        await evaluate(`document.querySelector('${hideCaseSidebar}').click()`);
        await waitFor(() => evaluate(`!document.querySelector('${filters}')`));
        await evaluate(`document.querySelector('${showSidebar}').click()`);
        await waitFor(() =>
          evaluate(`!!document.querySelector('${hideCaseSidebar}')`),
        );
      }
      if (page === 'Settings') {
        const settingsNav = 'nav[aria-label="Settings"]';
        const hideSettingsSidebar = `${settingsNav} button[aria-label^="Hide sidebar"]`;
        assert.ok(
          await evaluate(`(() => {
            const nav = document.querySelector('${settingsNav}');
            const search = nav.querySelector('input[placeholder="Search settings"]');
            return search.closest('label').getBoundingClientRect().top -
              nav.getBoundingClientRect().top >= 8;
          })()`),
          'the Settings navigation has space above its search field',
        );
        assert.ok(
          await evaluate(`!!document.querySelector('${hideSettingsSidebar}')`),
          'the collapse button is inside the Settings navigation',
        );
        await evaluate(
          `document.querySelector('${hideSettingsSidebar}').click()`,
        );
        await waitFor(() =>
          evaluate(
            `!document.querySelector('${settingsNav}')?.checkVisibility() &&
              !!document.querySelector('aside[aria-label="Collapsed sidebar"] ${showSidebar}') &&
              document.querySelector('[data-settings-scroll]')?.checkVisibility()`,
          ),
        );
        await evaluate(`document.querySelector('${showSidebar}').click()`);
        await waitFor(() =>
          evaluate(
            `document.querySelector('${hideSettingsSidebar}')?.checkVisibility()`,
          ),
        );
      }
    }
    await evaluate(`document.querySelector('${bell}').click()`);
    await waitFor(() =>
      evaluate(
        `document.querySelector('dialog[open] h2')?.textContent === 'Notifications'`,
      ),
    );
    await evaluate(
      `document.querySelector('dialog[open] button[aria-label="Close notifications"]').click()`,
    );
    const originalSize = window.getContentSize();
    window.setContentSize(960, 640);
    await waitFor(() => evaluate('innerWidth === 960'));
    const compactBell = await bellPosition();
    assert.ok(compactBell?.separated && compactBell.outsideCaption);
    window.setContentSize(...originalSize);
    await waitFor(() => evaluate(`innerWidth === ${originalSize[0]}`));
    console.log(
      'Shared title bar smoke passed across Home, Cases, Insights, and Settings.',
    );
    const verifyCasePanel = async () => {
      await evaluate(
        `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find((button) => button.textContent.startsWith('Cases')).click()`,
      );
      const row = `[...document.querySelectorAll('main section button')].find((button) => button.textContent.includes('Investigating database timeout'))`;
      await waitFor(() => evaluate(`!!${row}`));
      await evaluate(`${row}.click()`);
      await waitFor(() =>
        evaluate(
          `document.querySelector('aside[aria-label^="Case"]')?.textContent.includes('Investigating database timeout')`,
        ),
      );
      assert.deepEqual(
        await evaluate(
          `[...document.querySelectorAll('aside[aria-label^="Case #"] :is(h2, h3, h4)')].map((heading) => heading.textContent.trim()).filter((label) => ['Seen before', 'Resolved cases', 'Suggested Playbooks'].includes(label))`,
        ),
        [],
        'Case panels omit saved-work suggestions',
      );
      assert.deepEqual(
        await bellPosition(),
        homeBell,
        'bell beside a case panel',
      );
      await evaluate(
        `document.querySelector('button[aria-label="Expand to full width"]').click()`,
      );
      await waitFor(() =>
        evaluate(
          `!!document.querySelector('button[aria-label="Back to side panel"]')`,
        ),
      );
      const panelOverflow = await evaluate(`(() => {
        const panel = document.querySelector('aside[aria-label^="Case #"]');
        const animation = panel.getAnimations().find(a => a.animationName === 'slide-in-right');
        if (animation) {
          animation.pause();
          animation.currentTime = 0;
        }
        const root = document.scrollingElement;
        const overflow = root.scrollWidth - root.clientWidth;
        animation?.finish();
        return overflow;
      })()`);
      assert.equal(
        panelOverflow,
        0,
        'the opening panel stays inside the window',
      );
      assert.deepEqual(
        await bellPosition(),
        homeBell,
        'bell above an expanded case',
      );
    };
    const checkAttachmentPickers = async (screen) => {
      assert.equal(
        await evaluate(
          `[...document.querySelectorAll('main button')].some(button =>
            ['Ask first', 'Skip confirmation'].includes(button.textContent.trim())
          )`,
        ),
        false,
        `${screen} omits the confirmation selector`,
      );
      for (const kind of ['case', 'playbook']) {
        await evaluate(
          '[...document.querySelectorAll("button")].find(button=>button.textContent.includes("Attach files")).click()',
        );
        await evaluate(
          `[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Add a ${kind}').click()`,
        );
        await waitFor(() =>
          evaluate('!!document.querySelector("dialog[open]")'),
        );
        assert.equal(
          await evaluate(`document.querySelector('dialog h2').textContent`),
          `Add a ${kind}`,
          `${screen} exposes the ${kind} picker`,
        );
        assert.equal(await evaluate('document.activeElement.tagName'), 'INPUT');
        await evaluate(
          `[...document.querySelectorAll('dialog button')].find(button=>button.textContent.trim()==='Cancel').click()`,
        );
        await waitFor(() =>
          evaluate('!document.querySelector("dialog[open]")'),
        );
      }
    };
    await checkAttachmentPickers('New chat');
    await evaluate(
      '[...document.querySelectorAll("button")].find(button=>button.textContent.trim()==="Project").click()',
    );
    assert.equal(
      await evaluate(
        'document.querySelector(":popover-open").textContent.includes("Use an existing folder")',
      ),
      true,
    );
    assert.equal(
      await evaluate(
        'document.querySelector(":popover-open").textContent.includes("Start from scratch")',
      ),
      false,
    );
    await evaluate('document.querySelector(":popover-open").hidePopover()');
    await evaluate(
      '[...document.querySelectorAll("button")].find(button=>button.textContent.includes("Attach files")).click()',
    );
    assert.equal(
      await evaluate(
        'document.querySelector(":popover-open").textContent.includes("Upload photos & files")',
      ),
      true,
    );
    await evaluate('document.querySelector(":popover-open").hidePopover()');
    for (const appearance of ['light', 'dark']) {
      nativeTheme.themeSource = appearance;
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(
        await evaluate(
          `(() => {
            const headings = [...document.querySelectorAll('h1')].filter(el => el.checkVisibility());
            const composer = document.querySelector('textarea[placeholder="Ask anything, or paste a ticket link…"]');
            return headings.length === 1 && /^Good (morning|afternoon|evening)$/.test(headings[0].textContent.trim())
              && !!composer?.checkVisibility() && !composer.disabled
              && matchMedia('(prefers-color-scheme: dark)').matches === ${appearance === 'dark'};
          })()`,
        ),
        true,
        `Home greeting and composer render in ${appearance} mode`,
      );
      writeFileSync(
        path.join(tmpdir(), `supahelp-composer-${appearance}.png`),
        (await window.webContents.capturePage()).toPNG(),
      );
    }
    const state = await evaluate('window.supahelp.getChats()');
    assert.equal(
      await evaluate('typeof window.supahelp.editCaseEntry'),
      'function',
    );
    assert.equal(
      await evaluate('typeof window.supahelp.cancelCaseEdit'),
      'function',
    );
    assert.equal(
      (await evaluate('window.supahelp.editCaseEntry({})')).ok,
      false,
    );
    const pilot = (name) =>
      evaluate(
        `window.supahelp.getAccount().then(a=>window.supahelp[${JSON.stringify(name)}]({context:a.value.context}))`,
      );
    await evaluate(
      'window.supahelp.getAccount().then(a=>window.supahelp.getCases(a.value.context))',
    );
    assert.equal((await pilot('getPilotMetrics')).value.state, 'off');
    assert.equal((await pilot('startPilotMetrics')).value.state, 'collecting');
    assert.equal((await pilot('finishPilotMetrics')).value.state, 'finished');
    const pilotDialog = require('electron').dialog,
      originalSaveDialog = pilotDialog.showSaveDialog;
    const exported = path.join(profile, 'pilot-counts.json');
    try {
      pilotDialog.showSaveDialog = async () => ({ canceled: true });
      assert.equal((await pilot('exportPilotMetrics')).value, 'cancelled');
      writeFileSync(exported, 'previous file');
      pilotDialog.showSaveDialog = async () => ({
        canceled: false,
        filePath: exported,
      });
      assert.equal((await pilot('exportPilotMetrics')).value, 'saved');
      const report = JSON.parse(readFileSync(exported, 'utf8'));
      assert.equal(Object.keys(report.counts).length, 10);
      assert.ok(Object.values(report.counts).every((n) => n === 0));
      assert.equal(require('node:fs').statSync(exported).mode & 0o777, 0o600);
      assert.ok(
        !require('node:fs')
          .readdirSync(profile)
          .some((n) => n.endsWith('.tmp')),
      );
      pilotDialog.showSaveDialog = async () => {
        await pilot('deletePilotMetrics');
        return { canceled: false, filePath: exported };
      };
      assert.equal((await pilot('exportPilotMetrics')).ok, false);
      assert.deepEqual(JSON.parse(readFileSync(exported, 'utf8')), report);
    } finally {
      pilotDialog.showSaveDialog = originalSaveDialog;
    }
    assert.equal((await pilot('getPilotMetrics')).value.state, 'off');
    const connections = await evaluate('window.supahelp.getConnections()');
    assert.equal(connections.ok, true, connections.error);
    assert.equal(connections.value.connections.length, 36);
    // The source Electron executable can also load a packaged main bundle.
    assert.deepEqual(
      connections.value.pendingReview,
      app.isPackaged ? ['google-drive', 'teams'] : ['teams'],
    );
    assert.ok(
      connections.value.connections.every(
        (connection) => connection.state === 'disconnected',
      ),
    );
    assert.equal(
      (
        await evaluate(
          'window.supahelp.connectConnection({id:"invented",access:"read",values:{}})',
        )
      ).ok,
      false,
    );
    const zendesk = await evaluate('window.supahelp.getZendesk()');
    assert.equal(zendesk.ok, true, zendesk.error);
    assert.equal(zendesk.value.state, 'disconnected');
    assert.deepEqual(zendesk.value.scopes, []);
    assert.equal(
      (
        await evaluate(
          'window.supahelp.connectZendesk({site:"https://evil.example",clientId:"invalid",access:"read"})',
        )
      ).ok,
      false,
    );
    assert.equal(state.ok, true, state.error);
    assert.deepEqual(state.value.chats, []);
    const status = await evaluate('window.supahelp.getClaudeStatus()');
    assert.equal(status.ok, true);
    const models = await evaluate('window.supahelp.getModelsSettings()');
    assert.equal(models.ok, true, models.error);
    assert.deepEqual(
      models.value.providers.map((provider) => provider.id),
      ['claude', 'chatgpt'],
    );
    for (const expression of [
      'window.supahelp.connectProvider("invalid")',
      'window.supahelp.disconnectProvider("invalid")',
      'window.supahelp.setDefaultModel({provider:"chatgpt",model:"invalid/model"})',
    ])
      assert.equal((await evaluate(expression)).ok, false);
    assert.ok(
      ['ready', 'missing', 'signed-out', 'unsupported', 'error'].includes(
        status.value.state,
      ),
    );
    assert.equal(
      await evaluate(
        'window.supahelp.sendMessage({chatId:"fixture",text:"hello"})',
      ).then((result) => result.ok),
      false,
    );
    assert.equal(
      await evaluate('window.supahelp.setClaudeModel("invalid")').then(
        (result) => result.ok,
      ),
      false,
    );
    await evaluate('window.supahelp.setClaudeModel("haiku")');
    assert.equal(
      JSON.parse(readFileSync(path.join(profile, 'claude.json'), 'utf8')).model,
      'haiku',
    );
    await evaluate(
      'window.dispatchEvent(new KeyboardEvent("keydown", {key:",",metaKey:true}))',
    );
    await waitFor(() =>
      evaluate(
        '[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="Models")',
      ),
    );
    await evaluate(
      '[...document.querySelectorAll("button")].find(button=>button.textContent.trim()==="Connections").click()',
    );
    const postgresTile = `document.querySelector('[data-tool="postgres"]')`;
    const powershellTile = `document.querySelector('[data-tool="powershell"]')`;
    await waitFor(() => evaluate(`!!${postgresTile} && !!${powershellTile}`));
    assert.equal(
      await evaluate(`${powershellTile}.disabled`),
      process.platform !== 'win32',
    );
    await evaluate(`${postgresTile}.click()`);
    await waitFor(() =>
      evaluate('document.body.innerText.includes("Test connection")'),
    );
    assert.equal(
      await evaluate(
        'document.body.innerText.includes("Connect for this Supahelp account.")',
      ),
      false,
    );
    assert.equal(
      await evaluate(
        `document.querySelectorAll('input[type="password"]').length`,
      ),
      1,
    );
    const postgresPort = Number(process.env.SUPAHELP_TEST_POSTGRES_PORT);
    if (postgresPort) {
      assert.ok(
        Number.isInteger(postgresPort) &&
          postgresPort > 0 &&
          postgresPort <= 65535,
      );
      const fixture = {
        id: 'postgres-abcd1234',
        access: 'read',
        values: {
          name: 'Packaged fixture',
          host: '127.0.0.1',
          port: String(postgresPort),
          database: 'postgres',
          username: 'support_reader',
          key: 'fixture-password',
          tls: 'Local without TLS',
        },
      };
      const fillPostgres = async (label, value) =>
        evaluate(
          `(() => {
          const input = document.querySelector(` +
            JSON.stringify(`input[aria-label="${label}"]`) +
            `);
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
          input.dispatchEvent(new Event('input', {bubbles:true}));
        })()`,
        );
      for (const [label, value] of [
        ['Connection name', fixture.values.name],
        ['Host', fixture.values.host],
        ['Port', fixture.values.port],
        ['Database', fixture.values.database],
        ['Username', fixture.values.username],
        ['Password', 'wrong-password'],
      ]) {
        await fillPostgres(label, value);
      }
      await evaluate(`(() => {
        const tls = document.querySelector('select[aria-label="TLS"]');
        tls.value = 'Local without TLS';
        tls.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
      const testConnection = `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Test connection')`;
      const postgresLogo = await evaluate(
        'document.querySelector("h1").parentElement.parentElement.querySelector("img")?.src',
      );
      assert.ok(postgresLogo);
      await evaluate(`${testConnection}.click()`);
      const loginError = await waitFor(() =>
        evaluate(
          `[...document.querySelectorAll('p')].find(el=>el.textContent.includes('PostgreSQL rejected'))?.outerHTML`,
        ),
      );
      assert.match(loginError, /role="alert"/);
      assert.match(loginError, /text-bad/);
      assert.match(loginError, /username, password, and port/);
      assert.equal(
        await evaluate('document.querySelector("h1").textContent.trim()'),
        'PostgreSQL',
      );
      assert.equal(
        await evaluate(
          'document.querySelector("h1").parentElement.parentElement.querySelector("img")?.src',
        ),
        postgresLogo,
      );
      assert.equal(
        await evaluate(
          `[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Remove')`,
        ),
        false,
      );
      assert.equal(
        await evaluate(
          `document.querySelector('input[aria-label="Host"]').value`,
        ),
        fixture.values.host,
      );
      const failed = await evaluate('window.supahelp.getConnections()');
      assert.ok(
        !failed.value.connections.some(
          (item) => item.instanceOf === 'postgres',
        ),
      );
      await fillPostgres('Password', fixture.values.key);
      await evaluate(`${testConnection}.click()`);
      await waitFor(() =>
        evaluate(
          'document.body.innerText.includes("PostgreSQL columns available to chat")',
        ),
      );
      const linked = await evaluate('window.supahelp.getConnections()');
      const database = linked.value.connections.find(
        (item) => item.instanceOf === 'postgres',
      );
      assert.equal(database.state, 'connected', database.message);
      assert.doesNotMatch(JSON.stringify(database), /fixture-password/);
      assert.deepEqual(database.tools, []);
      assert.equal(
        await evaluate(
          'document.querySelector("h1").parentElement.parentElement.querySelector("img")?.src',
        ),
        postgresLogo,
      );
      await waitFor(() =>
        evaluate('document.body.innerText.includes("support.customers")'),
      );
      await evaluate(
        `[...document.querySelectorAll('summary')].find(el=>el.textContent.includes('support.customers')).click()`,
      );
      const databaseCheckbox =
        'document.querySelector(\'input[aria-label="Select all available fields"]\')';
      const tableCheckbox =
        'document.querySelector(\'input[aria-label="Select all fields in support.customers"]\')';
      const draftSelection = () =>
        evaluate(
          `[...document.querySelectorAll('details input[type="checkbox"]:not([aria-label])')].map(input=>input.checked)`,
        );
      assert.equal(await evaluate(`${databaseCheckbox}?.checked`), true);
      assert.ok((await draftSelection()).every(Boolean));
      assert.deepEqual(database.postgres.selected, []);
      assert.equal(database.postgres.hasSavedScope, false);
      await evaluate(
        `[...document.querySelectorAll('label')].find(el=>el.textContent.includes('customer_id')).querySelector('input').click()`,
      );
      assert.equal(await evaluate(`${databaseCheckbox}?.indeterminate`), true);
      await evaluate(`${databaseCheckbox}.click()`);
      const all = await draftSelection();
      assert.ok(all.length > 0 && all.every(Boolean));
      const tableFields = await evaluate(
        `${tableCheckbox}.closest('details').querySelectorAll('input[type="checkbox"]:not([aria-label])').length`,
      );
      await evaluate(`${tableCheckbox}.click()`);
      const cleared = await draftSelection();
      assert.equal(cleared.filter((checked) => !checked).length, tableFields);
      await evaluate(`${tableCheckbox}.click()`);
      assert.ok((await draftSelection()).every(Boolean));
      await evaluate(`${databaseCheckbox}.click()`);
      assert.ok((await draftSelection()).every((checked) => !checked));
      await evaluate(`${databaseCheckbox}.click()`);
      await evaluate(
        `[...document.querySelectorAll('button')].find(el=>el.textContent.trim()==='Save chat access').click()`,
      );
      await waitFor(() =>
        evaluate('document.body.innerText.includes("Chat access saved.")'),
      );
      const scoped = await evaluate('window.supahelp.getConnections()');
      const savedDatabase = scoped.value.connections.find(
        (item) => item.id === database.id,
      );
      assert.equal(
        savedDatabase.postgres.selected.length,
        savedDatabase.postgres.columns.length,
      );
      assert.equal(savedDatabase.tools.length, 2);
      assert.equal(savedDatabase.postgres.hasSavedScope, true);
      await evaluate(`${databaseCheckbox}.click()`);
      await evaluate(
        `[...document.querySelectorAll('button')].find(el=>el.textContent.trim()==='Save chat access').click()`,
      );
      await waitFor(() =>
        evaluate('document.body.innerText.includes("Chat access saved.")'),
      );
      await evaluate(
        '[...document.querySelectorAll("button")].find(el=>el.textContent.trim()==="All connections").click()',
      );
      await evaluate(
        `document.querySelector('[data-tool="${database.id}"]').click()`,
      );
      await waitFor(() => evaluate(`!!${databaseCheckbox}`));
      assert.equal(await evaluate(`${databaseCheckbox}.checked`), false);
      assert.equal(await evaluate(`${databaseCheckbox}.indeterminate`), false);
      await evaluate(
        `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Remove').click()`,
      );
      await waitFor(() =>
        evaluate(
          `!document.querySelector('[data-tool="${database.id}"]') && ![...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Remove')`,
        ),
      );
      const remaining = await evaluate('window.supahelp.getConnections()');
      assert.ok(
        !remaining.value.connections.some((item) => item.id === database.id),
      );
      console.log('Packaged PostgreSQL setup, scope, and removal passed.');
    }
    await evaluate(
      '[...document.querySelectorAll("button")].find(button=>button.textContent.trim()==="All connections")?.click()',
    );
    const restApi = {
      id: 'custom-api-abcd1234',
      access: 'read',
      values: {
        name: 'Packaged REST fixture',
        endpoint: 'https://example.invalid',
        operations: JSON.stringify([
          {
            name: 'lookup_record',
            description: 'Read a fixture record',
            method: 'GET',
            path: '/record',
            inputSchema: {
              type: 'object',
              properties: {},
              additionalProperties: false,
            },
            readOnly: true,
          },
        ]),
      },
    };
    const api = await evaluate(
      `window.supahelp.connectConnection(${JSON.stringify(restApi)})`,
    );
    assert.equal(api.ok, true, api.error);
    const apiTile = `document.querySelector('[data-tool="${restApi.id}"]')`;
    await waitFor(() => evaluate(`!!${apiTile}`));
    await evaluate(`${apiTile}.click()`);
    const remove = `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Remove')`;
    await waitFor(() => evaluate(`!!${remove}`));
    await evaluate(`${remove}.click()`);
    await waitFor(() => evaluate(`!${remove} && !${apiTile}`));
    const remaining = await evaluate('window.supahelp.getConnections()');
    assert.ok(
      !remaining.value.connections.some((item) => item.id === restApi.id),
    );
    const gmailTile = 'document.querySelector(\'[data-tool="gmail"]\')';
    await waitFor(() => evaluate(`!!${gmailTile}`));
    const gmail = connections.value.connections.find(
      (item) => item.id === 'gmail',
    );
    assert.equal(await evaluate(`${gmailTile}.disabled`), !!gmail.unavailable);
    if (!gmail.unavailable) {
      await evaluate(`${gmailTile}.click()`);
      await waitFor(() =>
        evaluate('document.body.innerText.includes("Connect Gmail")'),
      );
      assert.equal(
        await evaluate(
          'document.body.innerText.includes("your selected AI provider when you ask it to use Gmail")',
        ),
        true,
      );
      assert.equal(
        await evaluate(
          '!!document.querySelector(\'[aria-label="Gmail access"]\')',
        ),
        false,
      );
    }
    await evaluate(
      '[...document.querySelectorAll("button")].find(button=>button.textContent.trim()==="Models").click()',
    );
    await waitFor(() =>
      evaluate(
        `!document.querySelector('[aria-label="Claude options"]').disabled`,
      ),
    );
    assert.equal(
      await evaluate(
        `!!document.querySelector('select[aria-label="Default Claude model"], select[aria-label="Default ChatGPT model"]')`,
      ),
      false,
    );
    await evaluate(
      `document.querySelector('[aria-label="Claude options"]').click()`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('#provider-claude').matches(':popover-open')`,
      ),
      true,
    );
    const position = await evaluate(
      `(() => {const r=document.querySelector('#provider-claude').getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom};})()`,
    );
    assert.ok(
      position.x >= 0 &&
        position.y > 0 &&
        position.right < 1440 &&
        position.bottom < 900,
    );
    await evaluate(`document.querySelector('#provider-claude').hidePopover()`);
    // Normal Models setup: draft cancellation, paid billing disclosure, encrypted save and disconnect.
    await evaluate(
      `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Set up').click()`,
    );
    await waitFor(() =>
      evaluate(
        `!!document.querySelector('input[aria-label="Personal API key"]')`,
      ),
    );
    assert.equal(
      await evaluate(
        `document.querySelector('input[aria-label="Personal API key"]').type`,
      ),
      'password',
    );
    assert.equal(
      await evaluate(`document.body.textContent.includes('Paid API usage')`),
      true,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('select[aria-label="Authentication and billing"]').options.length`,
      ),
      2,
    );
    const fillKey = async () =>
      evaluate(`(() => {
      const input = document.querySelector('input[aria-label="Personal API key"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'controlled-fixture-api-key-only');
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await evaluate(
      `(() => {const s=document.querySelector('select[aria-label="Authentication and billing"]');s.value='Claude subscription';s.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
    await waitFor(() =>
      evaluate(
        `[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Continue with Claude')`,
      ),
    );
    await evaluate(
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Continue with Claude').click()`,
    );
    await waitFor(() =>
      evaluate(
        `document.querySelector('[role="alert"]')?.textContent.includes('disabled for automated tests')`,
      ),
    );
    await evaluate(
      `(() => {const s=document.querySelector('select[aria-label="Authentication and billing"]');s.value='API key';s.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
    await fillKey();
    await evaluate(
      `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Close').click()`,
    );
    await evaluate(
      `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Set up').click()`,
    );
    await waitFor(() =>
      evaluate(
        `document.querySelector('input[aria-label="Personal API key"]')?.value === ''`,
      ),
    );
    await fillKey();
    await waitFor(() =>
      evaluate(
        `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Save API key' && !b.disabled)`,
      ),
    );
    await evaluate(
      `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save API key').click()`,
    );
    await waitFor(() =>
      evaluate(`document.body.textContent.includes('API key saved.')`),
    );
    const encrypted = readFileSync(
      path.join(profile, 'model-credentials/claude.enc'),
    );
    assert.equal(
      encrypted.includes(Buffer.from('controlled-fixture-api-key-only')),
      false,
    );
    const { safeStorage } = require('electron');
    const stored = JSON.parse(
      (await safeStorage.decryptStringAsync(encrypted)).result,
    );
    assert.equal(stored.key, 'controlled-fixture-api-key-only');
    const keySettings = await evaluate('window.supahelp.getModelsSettings()');
    assert.equal(keySettings.ok, true);
    assert.equal(keySettings.value.providers[0].authentication, 'api-key');
    assert.equal(JSON.stringify(keySettings).includes(stored.key), false);
    await waitFor(() =>
      evaluate(
        `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Disconnect' && !b.disabled)`,
      ),
    );
    await evaluate(
      `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Disconnect').click()`,
    );
    await waitFor(async () => {
      const bytes = readFileSync(
        path.join(profile, 'model-credentials/claude.enc'),
      );
      return (
        JSON.parse((await safeStorage.decryptStringAsync(bytes)).result)
          .mode === 'disconnected'
      );
    });
    const disconnected = JSON.parse(
      (
        await safeStorage.decryptStringAsync(
          readFileSync(path.join(profile, 'model-credentials/claude.enc')),
        )
      ).result,
    );
    assert.equal(disconnected.key, undefined);
    await waitFor(() =>
      evaluate(
        `!document.querySelector('[aria-label="ChatGPT options"]').disabled`,
      ),
    );
    await evaluate(
      `[...document.querySelector('[aria-label="ChatGPT options"]').parentElement.children].find(b => b.textContent.trim() === 'Set up').click()`,
    );
    await waitFor(() =>
      evaluate(
        `document.querySelector('select[aria-label="Authentication and billing"]')?.options.length === 2`,
      ),
    );
    await evaluate(
      `(() => { const select=document.querySelector('select[aria-label="Authentication and billing"]'); select.value='ChatGPT subscription'; select.dispatchEvent(new Event('change',{bubbles:true})); })()`,
    );
    await waitFor(() =>
      evaluate(
        `document.body.textContent.includes('does not permit this mechanism for commercial or hosted services')`,
      ),
    );
    assert.equal(
      await evaluate(
        `!!document.querySelector('input[aria-label="Personal API key"]')`,
      ),
      false,
    );
    await evaluate(
      `(() => { const select=document.querySelector('select[aria-label="Authentication and billing"]'); select.value='API key'; select.dispatchEvent(new Event('change',{bubbles:true})); })()`,
    );
    await fillKey();
    await evaluate(
      `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save API key').click()`,
    );
    await waitFor(async () => {
      const result = await evaluate('window.supahelp.getModelsSettings()');
      return (
        result.ok && result.value.providers[1].authentication === 'api-key'
      );
    });
    assert.equal(
      readFileSync(
        path.join(profile, 'model-credentials/chatgpt.enc'),
      ).includes(Buffer.from(stored.key)),
      false,
    );
    await waitFor(() =>
      evaluate(
        `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Disconnect' && !b.disabled)`,
      ),
    );
    await evaluate(
      `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Disconnect').click()`,
    );
    await waitFor(
      async () =>
        JSON.parse(
          (
            await safeStorage.decryptStringAsync(
              readFileSync(path.join(profile, 'model-credentials/chatgpt.enc')),
            )
          ).result,
        ).mode === 'disconnected',
    );
    for (const appearance of ['light', 'dark']) {
      nativeTheme.themeSource = appearance;
      await new Promise((resolve) => setTimeout(resolve, 150));
      writeFileSync(
        path.join(
          tmpdir(),
          `supahelp-models-${development ? 'development' : 'packaged'}-${appearance}.png`,
        ),
        (await window.webContents.capturePage()).toPNG(),
      );
    }
    // Fixture catalog exercises selection without making a paid model request.
    const { ipcMain, dialog } = require('electron');
    const accountContext = (await evaluate('window.supahelp.getAccount()'))
      .value.context;
    let readyProviders = [];
    ipcMain.removeHandler('models:settings');
    ipcMain.handle('models:settings', () => ({
      ok: true,
      value: {
        context: accountContext,
        providers: [
          {
            id: 'claude',
            state: readyProviders.includes('claude') ? 'ready' : 'disconnected',
          },
          {
            id: 'chatgpt',
            state: readyProviders.includes('chatgpt')
              ? 'ready'
              : 'disconnected',
          },
        ],
        models: [
          {
            provider: 'claude',
            model: 'sonnet',
            label: 'Test Sonnet',
            efforts: ['low', 'medium', 'high'],
          },
          {
            provider: 'chatgpt',
            model: 'gpt-other',
            label: 'Other GPT',
          },
          {
            provider: 'chatgpt',
            model: 'gpt-test',
            label: 'Test GPT',
            efforts: ['medium', 'high'],
          },
        ].filter(({ provider }) => readyProviders.includes(provider)),
        defaults: Object.fromEntries(
          readyProviders.map((provider) => [
            provider,
            { provider, model: provider === 'claude' ? 'sonnet' : 'gpt-test' },
          ]),
        ),
        selected:
          readyProviders.includes('claude') || !readyProviders.length
            ? { provider: 'claude', model: 'sonnet' }
            : { provider: 'chatgpt', model: 'gpt-test' },
      },
    }));
    await evaluate('window.location.reload()');
    const modelButton = (label) =>
      evaluate(
        `[...document.querySelectorAll('button[popovertarget]')].some(button => button.checkVisibility() && button.textContent.trim() === ${JSON.stringify(label)})`,
      );
    const refreshModels = () =>
      evaluate("window.dispatchEvent(new Event('focus'))");
    await waitFor(() =>
      evaluate(
        `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].some(button => button.textContent.startsWith('Cases'))`,
      ).catch(() => false),
    );
    await evaluate(
      `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find(button => button.textContent.startsWith('Cases')).click()`,
    );
    const caseRow = `[...document.querySelectorAll('main section button')].find(button => button.textContent.includes('Investigating database timeout'))`;
    await waitFor(() => evaluate(`!!${caseRow}`));
    await evaluate(`${caseRow}.click()`);
    await waitFor(() =>
      evaluate(
        `document.querySelector('textarea')?.placeholder.startsWith('Ask about the attached case')`,
      ),
    );
    readyProviders = ['chatgpt'];
    await refreshModels();
    await waitFor(() => modelButton('Test GPT'));
    readyProviders = [];
    await refreshModels();
    await waitFor(() => modelButton('Select model'));
    readyProviders = ['claude', 'chatgpt'];
    await evaluate('window.location.reload()');
    await waitFor(() =>
      evaluate(
        '[...document.querySelectorAll("button")].some(button=>button.textContent.includes("Test Sonnet"))',
      ).catch(() => false),
    );
    await evaluate(
      '[...document.querySelectorAll("button")].find(button=>button.textContent.includes("Test Sonnet")).click()',
    );
    assert.equal(
      await evaluate(
        '[...document.querySelectorAll(":popover-open button")].some(button=>button.textContent.includes("Default"))',
      ),
      false,
    );
    const bounds = await evaluate(
      '(() => { const r = document.querySelector(":popover-open").getBoundingClientRect(); return { x:r.x, y:r.y, right:r.right, bottom:r.bottom, width:innerWidth, height:innerHeight }; })()',
    );
    assert.ok(
      bounds.x >= 0 &&
        bounds.y >= 0 &&
        bounds.right <= bounds.width &&
        bounds.bottom <= bounds.height,
    );
    writeFileSync(
      path.join(tmpdir(), 'supahelp-model-picker.png'),
      (await window.webContents.capturePage()).toPNG(),
    );
    await evaluate(
      '[...document.querySelectorAll(":popover-open button")].find(button=>button.textContent.includes("Test GPT")).click()',
    );
    assert.equal(
      await evaluate(
        '[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="medium")',
      ),
      true,
    );
    await evaluate(
      '[...document.querySelectorAll("button")].find(button=>button.textContent.trim()==="medium").click()',
    );
    await evaluate(
      '[...document.querySelectorAll(":popover-open button")].find(button=>button.textContent.trim()==="high").click()',
    );
    assert.equal(
      await evaluate(
        '[...document.querySelectorAll("button")].some(button=>button.textContent.trim()==="high")',
      ),
      true,
    );
    const note = path.join(profile, 'context.txt');
    writeFileSync(note, 'fixture context');
    const originalDialog = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [note],
    });
    await evaluate(
      '[...document.querySelectorAll("button")].find(button=>button.textContent.includes("Attach files")).click()',
    );
    await evaluate(
      '[...document.querySelectorAll(":popover-open button")].find(button=>button.textContent.includes("Upload photos")).click()',
    );
    await waitFor(() =>
      evaluate(`!!document.querySelector('[aria-label="Remove context.txt"]')`),
    );
    assert.equal(
      await evaluate(`document.querySelector('[aria-label="Send"]').disabled`),
      false,
    );
    await evaluate(
      `document.querySelector('[aria-label="Remove context.txt"]').click()`,
    );
    dialog.showOpenDialog = originalDialog;
    const project = path.join(realpathSync(profile), 'smoke-project');
    mkdirSync(project);
    try {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [project],
      });
      await evaluate(
        `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Project').click()`,
      );
      await evaluate(
        `[...document.querySelectorAll(':popover-open button')].find(button => button.textContent.trim() === 'Use an existing folder').click()`,
      );
      await waitFor(() =>
        evaluate(
          `[...document.querySelectorAll('button[popovertarget]')].some(button => button.textContent.trim() === 'smoke-project')`,
        ),
      );
    } finally {
      dialog.showOpenDialog = originalDialog;
    }
    let submitted;
    const firstPrompt =
      '  Hello GPT\n\n1. Check the saved view\n   - Verify Date\n';
    const failedReply = [
      { role: 'user', text: firstPrompt },
      { role: 'assistant', text: '' },
    ];
    const replyRow = 'div.break-words.select-text:not(.self-end)';
    const replyStatus = `${replyRow} > [role="status"]`;
    const replyStatuses = () =>
      evaluate(`[...document.querySelectorAll('${replyStatus}')]
        .map(el => el.textContent)`);
    ipcMain.removeHandler('chat:send');
    ipcMain.handle('chat:send', (_event, request) => {
      const message = request.input;
      submitted = message;
      window.webContents.send('chat:changed', {
        context: accountContext,
        revision: message.chatId ? 102 : 100,
        chats: [
          {
            id: 'gpt-chat',
            title: 'GPT reply test',
            status: 'running',
            model: 'gpt-test',
            options: message.options,
            messages: [
              ...(message.chatId ? failedReply : []),
              { role: 'user', text: message.text },
              { role: 'assistant', text: '' },
            ],
          },
        ],
      });
      return { ok: true, value: 'gpt-chat' };
    });
    const checkPromptFormatting = async (text) => {
      await evaluate(`document.querySelector('textarea').focus()`);
      await window.webContents.insertText(text);
      assert.equal(
        await evaluate(`document.querySelector('textarea').value`),
        text,
      );
      await waitFor(() =>
        evaluate(`!document.querySelector('[aria-label="Send"]').disabled`),
      );
      await evaluate(`document.querySelector('[aria-label="Send"]').click()`);
      await waitFor(() => submitted?.text === text);
      await waitFor(() =>
        evaluate(`[...document.querySelectorAll('div.select-text')].some(
          el => el.textContent === ${JSON.stringify(text)} && getComputedStyle(el).whiteSpace === 'pre-wrap'
        )`),
      );
    };
    await checkPromptFormatting(firstPrompt);
    assert.equal(submitted.options.project, project);
    assert.deepEqual(submitted.options.selection, {
      provider: 'chatgpt',
      model: 'gpt-test',
    });
    assert.deepEqual(await replyStatuses(), ['ChatGPT is replying…']);
    assert.equal(
      await evaluate(`document.body.textContent.includes('Model settings')`),
      false,
    );
    window.webContents.send('chat:changed', {
      context: accountContext,
      revision: 101,
      chats: [
        {
          id: 'gpt-chat',
          title: 'GPT reply test',
          status: 'idle',
          model: 'gpt-test',
          options: submitted.options,
          messages: failedReply,
        },
      ],
    });
    await waitFor(() =>
      evaluate(`!document.querySelector('[aria-label="Stop reply"]')`),
    );
    await checkAttachmentPickers('Existing chat');
    await checkPromptFormatting(
      '  Follow-up\n\n1. Export again\n   - Verify the result\n',
    );
    assert.equal(submitted.chatId, 'gpt-chat');
    assert.equal(submitted.options.project, project);
    assert.deepEqual(
      await replyStatuses(),
      ['ChatGPT is replying…'],
      'only the current reply shows a status when retrying after an empty reply',
    );
    assert.equal(
      await evaluate(`document.querySelectorAll('${replyRow}').length`),
      1,
      'the previous empty reply leaves no blank transcript row',
    );
    const history = Array.from(
      { length: 80 },
      (_, i) => `Conversation history line ${i + 1}`,
    ).join('\n');
    const investigation = {
      replyIndex: 3,
      goal: 'Investigate the reported issue',
      requestType: 'bug',
      steps: [{ text: 'Read the case', status: 'done' }],
    };
    const publishHistory = (
      revision,
      title,
      text,
      status = 'idle',
      step,
      toolServers,
    ) =>
      window.webContents.send('chat:changed', {
        context: accountContext,
        revision,
        chats: [
          {
            id: 'gpt-chat',
            title,
            status,
            step,
            toolServers,
            model: 'gpt-test',
            investigation,
            options: submitted.options,
            messages: [
              ...failedReply,
              { role: 'user', text: submitted.text },
              { role: 'assistant', text },
            ],
          },
        ],
      });
    const transcript = `document.querySelector('${replyRow}').closest('.overflow-y-auto')`;
    const scrollPosition = () => evaluate(`${transcript}.scrollTop`);
    const distanceFromLatest = () =>
      evaluate(`(() => {
        const el = ${transcript};
        return el.scrollHeight - el.clientHeight - el.scrollTop;
      })()`);
    publishHistory(103, 'GPT reply test', history);
    await waitFor(() =>
      evaluate(
        `document.body.textContent.includes('Conversation history line 80') &&
          !!document.querySelector('[aria-label="Investigation plan"]')`,
      ),
    );
    assert.deepEqual(
      await viewportOverflow(),
      [0, 0],
      'a long chat with an investigation plan scrolls only inside the transcript',
    );
    assert.equal(
      await evaluate(
        `document.querySelector('[aria-label="Investigation plan"] .sr-only').offsetParent === ${transcript}`,
      ),
      true,
      'screen-reader labels are positioned inside the transcript',
    );
    await waitFor(async () => (await distanceFromLatest()) <= 24);
    const readingPosition = await evaluate(`(async () => {
      const el = ${transcript};
      el.scrollTop = 10;
      await new Promise(requestAnimationFrame);
      return el.scrollTop;
    })()`);
    assert.equal(readingPosition, 10, 'the chat has scrollable history');
    publishHistory(104, 'Renamed GPT reply test', history);
    await waitFor(() =>
      evaluate(`document.body.textContent.includes('Renamed GPT reply test')`),
    );
    assert.equal(
      await scrollPosition(),
      readingPosition,
      'an idle chat update preserves the reading position',
    );
    const partialReply = `${history}\nA reply is arriving`;
    publishHistory(105, 'Renamed GPT reply test', partialReply, 'running');
    await waitFor(() =>
      evaluate(`document.body.textContent.includes('A reply is arriving')`),
    );
    assert.equal(
      await scrollPosition(),
      readingPosition,
      'an incoming reply preserves the reading position',
    );
    assert.deepEqual(
      await replyStatuses(),
      [],
      'streamed text clears the waiting label',
    );
    publishHistory(106, 'Renamed GPT reply test', partialReply, 'running', {
      server: 'supahelp-case',
      tool: 'read_case',
    });
    await waitFor(() =>
      evaluate(`document.body.textContent.includes('Reading the case…')`),
    );
    assert.deepEqual(await replyStatuses(), ['Reading the case…']);
    publishHistory(
      107,
      'Renamed GPT reply test',
      partialReply,
      'running',
      { server: 'linear', tool: 'get_issue' },
      ['zendesk', 'linear'],
    );
    await waitFor(
      async () => (await replyStatuses())[0] === 'Linear · Get Issue…',
    );
    assert.deepEqual(
      await evaluate(`[...document.querySelectorAll('${replyStatus} [role="img"]')]
        .map(el => [el.getAttribute('aria-label'), !!el.querySelector('img')])`),
      [
        ['Zendesk', true],
        ['Linear', true],
      ],
    );
    publishHistory(108, 'Renamed GPT reply test', partialReply, 'stopping');
    await waitFor(() =>
      evaluate(`document.body.textContent.includes('Stopping…')`),
    );
    assert.deepEqual(await replyStatuses(), ['Stopping…']);
    await evaluate(`(async () => {
      const el = ${transcript};
      el.scrollTop = el.scrollHeight;
      await new Promise(requestAnimationFrame);
    })()`);
    publishHistory(
      109,
      'Renamed GPT reply test',
      `${partialReply}\nThe reply is complete`,
    );
    await waitFor(() =>
      evaluate(`document.body.textContent.includes('The reply is complete')`),
    );
    await waitFor(async () => (await distanceFromLatest()) <= 1);
    assert.deepEqual(await replyStatuses(), []);

    window.webContents.send('chat:changed', {
      context: accountContext,
      revision: 110,
      chats: [
        {
          id: 'gpt-chat',
          title: 'Renamed GPT reply test',
          status: 'idle',
          options: submitted.options,
          investigation,
          messages: [
            ...failedReply,
            { role: 'user', text: submitted.text },
            { role: 'assistant', text: history },
            { role: 'user', text: 'What is the issue at a high level?' },
            { role: 'assistant', text: 'A short summary of the issue.' },
          ],
        },
      ],
    });
    await waitFor(() =>
      evaluate(
        `document.body.textContent.includes('A short summary of the issue.')`,
      ),
    );
    const priorRow = await evaluate(`(() => {
      const plan = document.querySelector('[aria-label="Investigation plan"]');
      return plan.previousElementSibling.textContent.split('\\n')[0];
    })()`);
    assert.equal(
      priorRow,
      'Conversation history line 1',
      'an unrelated follow-up leaves the plan with its original reply',
    );
    const scrollGeometry = await evaluate(`(() => {
      const log = ${transcript};
      const plan = log.querySelector('[aria-label="Investigation plan"]');
      const composer = document.querySelector('textarea');
      log.scrollTop = 0;
      const planTop = plan.getBoundingClientRect().top;
      const composerTop = composer.getBoundingClientRect().top;
      log.scrollTop = 100;
      return {
        planMovesWithChat:
          log.scrollTop > 0 &&
          Math.abs(planTop - plan.getBoundingClientRect().top - log.scrollTop) <= 1,
        composerStaysPut: composerTop === composer.getBoundingClientRect().top,
      };
    })()`);
    assert.deepEqual(scrollGeometry, {
      planMovesWithChat: true,
      composerStaysPut: true,
    });

    await evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true }))`,
    );
    assert.equal(
      await evaluate(
        `document.body.textContent.includes('Connect a model provider')`,
      ),
      false,
    );
    await verifyCasePanel();
    // macOS keeps the primary process alive after its last window closes.
    if (process.platform === 'darwin') {
      window.close();
      await waitFor(() => BrowserWindow.getAllWindows().length === 0);
      app.emit('second-instance', {}, []);
      const reopened = await waitFor(() => BrowserWindow.getAllWindows()[0]);
      await waitFor(() =>
        reopened.webContents
          .executeJavaScript(
            '!!window.supahelp && !!document.querySelector("textarea")',
          )
          .catch(() => false),
      );
      assert.equal(reopened.isVisible(), true);
      assert.equal(
        (
          await reopened.webContents.executeJavaScript(
            'window.supahelp.getChats()',
          )
        ).ok,
        true,
      );
    }
    assert.equal(failures, 0);
    // Only the Claude SDK's refused start: no host, browser or other program.
    assert.deepEqual(
      guard.blocked.filter((item) => !/^spawn .*claude$/.test(item)),
      [],
    );
    console.log(
      `Native ${development ? 'development' : 'packaged'} smoke passed: SDK, preload, isolation, IPC, settings, renderer, and case panel.`,
    );
    app.quit();
  } catch (error) {
    console.error(error.stack);
    app.exit(1);
  }
});
