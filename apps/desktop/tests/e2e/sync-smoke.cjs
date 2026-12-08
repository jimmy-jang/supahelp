process.env.SUPAHELP_DISABLE_SUBSCRIPTIONS = '1';
const assert = require('node:assert/strict');
const { app, nativeImage } = require('electron');
const { fork } = require('node:child_process');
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
const timer = setTimeout(() => {
  console.error('Sync native smoke timed out');
  app.exit(1);
}, 120000);
const command = (command) =>
  new Promise((resolve, reject) => {
    const id = ++serial;
    waiting.set(id, { resolve, reject });
    cloud.send({ id, command });
  });
app.whenReady().then(async () => {
  try {
    cloud = fork(
      resolve(root, '../../../supahelp-api/services/api/tests/sync-cloud.mjs'),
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
      `Supahelp-${process.platform}-${process.arch}/Supahelp.app/Contents/Resources/app.asar`,
    );
    const boot = async (token) => {
      console.log(`Opening independent ${token} profile`);
      running = await require(join(tmpdir(), 'supahelp-sync-e2e/app.cjs')).boot(
        join(directory, token),
        packaged,
        config.origin,
        token,
        config.workspaceId,
        config.organizationId,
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
        `document.querySelector('main h1')?.textContent.startsWith('Good ')`,
      ),
    );
    assert(
      await evaluate(`!document.body.textContent.includes('Shared workspace')`),
    );
    const click = (label) =>
      evaluate(
        `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`,
      );
    const waitFor = async (expression) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (await evaluate(expression)) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail(`Timed out: ${expression}`);
    };
    const teamHome = `document.querySelector('main h1')?.textContent.startsWith('Good ') && document.body.textContent.includes('New personal chat')`;
    const composer = `!!document.querySelector('main textarea[placeholder="Ask anything, or paste a ticket link…"]')`;
    // Personal chat works inside a team workspace.
    await waitFor(teamHome);
    await waitFor(composer);
    assert.equal((await context()).context.kind, 'team');
    await click('Settings');
    await waitFor(
      `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Workspace')`,
    );
    await click('Workspace');
    await waitFor(
      `document.querySelector('[data-settings-scroll] h1')?.textContent === 'Workspace'`,
    );
    await click('Open');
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
    await evaluate(
      `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find(b=>b.textContent.startsWith('Cases')).click()`,
    );
    const resolved = `[...document.querySelectorAll('aside[aria-label="Filter by status"] button')].find(b => b.textContent.startsWith('Resolved'))`;
    await waitFor(`!!${resolved}`);
    await evaluate(`${resolved}.click()`);
    await evaluate(
      `document.querySelector('button[title="Filter cases"]').click()`,
    );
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
    assert.equal(books.playbooks[0].id, book.id);
    assert.equal(books.playbooks[0].draft, undefined);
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
      'PASS packaged renderer/preload: two profiles, masked shared case, shared resolution, explicit Playbook Publish, private confirmed screenshot, OS-encrypted restart, expiry and removal',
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
    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
    app.exit(process.exitCode ?? 0);
  }
});
