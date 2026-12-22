process.env.SUPAHELP_DISABLE_SUBSCRIPTIONS = '1';
const assert = require('node:assert/strict');
const { app, nativeImage, nativeTheme } = require('electron');
const { fork, spawn } = require('node:child_process');
const { mkdtempSync, rmSync, readFileSync, readdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const root = resolve(__dirname, '../..'),
  directory = mkdtempSync(join(tmpdir(), 'supahelp-sync-native-'));
app.setPath('userData', join(directory, 'runner'));
app.on('window-all-closed', () => {});
let cloud, running;
const waiting = new Map();
let serial = 0;
const timer = setTimeout(
  () => {
    console.error('Sync native smoke timed out');
    app.exit(1);
  },
  process.platform === 'win32' ? 200000 : 120000,
);
const command = (command) =>
  new Promise((resolve, reject) => {
    const id = ++serial;
    waiting.set(id, { resolve, reject });
    cloud.send({ id, command });
  });
app.whenReady().then(async () => {
  try {
    cloud = fork(
      process.env.SUPAHELP_TEST_SYNC_CLOUD ??
        resolve(
          root,
          '../../../supahelp-api/services/api/tests/sync-cloud.mjs',
        ),
      {
        execPath: 'node',
        env: process.env,
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      },
    );
    const config = await new Promise((resolve, reject) => {
      cloud.once('error', reject);
      cloud.on('message', (m) => {
        if (m.ready) resolve(m);
        else {
          const p = waiting.get(m.id);
          waiting.delete(m.id);
          if (m.error) p.reject(Error(m.error));
          else p.resolve(m);
        }
      });
    });
    const packaged = join(
      process.env.SUPAHELP_TEST_PACKAGE_DIR ?? join(root, 'out'),
      `Supahelp-${process.platform}-${process.arch}`,
      process.platform === 'darwin'
        ? 'Supahelp.app/Contents/Resources'
        : 'resources',
      'app.asar',
    );
    const boot = async (token, initialWorkspace = config.workspaceId) => {
      console.log(`Opening independent ${token} profile`);
      running = await require(join(tmpdir(), 'supahelp-sync-e2e/app.cjs')).boot(
        join(directory, token),
        packaged,
        config.origin,
        token,
        initialWorkspace,
        config.organizationId,
        process.env.SUPAHELP_TEST_CODEX_EXECUTABLE ??
          join(root, 'tests/support/case-codex.mjs'),
      );
      return running;
    };
    const evaluate = (code) =>
      running.window.webContents.executeJavaScript(code);
    const invoke = async (method, input) => {
      const r = await evaluate(
        `window.supahelp[${JSON.stringify(method)}](${JSON.stringify(input)})`,
      );
      assert.equal(r.ok, true, `${method}: ${r.error}`);
      return r.value;
    };
    const context = async () => (await invoke('getAccount')).context;
    await boot('owner');
    let stamp = await context();
    assert.equal(await evaluate('typeof window.require'), 'undefined');
    for (let attempt = 0; attempt < 200; attempt++) {
      if (await evaluate('document.body.textContent.includes("Synced")')) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(
      await evaluate('document.body.textContent.includes("Synced")'),
      true,
      'opening the workspace syncs automatically',
    );
    assert(
      await evaluate(
        `document.querySelector('main h1')?.textContent === 'My Work'`,
      ),
    );
    assert(
      await evaluate(`!document.body.textContent.includes('Shared workspace')`),
    );
    const click = async (label) => {
      const button = `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled)`;
      await waitFor(`!!(${button})`);
      await evaluate(`(${button}).click()`);
    };
    const waitFor = async (expression) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (await evaluate(expression)) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail(
        `Timed out: ${expression}\n${await evaluate('document.body.innerText')}`,
      );
    };
    const teamHome = `document.querySelector('main h1')?.textContent.startsWith('Good ') && document.body.textContent.includes('New personal chat')`;
    const composer = `!!document.querySelector('main textarea[placeholder="Ask anything, or paste a ticket link…"]')`;
    await click('New chat');
    await waitFor(
      `!!document.querySelector('dialog[open]')?.textContent.includes('Choose a workspace')`,
    );
    assert.equal((await context()).context.workspaceId, config.workspaceId);
    await evaluate(
      "document.querySelector('dialog').dispatchEvent(new Event('cancel', { cancelable: true }))",
    );
    await invoke('setSupportWorkspace', {
      organizationId: config.organizationId,
      workspaceId: config.secondWorkspaceId,
      requestId: randomUUID(),
      context: stamp,
    });
    await click('New chat');
    await waitFor(
      `document.body.textContent.includes('New chat in Investigations')`,
    );
    stamp = await context();
    assert.equal(stamp.context.workspaceId, config.secondWorkspaceId);
    await invoke('selectWorkspace', {
      kind: 'team',
      organizationId: config.organizationId,
      workspaceId: config.workspaceId,
    });
    stamp = await context();
    // Personal chat works inside a team workspace.
    await click('New personal chat');
    await waitFor(teamHome);
    await waitFor(composer);
    assert.equal((await context()).context.kind, 'team');
    await waitFor(
      `[...document.querySelectorAll('aside button')].some(b => b.textContent.trim() === 'Session troubleshooting')`,
    );
    await click('Session troubleshooting');
    await waitFor(
      `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Organization publication')`,
    );
    await click('Organization publication');
    await waitFor(
      `!!document.querySelector('dialog[open] input[type=checkbox]')`,
    );
    assert.equal(
      await evaluate(
        `[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent === 'Publish to organization').disabled`,
      ),
      true,
      'organization publication requires review',
    );
    running.window.setContentSize(960, 640);
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      assert.equal(
        await evaluate(`(() => {
        const dialog = document.querySelector('dialog[open]');
        const bounds = dialog.getBoundingClientRect();
        const visibleFocus = dialog.contains(document.activeElement);
        return bounds.left >= 0 && bounds.right <= innerWidth &&
          bounds.top >= 0 && bounds.bottom <= innerHeight && visibleFocus;
      })()`),
        true,
        `publication review fits at 960×640 in ${theme} mode`,
      );
    }
    nativeTheme.themeSource = 'system';
    running.window.setContentSize(1400, 950);
    await evaluate(
      `document.querySelector('dialog[open] input[type=checkbox]').click()`,
    );
    await click('Publish to organization');
    await waitFor(
      `document.querySelector('dialog[open]').innerText.includes('Version 1 · Organization')`,
    );
    await evaluate(
      `[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent === 'Close').click()`,
    );
    await click('Settings');
    await waitFor(
      `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Workspace')`,
    );
    await click('Workspace');
    await waitFor(
      `document.querySelector('[data-settings-scroll] h1')?.textContent === 'Workspace'`,
    );
    await click('Open');
    await click('New personal chat');
    await waitFor(teamHome);
    stamp = await context();
    await evaluate(
      `document.querySelector('aside button[aria-label$="Sync now"]').click()`,
    );
    await waitFor(
      `document.querySelector('aside button[aria-label$="Sync now"] [role="status"]')?.textContent === 'Synced'`,
    );
    assert.equal(
      await evaluate(`document.body.textContent.includes('New shared case')`),
      false,
    );
    await evaluate(
      `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find(b => b.textContent.startsWith('Cases')).click()`,
    );
    await waitFor(
      `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Create case')`,
    );
    assert(
      await evaluate(`(() => {
        const search = document.querySelector('input[placeholder="Search cases or customers"]');
        const filter = document.querySelector('button[title="Filter cases"]');
        const create = [...document.querySelectorAll('main button')]
          .find(button => button.textContent.trim() === 'Create case');
        const header = search?.closest('header');
        const group = search?.closest('label')?.parentElement;
        return header?.textContent.includes('All open') &&
          group !== header && group?.contains(filter) &&
          header.contains(create) &&
          create.getBoundingClientRect().left > group.getBoundingClientRect().right;
      })()`),
      'Cases groups its search and owner filter beside the title, with Create case on the same row',
    );
    await click('Create case');
    let id;
    for (let attempt = 0; attempt < 200 && !id; attempt++) {
      id = (await invoke('getCases', stamp)).cases[0]?.id;
      if (!id) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert(id, 'the Cases page creates a shared case');
    const personalTitle = 'Personal case with the same ID';
    running.cases.store.initialize();
    running.cases.store.insertCase({
      id,
      workspaceId: 'personal',
      title: personalTitle,
      ownerId: 'local',
      ticket: '',
      chatId: randomUUID(),
      at: new Date().toISOString(),
    });
    await invoke('syncNow', stamp);
    await invoke('setNotificationPreferences', {
      context: stamp,
      preferences: { question: false, 'handed-off': false },
    });
    await command({ kind: 'return-answer', caseId: id });
    const returnedAnswer = `[...document.querySelectorAll('section[aria-label="My Work"] li')].find(row => row.textContent.includes('Answer ready to review'))?.querySelector('button')`;
    await evaluate(
      `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find(b => b.textContent.startsWith('My Work')).click()`,
    );
    await waitFor(`!!(${returnedAnswer})`);
    await click('Session troubleshooting');
    await click('Edit');
    const markdown = `document.querySelector('textarea[aria-label="Playbook Markdown"]')`;
    await waitFor(`!!${markdown}`);
    await evaluate(`(() => {
      const editor = ${markdown};
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, 'Unsaved My Work draft');
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await evaluate(`(${returnedAnswer}).click()`);
    await click('Keep editing');
    assert.equal(await evaluate(`${markdown}.value`), 'Unsaved My Work draft');
    await evaluate(`(${returnedAnswer}).click()`);
    await click('Discard changes');
    await waitFor(`document.body.textContent.includes('Back to My Work')`);
    await invoke('selectWorkspace', {
      kind: 'team',
      organizationId: config.organizationId,
      workspaceId: config.secondWorkspaceId,
    });
    await waitFor(
      `document.querySelector('main h1')?.textContent === 'My Work'`,
    );
    stamp = await context();
    assert.equal(stamp.context.workspaceId, config.secondWorkspaceId);
    await evaluate(
      `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find(b => b.textContent.startsWith('My Work')).click()`,
    );
    await waitFor(
      `document.querySelector('section[aria-label="My Work"] li')?.textContent.includes('Answer ready to review')`,
    );
    running.window.setContentSize(960, 640);
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await waitFor(`matchMedia('(prefers-color-scheme: ${theme})').matches`);
      assert(
        await evaluate(`(() => {
        const queue = document.querySelector('section[aria-label="My Work"]');
        return queue.clientWidth > 0 && queue.scrollWidth <= queue.clientWidth;
      })()`),
        `My Work fits at 960×640 in ${theme} mode`,
      );
    }
    nativeTheme.themeSource = 'system';
    running.window.setContentSize(1400, 950);
    const invalid = await evaluate(
      `window.supahelp.openCaseLink(${JSON.stringify({
        context: stamp,
        id,
        target: {
          organizationId: config.organizationId,
          workspaceId: randomUUID(),
        },
      })})`,
    );
    assert.equal(
      invalid.ok,
      false,
      'My Work cannot open an unexpected workspace',
    );
    const delayed = running.delayCaseLookup(id);
    const opening = evaluate(
      `window.supahelp.openCaseLink(${JSON.stringify({
        context: stamp,
        id,
        target: {
          organizationId: config.organizationId,
          workspaceId: config.workspaceId,
        },
      })})`,
    );
    await delayed.started;
    try {
      await invoke('selectWorkspace', {
        kind: 'team',
        organizationId: config.organizationId,
        workspaceId: config.workspaceId,
      });
    } finally {
      delayed.release();
    }
    assert.equal(
      (await opening).ok,
      false,
      'a stale lookup cannot open a case',
    );
    assert.equal((await invoke('getAccount')).pendingCaseLink, undefined);
    await invoke('selectWorkspace', {
      kind: 'team',
      organizationId: config.organizationId,
      workspaceId: config.secondWorkspaceId,
    });
    await waitFor(`!!(${returnedAnswer})`);
    const pressEnter = async (target) => {
      running.window.focus();
      running.window.webContents.focus();
      await evaluate(`(${target}).focus()`);
      assert.equal(
        await evaluate(`document.activeElement === (${target})`),
        true,
      );
      running.window.webContents.sendInputEvent({
        type: 'keyDown',
        keyCode: 'Enter',
      });
      running.window.webContents.sendInputEvent({
        type: 'char',
        keyCode: '\r',
      });
      running.window.webContents.sendInputEvent({
        type: 'keyUp',
        keyCode: 'Enter',
      });
    };
    await pressEnter(returnedAnswer);
    await waitFor(`document.body.textContent.includes('Back to My Work')`);
    assert.equal(
      await evaluate(
        `document.body.textContent.includes(${JSON.stringify(personalTitle)})`,
      ),
      false,
    );
    stamp = await context();
    assert.equal(stamp.context.workspaceId, config.workspaceId);
    const answerReview = `document.querySelector('button[aria-label^="Mark answer reviewed"]')`;
    await waitFor(`${answerReview}?.disabled === false`);
    await pressEnter(
      `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Back to My Work')`,
    );
    await waitFor(`!!(${returnedAnswer})`);
    await running.close();
    running = undefined;
    await boot('owner', config.secondWorkspaceId);
    await waitFor(`!!(${returnedAnswer})`);
    await evaluate(`${returnedAnswer}.click()`);
    await waitFor(`${answerReview}?.disabled === false`);
    stamp = await context();
    assert.equal(stamp.context.workspaceId, config.workspaceId);
    assert.ok(
      (await invoke('getCases', stamp)).cases.some(
        (record) => record.id === id,
      ),
    );
    await evaluate(`${answerReview}.click()`);
    await waitFor(`!${answerReview}`);
    const workPage = await evaluate(
      `window.supahelp.listMyWork(${JSON.stringify(stamp)}, { bucket: 'needs-me' })`,
    );
    assert.equal(workPage.ok, true);
    assert.equal(workPage.value.state, 'ready');
    assert.equal(
      workPage.value.page.rows.some((row) =>
        row.reasons.some((reason) => reason.kind === 'returned-answer'),
      ),
      false,
    );
    console.log(
      'PASS: a muted returned answer opens across workspaces, survives a restart and clears on review.',
    );
    const added = await invoke('editCaseEntry', {
      context: stamp,
      caseId: id,
      requestId: randomUUID(),
      action: 'add',
      value: {
        section: 'summary',
        kind: 'text',
        text: 'PACKAGED_PRIVATE_MARKER',
      },
    });
    await invoke('syncNow', stamp);
    await invoke('editCaseEntry', {
      context: stamp,
      caseId: id,
      requestId: randomUUID(),
      action: 'add',
      value: { section: 'problem', kind: 'text', text: 'Check the invoice' },
    });
    await invoke('syncNow', stamp);
    const changeLog = `[...document.querySelectorAll('summary')].find(summary => summary.textContent.includes('Change log'))`;
    await waitFor(`!!${changeLog}`);
    await evaluate(`${changeLog}.click()`);
    const reverse = async (label) => {
      const button = `document.querySelector('button[aria-label="${label} change ${added.changeId}"]')`;
      await waitFor(`${button}?.disabled === false`);
      await evaluate(`${button}.click()`);
      await invoke('syncNow', stamp);
    };
    const readSharedCase = async () =>
      (await invoke('getCases', stamp)).cases.find(
        (record) => record.id === id,
      );
    await reverse('Undo');
    let record = await readSharedCase();
    assert.equal(
      record.entries.some((entry) => entry.id === added.entryId),
      false,
    );
    assert.ok(
      record.changes.find((change) => change.id === added.changeId).undoneAt,
    );
    await reverse('Redo');
    record = await readSharedCase();
    assert.equal(
      record.entries.find((entry) => entry.id === added.entryId).text,
      'PACKAGED_PRIVATE_MARKER',
    );
    assert.equal(
      record.changes.find((change) => change.id === added.changeId).undoneAt,
      undefined,
    );
    console.log(
      'PASS: the packaged desktop reverses and reapplies a synced Team addition.',
    );
    const requestMenu = `document.querySelector('[aria-label="Case properties"] button[title="Workspace"]')`;
    await waitFor(`!!(${requestMenu})`);
    await evaluate(`(${requestMenu}).click()`);
    const workspaceOptions = `document.getElementById((${requestMenu}).getAttribute('popovertarget'))`;
    await waitFor(
      `(${workspaceOptions}).textContent.includes('Current workspace')`,
    );
    const receivingTeam = `[...(${workspaceOptions}).querySelectorAll('button')].find(button => button.textContent.trim() === 'Investigations')`;
    await waitFor(`!!(${receivingTeam})`);
    await evaluate(`(${receivingTeam}).click()`);
    await waitFor(
      `document.querySelector('dialog[open] h2')?.textContent === 'Send to another team'`,
    );
    const setRequestField = (selector, value) =>
      evaluate(`(() => {
      const field = document.querySelector('dialog[open] ' + ${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    })()`);
    assert.equal(
      await evaluate(
        `document.querySelector('dialog[open] select[required]').value`,
      ),
      config.secondWorkspaceId,
    );
    await setRequestField('select[required]', '');
    await setRequestField('input[required]', 'Check charge');
    await setRequestField('textarea', 'Check charge.');
    await click('Suggest a receiving team');
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('No clear match')`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('dialog[open] select[required]').value`,
      ),
      '',
    );
    await setRequestField('select[required]', config.secondWorkspaceId);
    await waitFor(
      `document.querySelector('dialog[open] select[required]').value === ${JSON.stringify(config.secondWorkspaceId)}`,
    );
    await setRequestField('select[required]', '');
    await setRequestField(
      'textarea',
      'Check duplicate charge settlement for synthetic@example.test. https://internal.example.test/case/12',
    );
    await click('Suggest a receiving team');
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('Team description · Duplicate charge settlement and invoice payments')`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('dialog[open] select[required]').value`,
      ),
      '',
    );
    assert.equal((await command('requests')).rows.length, 0);
    await click('Use suggested team');
    await click('Review request');
    await waitFor(
      `document.querySelector('dialog[open] h2')?.textContent === 'Review request'`,
    );
    assert(
      await evaluate(
        `document.querySelector('dialog[open]').innerText.includes('[EMAIL]. [LINK]')`,
      ),
    );
    assert(
      await evaluate(
        `!document.querySelector('dialog[open]').innerText.includes('synthetic@example.test')`,
      ),
    );
    running.window.setContentSize(960, 640);
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await waitFor(`matchMedia('(prefers-color-scheme: ${theme})').matches`);
      const reviewLayout = await evaluate(`(() => {
        const dialog = document.querySelector('dialog[open]');
        return {
          fits: dialog.clientWidth > 0 && dialog.scrollWidth <= dialog.clientWidth,
          focus: dialog.contains(document.activeElement),
        };
      })()`);
      assert.deepEqual(
        reviewLayout,
        { fits: true, focus: true },
        `Request review at 960×640 in ${theme}`,
      );
    }
    await command('drop-request-acknowledgement');
    await click('Send request');
    await waitFor(
      `document.querySelector('dialog[open] [role="alert"]')?.innerText.length > 0`,
    );
    assert.equal((await command('requests')).rows.length, 1);
    await click('Retry same request');
    await waitFor(
      `[...document.querySelectorAll('[role="status"]')].some(node => node.textContent === 'Request sent')`,
    );
    assert.deepEqual((await command('requests')).rows, [
      {
        title: 'Check charge',
        brief: 'Check duplicate charge settlement for [EMAIL]. [LINK]',
        evidence: [],
      },
    ]);
    nativeTheme.themeSource = 'system';
    running.window.setContentSize(1400, 950);
    console.log(
      'PASS: packaged request review shows masked text and retries the same delivery.',
    );
    await running.close();
    running = undefined;
    await command('remove');
    await boot('person', config.secondWorkspaceId);
    await waitFor(
      `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Team requests 1')`,
    );
    await click('Team requests 1');
    await evaluate(
      `[...document.querySelectorAll('dialog[open] li button')].find(b => b.textContent.includes('Check charge')).click()`,
    );
    await waitFor(
      `document.querySelector('dialog[open] h2')?.textContent === 'Check charge'`,
    );
    assert(
      await evaluate(
        `!document.querySelector('dialog[open]').innerText.includes('PACKAGED_PRIVATE_MARKER')`,
      ),
    );
    await click('Claim request');
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('Return outcome')`,
    );
    await click('Open investigation');
    await waitFor(
      `document.body.textContent.includes('Private team investigation')`,
    );
    const chatsBeforeReturn = await invoke('getChats');
    const investigation = chatsBeforeReturn.chats.find(
      (chat) => chat.requestInvestigation,
    );
    assert.equal(
      investigation.requestInvestigation.workspaceId,
      config.secondWorkspaceId,
    );
    assert.equal(investigation.messages.length, 0);
    await click('Attach published Playbook');
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('Session troubleshooting')`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('dialog[open]').innerText.includes('Restricted specialist procedure')`,
      ),
      false,
    );
    await evaluate(
      `[...document.querySelectorAll('dialog[open] li button')].find(b => b.textContent.includes('Session troubleshooting')).click()`,
    );
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('Flush the session cache.')`,
    );
    await click('Attach this version');
    await waitFor(
      `document.body.textContent.includes('Published Playbook · Version 1')`,
    );
    assert.equal(
      (await command({ kind: 'republish-guide' })).publication.ref.version,
      2,
    );
    const sendInvestigationMessage = async (text) => {
      const reply = await evaluate(
        `window.supahelp.sendMessage(${JSON.stringify({ chatId: investigation.id, text })}, ${JSON.stringify(stamp)})`,
      );
      assert.equal(reply.ok, true, reply.error);
    };
    stamp = await context();
    await sendInvestigationMessage('read organization guide');
    await waitFor(
      `document.body.textContent.includes('Organization version 1: Flush the session cache.')`,
    );
    await sendInvestigationMessage('search restricted procedure');
    await waitFor(
      `document.body.textContent.includes('Restricted Playbook matches: 0')`,
    );
    await click('Back to My Work');
    await waitFor(
      `[...document.querySelectorAll('section[aria-label="My Work"] li button')].some(b => b.textContent.includes('Check charge'))`,
    );
    await evaluate(
      `[...document.querySelectorAll('section[aria-label="My Work"] li button')].find(b => b.textContent.includes('Check charge')).click()`,
    );
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('Return outcome')`,
    );
    await click('Return outcome');
    await setRequestField(
      'textarea',
      'The payment settled. Reach out to synthetic@example.test.',
    );
    await click('Review message');
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('[EMAIL]')`,
    );
    await click('Return outcome');
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('Work request · Returned')`,
    );
    await click('Suggest a Playbook improvement');
    await waitFor(
      `document.querySelector('dialog[open] select')?.options.length === 2`,
    );
    const proposalOption = await evaluate(
      `document.querySelector('dialog[open] select').options[1].value`,
    );
    await setRequestField('select', proposalOption);
    await setRequestField('textarea', 'Verify that the cache was cleared.');
    await click('Review suggestion');
    await click('Send to maintainer');
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('Improvement sent to the Playbook maintainer.')`,
    );
    console.log(
      'PASS: reviewed organization Playbook remains pinned in chat and the restricted procedure is excluded.',
    );
    await evaluate(
      `[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent === 'Close').click()`,
    );
    await waitFor(
      `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Queue metrics')`,
    );
    await click('Queue metrics');
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('1 of 1 initial requests')`,
    );
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('Average time to return')`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('dialog[open]').innerText.includes('Check charge')`,
      ),
      false,
    );
    console.log(
      'PASS: routing suggestions preserve manual selection, wait for review, and report aggregate queue metrics.',
    );
    await running.close();
    running = undefined;
    await command('rejoin');
    await boot('owner');
    await waitFor(
      `[...document.querySelectorAll('section[aria-label="My Work"] li button')].some(b => b.textContent.includes('Team outcome ready to review'))`,
    );
    await evaluate(
      `[...document.querySelectorAll('section[aria-label="My Work"] li button')].find(b => b.textContent.includes('Team outcome ready to review')).click()`,
    );
    await waitFor(
      `document.querySelector('dialog[open]')?.innerText.includes('The payment settled. Reach out to [EMAIL].')`,
    );
    await click('Mark outcome reviewed');
    await waitFor(
      `!document.querySelector('dialog[open]') && !document.body.textContent.includes('Team outcome ready to review')`,
    );
    await evaluate(
      `document.querySelector('section[aria-label="My Work"] li button').click()`,
    );
    await waitFor(`document.body.textContent.includes('Back to My Work')`);
    stamp = await context();
    console.log(
      'PASS: specialist claims and returns without home access; the owner reviews the outcome in My Work.',
    );
    const statusMenu = `document.querySelector('button[title="Look up status"]')`;
    await waitFor(`!!${statusMenu}`);
    await evaluate(`${statusMenu}.click()`);
    await click('Verifying fix');
    await waitFor(`${statusMenu}?.textContent.includes('Verifying fix')`);
    await invoke('syncNow', stamp);
    const resolveButton = (label) =>
      `[...document.querySelectorAll('section[aria-label="Resolve and Playbooks"] button')].find(b => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled)`;
    assert.equal(
      await evaluate(`!!${resolveButton('Draft Resolution')}`),
      false,
    );
    await waitFor(
      `!!document.querySelector('main textarea:not([aria-label])')`,
    );
    await evaluate(`(() => {
      const el = document.querySelector('main textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, 'Draft a resolution for this case and show it for my review.');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const send = `document.querySelector('main button[aria-label="Send"]')`;
    await waitFor(`${send}?.disabled === false`);
    await evaluate(`${send}.click()`);
    const review = `document.querySelector('main section[aria-label="Resolution draft"]')`;
    await waitFor(`${review}?.innerText.includes('Confirm Resolve')`);
    assert.equal(
      await evaluate(`!!document.querySelector('dialog[open]')`),
      false,
    );
    assert.ok(
      await evaluate(
        `${review}.innerText.includes('Corrected the duplicate retry.')`,
      ),
    );
    assert.equal((await invoke('getCases', stamp)).cases[0].status, 'verify');
    console.log(
      'PASS: shared case dropdown saves Verifying fix and keeps it while drafting resolution.',
    );
    await click('Decide later');
    await waitFor(`${review}?.innerText.includes('Review draft')`);
    await click('Review draft');
    await waitFor(
      `${review}?.innerText.includes('Corrected the duplicate retry.')`,
    );
    await click('Confirm Resolve');
    await waitFor(`!!${resolveButton('Reopen case')}`);
    const book = await invoke('savePlaybookDraft', {
      context: stamp,
      version: 0,
      content: {
        title: 'Shared packaged Playbook',
        markdown: '## Tested steps\n\nUse the confirmed screenshot.',
      },
    });
    const pixels = Buffer.from([0, 0, 0, 255]);
    const staged = running.screenshots.stage(
      book.id,
      nativeImage.createFromBitmap(pixels, { width: 1, height: 1 }).toPNG(),
    );
    const confirmed = await invoke('confirmPlaybookScreenshot', {
      context: stamp,
      id: book.id,
      version: book.version,
      screenshotId: staged.id,
    });
    await invoke('publishPlaybook', {
      context: stamp,
      id: book.id,
      version: confirmed.version,
    });
    await invoke('syncNow', stamp);
    const ownerId = stamp.accountId;
    await running.close();
    running = undefined;
    await boot('person');
    stamp = await context();
    const cases = await invoke('getCases', stamp);
    assert.equal(cases.cases[0].id, id);
    assert.equal(
      cases.cases[0].entries.find((entry) => entry.section === 'summary').text,
      'PACKAGED_PRIVATE_MARKER',
    );
    assert.equal(cases.cases[0].status, 'done');
    assert.equal(
      cases.cases[0].entries.find((e) => e.section === 'resolution').text,
      'Corrected the duplicate retry.',
    );
    assert.equal(
      (await invoke('getPlaybooks', { context: stamp })).resolutions.length,
      0,
    );
    // The case is resolved, so it is listed under the Resolved filter.
    const caseNavigation = `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find(b => b.textContent.startsWith('Cases'))`;
    await waitFor(`!!(${caseNavigation})`);
    await evaluate(`(${caseNavigation}).click()`);
    const resolved = `[...document.querySelectorAll('aside[aria-label="Filter by status"] button')].find(b => b.textContent.startsWith('Resolved'))`;
    await waitFor(`!!${resolved}`);
    await evaluate(`${resolved}.click()`);
    const caseFilter = `document.querySelector('button[title="Filter cases"]')`;
    await waitFor(`!!${caseFilter}`);
    await evaluate(`${caseFilter}.click()`);
    await click('All cases');
    const sharedCase = `[...document.querySelectorAll('main section button')].find(b => b.textContent.includes('Untitled case'))`;
    await waitFor(`!!${sharedCase}`);
    await evaluate(`${sharedCase}.click()`);
    await waitFor(`!!document.querySelector('[aria-label="Case properties"]')`);
    await waitFor(
      `document.querySelector('#case-sec-problem')?.textContent.includes('Check the invoice')`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('#case-sec-problem').previousElementSibling.textContent.trim()`,
      ),
      'Request',
    );
    assert.equal(await evaluate(`!!${resolveButton('Reopen case')}`), false);
    const books = await invoke('getPlaybooks', { context: stamp });
    const syncedBook = books.playbooks.find((item) => item.id === book.id);
    assert.ok(syncedBook);
    assert.equal(syncedBook.draft, undefined);
    const shot = await invoke('getPlaybookScreenshot', {
      context: stamp,
      id: book.id,
      screenshotId: staged.id,
    });
    assert.equal(shot.confirmed, true);
    await running.close();
    running = undefined;
    await boot('owner');
    stamp = await context();
    assert.equal(
      (await invoke('getCases', stamp)).cases[0].entries.find(
        (entry) => entry.section === 'summary',
      ).text,
      'PACKAGED_PRIVATE_MARKER',
    );
    for (const file of readdirSync(
      join(directory, 'owner', 'team', ownerId, config.workspaceId),
    ))
      if (file !== 'key.enc')
        assert(
          !readFileSync(
            join(directory, 'owner', 'team', ownerId, config.workspaceId, file),
          ).includes(Buffer.from('PACKAGED_PRIVATE_MARKER')),
        );
    const hidden = await invoke('flagSharedDocument', {
      context: stamp,
      id: book.id,
    });
    assert(hidden.hidden.includes(book.id));
    await invoke('correctSharedDocument', {
      context: stamp,
      id: book.id,
      title: 'Reviewed correction',
      text: 'Reviewed replacement without images',
    });
    const corrected = (
      await invoke('getPlaybooks', { context: stamp })
    ).playbooks.find((p) => p.id === book.id);
    assert.equal(
      corrected.published.markdown,
      'Reviewed replacement without images',
    );
    assert.equal(corrected.history.length, 0);
    const removedImage = await evaluate(
      `window.supahelp.getPlaybookScreenshot(${JSON.stringify({ context: stamp, id: book.id, screenshotId: staged.id })})`,
    );
    assert.equal(removedImage.ok, false);
    await evaluate(
      `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find(b => b.textContent.startsWith('My Work')).click()`,
    );
    await waitFor(
      `document.querySelector('section[aria-label="My Work"]')?.textContent.includes('Nothing in Needs me.')`,
    );
    const replyButton = `[...document.querySelectorAll('section[aria-label="My Work"] li button')].find(b => b.textContent.includes('New customer reply'))`;
    assert.equal(await evaluate(`!!${replyButton}`), false);
    // The fixture writes the verified event directly after this queue is open.
    // Exercise the foreground refresh rather than waiting for the 30s interval.
    const observed = { kind: 'observe-customer-reply', caseId: id };
    assert.deepEqual((await command(observed)).case, {
      request_key: 'zd:example:47',
      status: 'done',
    });
    const refreshStarted = performance.now();
    await evaluate(`{
      const section = document.querySelector('section[aria-label="My Work"]');
      window.workBlank = false;
      window.workObserver = new MutationObserver(() => {
        if (!section.textContent.includes('Nothing in Needs me.') &&
            !section.textContent.includes('New customer reply')) window.workBlank = true;
      });
      window.workObserver.observe(section, { childList: true, subtree: true });
      window.dispatchEvent(new Event('focus'));
    }`);
    await waitFor(`!!${replyButton}`);
    assert.equal(
      await evaluate('window.workObserver.disconnect(); window.workBlank'),
      false,
      'My Work went blank while refreshing',
    );
    console.log(
      `Zendesk fixture reply visible ${Math.round(performance.now() - refreshStarted)} ms after focus refresh.`,
    );
    await evaluate(`${replyButton}.click()`);
    await waitFor(
      `document.querySelector('dialog[open] h2')?.textContent === 'Review customer reply'`,
    );
    await click('Mark reply reviewed');
    await waitFor(
      `!document.querySelector('dialog[open]') && !(${replyButton})`,
    );
    assert.deepEqual((await command(observed)).case, {
      request_key: 'zd:example:47',
      status: 'done',
    });
    const observedPage = await evaluate(
      `window.supahelp.listMyWork(${JSON.stringify(stamp)}, {bucket:'needs-me',requests:true})`,
    );
    assert(observedPage.ok);
    assert(
      !observedPage.value.page.rows.some((row) =>
        row.reasons.some((reason) => reason.kind === 'customer-reply'),
      ),
    );
    assert.equal(
      (await invoke('getCases', stamp)).cases.filter(
        (record) => record.id === id,
      ).length,
      1,
    );
    console.log(
      'PASS: a Zendesk reply on the original resolved case is reviewed once after a replay.',
    );
    await evaluate(
      `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find(b => b.textContent.startsWith('Cases')).click()`,
    );
    await waitFor(
      `[...document.querySelectorAll('main button')].some(b => b.textContent.trim() === 'Create case')`,
    );
    const casesBeforeTransfer = new Set(
      (await invoke('getCases', stamp)).cases.map(({ id }) => id),
    );
    await click('Create case');
    const transferSection = `document.querySelector('section[aria-label="Ownership transfers"]')`;
    await waitFor(`!!${transferSection}?.querySelector('select')`);
    const offeredCase = (await invoke('getCases', stamp)).cases.find(
      ({ id }) => !casesBeforeTransfer.has(id),
    );
    assert.ok(offeredCase);
    await evaluate(`(() => {
      const select = ${transferSection}.querySelector('select');
      select.value = ${JSON.stringify(config.personId)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click('Offer ownership');
    await waitFor(
      `${transferSection}?.innerText.includes('Awaiting acceptance')`,
    );
    assert.equal(
      (await invoke('getCases', stamp)).cases.find(
        ({ id }) => id === offeredCase.id,
      ).ownerId,
      stamp.accountId,
    );
    await running.close();
    running = undefined;
    await boot('person');
    stamp = await context();
    await waitFor(
      `[...document.querySelectorAll('summary')].some(s => s.textContent.includes('Ownership transfers') && s.textContent.includes('pending'))`,
    );
    await evaluate(
      `[...document.querySelectorAll('summary')].find(s => s.textContent.includes('Ownership transfers')).click()`,
    );
    await click('Accept ownership');
    await click('Confirm acceptance');
    await waitFor(`${transferSection}?.innerText.includes('Accepted')`);
    await invoke('syncNow', stamp);
    const newOwner = (await invoke('getCases', stamp)).cases.find(
      ({ id }) => id === offeredCase.id,
    );
    assert.equal(newOwner.ownerId, stamp.accountId);
    assert.equal(newOwner.workspaceId, config.workspaceId);
    assert.equal(newOwner.ownerRevision, (offeredCase.ownerRevision ?? 0) + 1);
    assert.ok(newOwner.contributorIds.includes(offeredCase.ownerId));
    await running.close();
    running = undefined;
    await boot('owner');
    stamp = await context();
    const following = await evaluate(
      `window.supahelp.listMyWork(${JSON.stringify(stamp)}, {bucket:'following',requests:true})`,
    );
    assert(
      following.ok &&
        following.value.page.rows.some(
          ({ caseId }) => caseId === offeredCase.id,
        ),
    );
    console.log(
      'PASS: ownership stays with the sender until acceptance and the former owner follows the case.',
    );
    await command('expire');
    await invoke('syncNow', stamp);
    await invoke('syncNow', stamp);
    const denied = await evaluate(
      `window.supahelp.createTeamCase(${JSON.stringify(stamp)})`,
    );
    assert.equal(denied.ok, false);
    await running.close();
    running = undefined;
    await boot('person');
    stamp = await context();
    await command('remove');
    await invoke('syncNow', stamp);
    assert.equal((await invoke('getCases', stamp)).cases.length, 0);
    console.log(
      'PASS packaged renderer/preload: two profiles, shared case, shared resolution, explicit Playbook Publish, private confirmed screenshot, OS-encrypted restart, expiry and removal',
    );
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
    if (running) await running.close();
    if (cloud) {
      const exited = new Promise((r) => cloud.once('exit', r));
      cloud.disconnect();
      await exited;
    }
    const removeOptions = {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    };
    if (process.platform === 'win32') {
      // Chromium keeps the Windows userData directory open until Electron exits.
      spawn(
        'node',
        [
          '-e',
          `setTimeout(() => require('node:fs').rmSync(process.argv[1], ${JSON.stringify(removeOptions)}), 1500)`,
          directory,
        ],
        { detached: true, windowsHide: true, stdio: 'ignore' },
      ).unref();
    } else {
      rmSync(directory, removeOptions);
    }
    app.exit(process.exitCode ?? 0);
  }
});
