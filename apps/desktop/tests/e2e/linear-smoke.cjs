process.env.SUPAHELP_DISABLE_SUBSCRIPTIONS = '1';
process.env.SUPAHELP_OUTLOOK_CLIENT_ID = 'fixture-outlook-desktop';
const assert = require('node:assert/strict');
const { app, nativeTheme } = require('electron');
const { mkdtempSync, rmSync, chmodSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { tmpdir } = require('node:os');
const root = resolve(__dirname, '../..');
const profile = mkdtempSync(join(tmpdir(), 'linear-ui-'));
app.setPath('userData', profile);
const timeout = setTimeout(() => {
  console.error('Linear UI E2E timed out');
  app.exit(1);
}, 60000);
app.whenReady().then(async () => {
  let fixture;
  let zendesk;
  let customApi;
  let running;
  const realFetch = globalThis.fetch;
  const outlookConsents = [];
  try {
    const { linearFixture } = await import(
      pathToFileURL(join(root, 'tests/support/linear-server.mjs')).href
    );
    const linearDraftOnly = process.argv.includes('--linear-draft-only');
    fixture = await linearFixture({ drafts: linearDraftOnly });
    const { zendeskFixture } = await import(
      pathToFileURL(join(root, 'tests/support/zendesk-server.mjs')).href
    );
    zendesk = await zendeskFixture();
    const executable = join(root, 'tests/support/linear-codex.mjs');
    chmodSync(executable, 0o700);
    writeFileSync(
      join(profile, 'models.json'),
      JSON.stringify({
        selected: { provider: 'chatgpt', model: 'fixture-model' },
      }),
    );
    running = await require(join(tmpdir(), 'supahelp-linear-e2e/app.cjs')).boot(
      profile,
      join(
        root,
        `out/Supahelp-${process.platform}-${process.arch}/Supahelp.app/Contents/Resources/app.asar`,
      ),
      executable,
      fixture.endpoint,
      async (url) => {
        const authorization = new URL(url);
        if (authorization.hostname !== 'login.microsoftonline.com')
          return fixture.authorize(url);
        outlookConsents.push(authorization.searchParams.get('scope'));
        const callback = new URL(
          authorization.searchParams.get('redirect_uri'),
        );
        callback.searchParams.set(
          'state',
          authorization.searchParams.get('state'),
        );
        callback.searchParams.set('code', 'outlook-fixture-code');
        const response = await realFetch(callback);
        assert.equal(response.status, 200);
        await response.text();
      },
      zendesk.origin,
      (url) => zendesk.authorize(url),
    );
    const evaluate = (expression) =>
      running.window.webContents
        .executeJavaScript(expression)
        .catch((error) => {
          throw Error(`Renderer fixture failed: ${expression}`, {
            cause: error,
          });
        });
    const waitFor = async (expression) => {
      for (let i = 0; i < 200; i++) {
        if (await evaluate(expression)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw Error(`Timed out: ${expression}`);
    };
    const click = (text) =>
      evaluate(
        `[...document.querySelectorAll('button')].find(button=>button.textContent.trim()===${JSON.stringify(text)}).click()`,
      );
    // Settings has no chat sidebar: leave it through the rail's Home.
    const goHome = () =>
      evaluate(
        `[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find(button=>button.textContent.trim()==='Home').click()`,
      );
    const openTool = async (id) => {
      // Once something is connected, the catalog sits behind Add connection.
      await evaluate(
        `void (document.querySelector('[data-tool="${id}"]') || [...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Add connection')?.click())`,
      );
      await waitFor(`!!document.querySelector('[data-tool="${id}"]')`);
      await evaluate(`document.querySelector('[data-tool="${id}"]').click()`);
    };
    const input = (label, value) =>
      evaluate(
        `(() => { const el=document.querySelector('input[aria-label="${label}"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true})); })()`,
      );
    await waitFor(
      `!!window.supahelp && !!document.querySelector('nav[aria-label="Workspace"]') && !!document.querySelector('textarea')`,
    );
    if (linearDraftOnly) {
      await waitFor(
        `window.supahelp.getAccount().then(a => a.ok && window.supahelp.getChats(a.value.context)).then(r => r.ok)`,
      );
      const connection = await evaluate(
        `window.supahelp.connectLinear('write')`,
      );
      assert.equal(connection.ok, true, connection.error);
      await evaluate(
        `(() => { const el = document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, 'Draft a Linear issue'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`,
      );
      await waitFor(
        `!document.querySelector('button[aria-label="Send"]').disabled`,
      );
      await evaluate(
        `document.querySelector('button[aria-label="Send"]').click()`,
      );
      const edit = `[...document.querySelectorAll('button')].some(b => b.textContent === 'Edit draft' && !b.disabled)`;
      await waitFor(edit);
      await click('Edit draft');
      const description = `document.querySelector('textarea[aria-label="Description"]')`;
      assert.equal(
        await evaluate(
          `${description}?.closest('dd')?.previousElementSibling.textContent`,
        ),
        'Description',
      );
      assert.equal(
        await evaluate(
          `${description}.closest('section').querySelectorAll('textarea').length`,
        ),
        1,
      );
      assert.equal(
        await evaluate(`${description}.value`),
        'Expected: order completes.\nObserved: checkout failed.',
      );
      await input('Title', 'Discarded title');
      await click('Cancel');
      await waitFor(edit);
      assert.ok(
        await evaluate(
          `document.body.textContent.includes('Investigate checkout')`,
        ),
      );
      await click('Edit draft');
      const team = `document.querySelector('select[aria-label="Team"]')`;
      await waitFor(`!!${team}?.querySelector('option[value="ENG"]')`).catch(
        async (error) => {
          const lookup = await evaluate(`(async () => {
          const account = (await window.supahelp.getAccount()).value;
          const { chats } = (await window.supahelp.getChats(account.context)).value;
          const chat = chats.find((item) => item.connectorDraft);
          return window.supahelp.getConnectorDraftTeams({ chatId: chat.id, version: chat.connectorDraft.version });
        })()`);
          throw Error(
            `The Linear teams picker did not load: ${JSON.stringify(lookup)}`,
            {
              cause: error,
            },
          );
        },
      );
      assert.equal(await evaluate(`${team}.value`), 'SUP');
      const expected = {
        team: 'ENG',
        title: 'Fix checkout timeouts',
        description: 'Checkout times out on submission.\nCheck payment logs.',
        priority: 3,
      };
      await input('Title', expected.title);
      await evaluate(
        `(() => {
          const el = ${description};
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(expected.description)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          const team = ${team};
          team.value = 'ENG';
          team.dispatchEvent(new Event('change', { bubbles: true }));
        })()`,
      );
      await click('Save draft');
      await waitFor(edit);
      assert.equal(fixture.mutations.length, 0);
      const draftCount = `[...document.querySelectorAll('main h2')].filter(h => /issue draft$/i.test(h.textContent)).length`;
      const receiptCount = `document.querySelectorAll('main [data-connection-action-id]').length`;
      for (let cycle = 0; cycle < 3; cycle++) {
        await click('Review action');
        await waitFor(
          `document.body.textContent.includes('Approve Linear action')`,
        );
        assert.equal(await evaluate(`${draftCount} + ${receiptCount}`), 1);
        await click('Cancel action');
        await waitFor(edit);
        assert.equal(await evaluate(draftCount), 1);
        assert.equal(await evaluate(receiptCount), 0);
        assert.equal(fixture.mutations.length, 0);
      }
      const cancelled = await evaluate(
        `window.supahelp.getLinear().then(r => r.value.actions.filter(a => a.status === 'cancelled').map(a => a.draftReview?.version))`,
      );
      assert.equal(cancelled.length, 3);
      assert.ok(
        cancelled.every((version) => version === cancelled[0] && version > 0),
      );
      await click('Review action');
      await waitFor(
        `document.body.textContent.includes('Approve Linear action')`,
      );
      for (const value of Object.values(expected))
        assert.ok(
          await evaluate(
            `[...document.querySelectorAll('section[aria-label="Linear actions"] dd')].some(dd => dd.textContent === ${JSON.stringify(String(value))})`,
          ),
        );
      assert.equal(fixture.mutations.length, 0);
      await click('Approve Linear action');
      await waitFor(`document.body.textContent.includes('Verified')`);
      assert.equal(await evaluate(`${draftCount} + ${receiptCount}`), 1);
      assert.deepEqual(fixture.mutations, [expected]);
      // Simulate reopening history that contains both pre-upgrade attempts
      // and an independent receipt for the same tool and inputs.
      const { value: saved } = await evaluate('window.supahelp.getLinear()');
      const independent = {
        ...saved.actions[0],
        id: 'independent-action',
        draftReview: null,
        message: 'Independent connector action',
      };
      for (const action of saved.actions) delete action.draftReview;
      running.window.webContents.send('linear:changed', {
        ...saved,
        revision: saved.revision + 100,
        actions: [independent, ...saved.actions],
      });
      await waitFor(
        `document.body.textContent.includes('Independent connector action')`,
      );
      assert.equal(await evaluate(draftCount), 0);
      assert.equal(await evaluate(receiptCount), 2);
      console.log(
        'PASS: Linear draft stays in one card through review, cancellation and approval, including legacy history.',
      );
      return;
    }
    const runZendeskDraft = async () => {
      await evaluate(
        `(() => {const el=document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Prepare a draft for Zendesk ticket 123'); el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
      );
      await waitFor(
        `!document.querySelector('button[aria-label="Send"]').disabled`,
      );
      await evaluate(
        `document.querySelector('button[aria-label="Send"]').click()`,
      );
      const choice = `document.querySelector('main section[aria-label="Supa clarification"]')`;
      await waitFor(`!!${choice}?.querySelector('button:not([disabled])')`);
      assert.equal(
        await evaluate(
          `!!document.querySelector('main section[aria-label="Customer reply draft"]')`,
        ),
        false,
      );
      assert.ok(
        await evaluate(
          `${choice}.textContent.includes('Draft a public update for Zendesk ticket 123.')`,
        ),
      );
      await click('Customer reply');
      const replyDraft = `document.querySelector('main section[aria-label="Customer reply draft"]')`;
      await waitFor(
        `${replyDraft}?.innerText.includes('We are investigating checkout.')`,
      );
      assert.ok(await evaluate(`${replyDraft}.innerText.includes('Unsent')`));
      assert.equal(zendesk.writes.length, 0);
      await waitFor(
        `[...${replyDraft}.querySelectorAll('button')].some(b => b.textContent === 'Edit draft' && !b.disabled)`,
      );
      await click('Edit draft');
      const revisedReply = 'Hi,\n\nWe are checking the checkout settings.';
      await evaluate(
        `(() => { const el = document.querySelector('textarea[aria-label="Customer reply text"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(revisedReply)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`,
      );
      await click('Save draft');
      await waitFor(
        `[...${replyDraft}.querySelectorAll('p')].some(p => p.textContent === ${JSON.stringify(revisedReply)})`,
      );
      const followUp = 'Continue without checking the ticket';
      const sendPrompt = async (prompt) => {
        await evaluate(
          `(() => {const el=document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(prompt)}); el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
        );
        await waitFor(
          `!document.querySelector('button[aria-label="Send"]').disabled`,
        );
        await evaluate(
          `document.querySelector('button[aria-label="Send"]').click()`,
        );
      };
      const evidence = `[...document.querySelectorAll('main h2')].filter(h => h.textContent === 'Evidence').map(h => h.closest('section'))`;
      const position = (node, message) =>
        `(() => {
          const target = [...document.querySelectorAll('main p, main div.self-end')].find(el => el.textContent.trim() === ${JSON.stringify(message)});
          return target && (${node})?.compareDocumentPosition(target);
        })()`;
      const before = (node, message) =>
        `(${position(node, message)} & Node.DOCUMENT_POSITION_FOLLOWING) !== 0`;
      await sendPrompt(followUp);
      await waitFor(
        `document.body.textContent.includes('Continued without a ticket read.')`,
      );
      assert.ok(await evaluate(before(replyDraft, followUp)));

      await sendPrompt('Check Zendesk ticket 123 again');
      await waitFor(
        `document.body.textContent.includes('Checked the ticket again.')`,
      );
      assert.equal(await evaluate(`${evidence}.length`), 0);
      assert.ok((await evaluate('window.supahelp.disconnectZendesk()')).ok);
      await waitFor(
        `[...document.querySelectorAll('button')].some(b => b.textContent === 'Reconnect Zendesk' && !b.disabled)`,
      );
      await click('Reconnect Zendesk');
      await waitFor(
        `[...document.querySelectorAll('button')].some(b => b.textContent === 'Review and send' && !b.disabled)`,
      );
      assert.equal(zendesk.writes.length, 0);
      const zendeskCardCount = `document.querySelectorAll('main section[aria-label="Customer reply draft"], main section[aria-label="Zendesk actions"] [data-connection-action-id]').length`;
      for (let cycle = 0; cycle < 3; cycle++) {
        await click('Review and send');
        await waitFor(
          `document.body.textContent.includes('Approve Zendesk action')`,
        );
        assert.equal(await evaluate(zendeskCardCount), 1);
        await click('Cancel action');
        await waitFor(
          `[...${replyDraft}.querySelectorAll('button')].some(b => b.textContent === 'Review and send' && !b.disabled)`,
        );
        assert.equal(await evaluate(zendeskCardCount), 1);
        assert.equal(zendesk.writes.length, 0);
      }
      await click('Review and send');
      await waitFor(
        `document.body.textContent.includes('Approve Zendesk action')`,
      );
      assert.ok(
        await evaluate(
          `[...document.querySelectorAll('[aria-label="Zendesk actions"] dd')].some(dd => dd.textContent === ${JSON.stringify(revisedReply)})`,
        ),
      );
      assert.equal(zendesk.writes.length, 0);
      assert.ok(
        await evaluate(
          before(
            `document.querySelector('main [aria-label="Zendesk actions"]')`,
            followUp,
          ),
        ),
      );
      await click('Approve Zendesk action');
      await waitFor(`${replyDraft}.innerText.includes('Posted')`);
      assert.equal(await evaluate(zendeskCardCount), 1);
      assert.deepEqual(zendesk.comments, [
        { id: 1, body: revisedReply, public: true },
      ]);
      console.log(
        'PASS: Zendesk reply draft is visible, editable, cancellable, and posts the exact revised body after approval.',
      );
    };
    if (process.argv.includes('--zendesk-draft-only')) {
      await waitFor(
        `window.supahelp.getAccount().then(a => a.ok && window.supahelp.getChats(a.value.context)).then(r => r.ok)`,
      );
      const setup = await evaluate(
        `window.supahelp.connectZendesk({site:'acme',access:'write'})`,
      );
      assert.equal(setup.ok, true, setup.error);
      await runZendeskDraft();
      return;
    }
    const runOutlook = async () => {
      const outlookWrites = [];
      globalThis.fetch = async (target, options) => {
        const url = new URL(
          target instanceof Request ? target.url : String(target),
        );
        if (url.hostname === 'login.microsoftonline.com')
          return Response.json({
            access_token: 'outlook-fixture-token',
            scope: outlookConsents.at(-1),
          });
        if (url.hostname !== 'graph.microsoft.com')
          return realFetch(target, options);
        if (url.pathname === '/v1.0/me')
          return Response.json({
            id: 'microsoft-fixture-id',
            mail: 'jane@example.test',
          });
        const shared = '/v1.0/users/support%40example.test';
        if (
          url.pathname === `${shared}/mailFolders/inbox` ||
          url.pathname === '/v1.0/me/mailFolders/inbox'
        )
          return Response.json({ id: 'outlook-fixture-inbox' });
        assert.equal(url.pathname, `${shared}/sendMail`);
        assert.equal(options.method, 'POST');
        outlookWrites.push(JSON.parse(options.body));
        return new Response(null, { status: 202 });
      };
      await evaluate(
        'window.dispatchEvent(new KeyboardEvent("keydown", {key:",",metaKey:true}))',
      );
      await waitFor(
        `[...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Connections')`,
      );
      await click('Connections');
      await waitFor(`window.supahelp.getConnections().then(reply => reply.ok)`);
      await openTool('outlook');
      await waitFor(
        `!!document.querySelector('input[aria-label="Microsoft 365 shared mailbox address"]')`,
      );
      await input(
        'Microsoft 365 shared mailbox address',
        'support@example.test',
      );
      await click('Sign in with Microsoft');
      await waitFor(
        `document.body.textContent.includes('Shared mailbox support@example.test')`,
      ).catch((error) => {
        const outlook = running.connections
          .snapshot()
          .connections.find((item) => item.id === 'outlook');
        throw Error(
          `Outlook setup ended in ${outlook.state} after ${outlookConsents.length} consent requests. ${outlook.message ?? ''}`,
          { cause: error },
        );
      });
      assert.equal(outlookConsents.length, 2);
      await goHome();
      await waitFor(`!!document.querySelector('textarea')`);
      await evaluate(
        `(() => {const el=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Draft the checkout update with Outlook');el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
      );
      await waitFor(
        `!document.querySelector('button[aria-label="Send"]').disabled`,
      );
      await evaluate(
        `document.querySelector('button[aria-label="Send"]').click()`,
      );
      await waitFor(
        `[...document.querySelectorAll('button')].some(b => b.textContent === 'Review action' && !b.disabled)`,
      );
      assert.equal(outlookWrites.length, 0);
      assert.equal(
        await evaluate(
          `[...document.querySelectorAll('button')].some(b => b.textContent === 'Approve Outlook action')`,
        ),
        false,
      );
      await click('Edit draft');
      assert.equal(
        await evaluate(
          `document.querySelector('textarea[aria-label="Message"]')?.closest('dd')?.previousElementSibling.textContent`,
        ),
        'Message',
      );
      assert.equal(
        await evaluate(
          `document.querySelector('textarea[aria-label="Message"]').closest('section').querySelectorAll('textarea').length`,
        ),
        1,
      );
      await evaluate(
        `(() => {const el=document.querySelector('textarea[aria-label="Message"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Hello,\\nWe are checking checkout.');el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
      );
      await input('Subject', 'Updated checkout status');
      await click('Save draft');
      const reviewReady = `[...document.querySelectorAll('button')].some(b => b.textContent === 'Review action' && !b.disabled)`;
      const outlookDrafts = `[...document.querySelectorAll('main h2')].filter(h => /draft$/i.test(h.textContent)).length`;
      const outlookReceipts = `document.querySelectorAll('[aria-label="Outlook actions"] [data-connection-action-id]').length`;
      await waitFor(reviewReady);
      for (let cycle = 0; cycle < 2; cycle++) {
        await click('Review action');
        await waitFor(
          `document.body.textContent.includes('Approve Outlook action')`,
        );
        assert.equal(
          await evaluate(`${outlookDrafts} + ${outlookReceipts}`),
          1,
        );
        await click('Cancel action');
        await waitFor(reviewReady);
        assert.equal(await evaluate(outlookDrafts), 1);
        assert.equal(await evaluate(outlookReceipts), 0);
        assert.equal(outlookWrites.length, 0);
      }
      await click('Review action');
      await waitFor(
        `document.body.textContent.includes('Approve Outlook action')`,
      );
      for (const value of [
        'support@example.test',
        'customer@example.test',
        'colleague@example.test',
        'Updated checkout status',
        'Hello,\nWe are checking checkout.',
      ])
        assert.equal(
          await evaluate(
            `document.querySelector('section[aria-label="Outlook actions"] dl').textContent.includes(${JSON.stringify(value)})`,
          ),
          true,
        );
      assert.equal(outlookWrites.length, 0);
      await click('Approve Outlook action');
      await waitFor(
        `document.body.textContent.includes('Microsoft accepted the email for sending.')`,
      );
      assert.equal(outlookWrites.length, 1);
      assert.equal(outlookWrites[0].message.subject, 'Updated checkout status');
      assert.equal(
        outlookWrites[0].message.from.emailAddress.address,
        'support@example.test',
      );
      assert.equal(
        outlookWrites[0].message.body.content,
        'Hello,\nWe are checking checkout.',
      );
      globalThis.fetch = realFetch;
      console.log(
        'PASS: Outlook Settings → shared mailbox consent → chat preview → approved send → Microsoft acceptance',
      );
    };
    if (process.env.SUPAHELP_OUTLOOK_E2E_ONLY === '1') {
      await runOutlook();
      return;
    }
    await evaluate(
      'window.dispatchEvent(new KeyboardEvent("keydown", {key:",",metaKey:true}))',
    );
    await waitFor(
      `[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Connections')`,
    );
    await click('Connections');
    const definitions = (await evaluate('window.supahelp.getConnections()'))
      .value.connections;
    for (const definition of definitions) {
      if (definition.unavailable) continue;
      const search =
        definition.id === 'custom-mcp'
          ? 'MCP server'
          : definition.id === 'custom-api'
            ? 'REST API'
            : definition.name;
      await input('Search connections', search);
      await openTool(definition.id);
      const connectLabel =
        definition.id === 'outlook'
          ? 'Sign in with Microsoft'
          : `Connect ${definition.name}`;
      await waitFor(
        `[...document.querySelectorAll('button')].some(button=>button.textContent.trim()===${JSON.stringify(connectLabel)})`,
      );
      assert.equal(
        await evaluate(
          `document.querySelector('select[aria-label=${JSON.stringify(`${definition.name} access`)}]')?.value`,
        ),
        definition.readOnly ? undefined : 'Read + changes',
        `${definition.name}: default access`,
      );
      assert.equal(
        await evaluate(
          `[...document.querySelectorAll('button')].find(button=>button.textContent.trim()===${JSON.stringify(connectLabel)}).disabled`,
        ),
        !!definition.requiresSupahelpAccount,
        `${definition.name}: only hosted connections require Supahelp sign-in`,
      );
      if (definition.id === 'sumo-logic') {
        assert.equal(
          await evaluate(
            `[...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Open Sumo Logic’s setup guide')`,
          ),
          true,
        );
        assert.deepEqual(
          await evaluate(`(() => {
            const region = document.querySelector('select[aria-label="Account region"]');
            return { value: region.value, required: region.required, valid: region.validity.valid, options: [...region.options].map(option => option.value) };
          })()`),
          {
            value: '',
            required: true,
            valid: false,
            options: [
              '',
              'US1',
              'US2',
              'EU',
              'DE',
              'JP',
              'AU',
              'KR',
              'CA',
              'FED',
            ],
          },
        );
      }
      if (!definition.id.startsWith('custom-')) {
        assert.equal(
          definition.fields.some((field) =>
            ['clientId', 'clientSecret', 'redirectUri'].includes(field.key),
          ),
          false,
          `${definition.name}: developer setup must not be customer-facing`,
        );
      }
      if (['gmail', 'google-drive', 'github-issues'].includes(definition.id)) {
        assert.deepEqual(definition.fields, []);
        assert.equal(
          await evaluate(
            `!!document.querySelector('input[aria-label*="client"], input[aria-label*="token"]')`,
          ),
          false,
        );
        assert.equal(
          await evaluate(
            `document.body.innerText.includes('Sign in with ${definition.id === 'github-issues' ? 'GitHub' : 'Google'} in your browser')`,
          ),
          true,
        );
      }
      if (definition.id === 'custom-api')
        // Its setup form is not one input per stored field: the credential is optional and typed once.
        for (const label of ['Name', 'API base address'])
          assert.equal(
            await evaluate(
              `!!document.querySelector('input[aria-label=${JSON.stringify(label)}]')`,
            ),
            true,
            `${definition.name}: ${label}`,
          );
      for (const field of definition.id === 'custom-api'
        ? []
        : definition.fields) {
        assert.equal(
          await evaluate(
            `!!document.querySelector('[aria-label=${JSON.stringify(field.label)}]')`,
          ),
          true,
          `${definition.name}: ${field.label}`,
        );
        if (field.secret)
          assert.equal(
            await evaluate(
              `document.querySelector('[aria-label=${JSON.stringify(field.label)}]').type`,
            ),
            'password',
          );
      }
      if (definition.id === 'stripe') {
        const arrowOffset = await evaluate(
          `(() => {const select=document.querySelector('select[aria-label="Stripe environment"]');return Math.abs(select.nextElementSibling.getBoundingClientRect().right-select.getBoundingClientRect().right);})()`,
        );
        assert.ok(
          arrowOffset < 20,
          'The environment selector arrow stays inside its control',
        );
        for (const appearance of ['light', 'dark']) {
          nativeTheme.themeSource = appearance;
          await new Promise((resolve) => setTimeout(resolve, 100));
          writeFileSync(
            join(tmpdir(), `stripe-setup-${appearance}.png`),
            (await running.window.webContents.capturePage()).toPNG(),
          );
        }
      }
      await click('All connections');
    }
    console.log(
      'PASS: Provider setup forms render from main-owned definitions with secret inputs protected, including Sumo Logic’s required region',
    );
    if (process.argv.includes('--connection-catalog-only')) return;
    await input('Search connections', 'zendesk');
    await waitFor(`document.querySelectorAll('[data-tool]').length === 1`);
    assert.equal(
      await evaluate(`document.querySelector('[data-tool]').dataset.tool`),
      'zendesk',
    );
    await click('Issue tracking');
    await waitFor(`document.body.textContent.includes('No tool matches')`);
    assert.equal(
      await evaluate(
        `document.body.textContent.includes('You can still connect it')`,
      ),
      false,
    );
    await click('All');
    await input('Search connections', '');
    await waitFor(`!!document.querySelector('[data-tool="linear"]')`);
    for (const appearance of ['light', 'dark']) {
      nativeTheme.themeSource = appearance;
      await new Promise((resolve) => setTimeout(resolve, 150));
      writeFileSync(
        join(tmpdir(), `connections-browser-${appearance}.png`),
        (await running.window.webContents.capturePage()).toPNG(),
      );
    }
    await openTool('intercom');
    await waitFor(
      `!!document.querySelector('select[aria-label="Account region"]')`,
    );
    assert.equal(
      await evaluate(
        `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Connect Intercom').disabled`,
      ),
      true,
    );
    assert.equal(
      await evaluate(
        `!!document.querySelector('input[aria-label="OAuth app client secret"], input[aria-label="OAuth app client ID"]')`,
      ),
      false,
    );
    for (const appearance of ['light', 'dark']) {
      nativeTheme.themeSource = appearance;
      await new Promise((resolve) => setTimeout(resolve, 100));
      writeFileSync(
        join(tmpdir(), `managed-oauth-${appearance}.png`),
        (await running.window.webContents.capturePage()).toPNG(),
      );
    }
    const reopenIntercom = async () => {
      await evaluate(
        'window.dispatchEvent(new KeyboardEvent("keydown", {key:",",metaKey:true}))',
      );
      await waitFor(
        `[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Connections')`,
      );
      await click('Connections');
      await openTool('intercom');
    };
    await click('Sign in to Supahelp');
    await waitFor(
      `window.supahelp.getAccount().then(reply => reply.value.status === 'signing-in')`,
    );
    await reopenIntercom();
    await waitFor(
      `[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Cancel Supahelp sign-in')`,
    );
    await click('Cancel Supahelp sign-in');
    await waitFor(
      `window.supahelp.getAccount().then(reply => reply.value.status === 'signed-out')`,
    );
    assert.equal(running.catalogConsents(), 0);
    await running.setAccount('account-one');
    await waitFor(
      `window.supahelp.getAccount().then(reply => reply.value.context.accountId === 'account-one')`,
    );
    await reopenIntercom();
    await waitFor(
      `[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Connect Intercom' && !button.disabled)`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('select[aria-label="Account region"]').value`,
      ),
      'US',
    );
    await click('Connect Intercom');
    await waitFor(`!!document.querySelector('[role="alert"]')`);
    assert.doesNotMatch(
      await evaluate(`document.querySelector('[role="alert"]').textContent`),
      /Check Account region/,
    );
    await running.setAccount('account-two');
    await waitFor(
      `window.supahelp.getAccount().then(reply => reply.value.context.accountId === 'account-two')`,
    );
    assert.equal(running.catalogConsents(), 0);
    await running.setAccount();
    await waitFor(
      `window.supahelp.getAccount().then(reply => reply.value.status === 'signed-out')`,
    );
    await reopenIntercom();
    console.log(
      'PASS: Free account sign-in, cancellation and account changes never start provider consent automatically',
    );
    await click('All connections');
    await openTool('linear');
    await waitFor(
      `[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Connect Linear' && !button.disabled)`,
    );
    assert.equal(await evaluate('typeof window.require'), 'undefined');
    assert.equal(
      await evaluate(
        `document.querySelector('select[aria-label="Linear access"]').value`,
      ),
      'Read + changes',
    );
    await click('Connect Linear');
    await waitFor(`document.body.textContent.includes('Disconnect Linear')`);
    await waitFor(
      `document.body.textContent.includes('always asks you first') && !!document.querySelector('code')`,
    );
    for (const appearance of ['light', 'dark']) {
      nativeTheme.themeSource = appearance;
      await new Promise((resolve) => setTimeout(resolve, 150));
      writeFileSync(
        join(tmpdir(), `linear-settings-${appearance}.png`),
        (await running.window.webContents.capturePage()).toPNG(),
      );
    }
    await evaluate(
      'window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"}))',
    );
    await waitFor(`!!document.querySelector('textarea')`);
    await evaluate(
      `(() => {const el=document.querySelector('textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Create a Linear issue to investigate checkout'); el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    await waitFor(
      `!document.querySelector('button[aria-label="Send"]').disabled`,
    );
    await evaluate(
      `document.querySelector('button[aria-label="Send"]').click()`,
    );
    await waitFor(
      `document.body.textContent.includes('Approve Linear action')`,
    );
    assert.equal(fixture.mutations.length, 0);
    writeFileSync(
      join(tmpdir(), 'linear-approval.png'),
      (await running.window.webContents.capturePage()).toPNG(),
    );
    await click('Approve Linear action');
    await waitFor(
      `document.body.textContent.includes('Linear created the issue: Investigate checkout.') && document.body.textContent.includes('Verified')`,
    );
    assert.deepEqual(fixture.mutations, [{ title: 'Investigate checkout' }]);
    assert.equal(
      (await evaluate(`window.supahelp.connectLinear('invalid')`)).ok,
      false,
    );
    await evaluate(
      'window.dispatchEvent(new KeyboardEvent("keydown", {key:",",metaKey:true}))',
    );
    await click('Connections');
    await openTool('linear');
    await waitFor(`document.body.textContent.includes('Disconnect Linear')`);
    await click('Disconnect Linear');
    await waitFor(`document.body.textContent.includes('Connect Linear')`);
    assert.equal(
      (await evaluate('window.supahelp.getLinear()')).value.state,
      'disconnected',
    );
    console.log(
      'PASS: Settings OAuth setup → access review → chat MCP read → write approval → verified write → disconnect',
    );
    await click('All connections');
    await openTool('zendesk');
    await waitFor(
      `!!document.querySelector('input[aria-label="Zendesk workspace"]')`,
    );
    assert.equal(
      await evaluate(
        `document.body.textContent.includes('Look up the customer')`,
      ),
      false,
    );
    assert.equal(
      await evaluate(
        `document.body.textContent.includes('Read public replies and internal notes')`,
      ),
      true,
    );
    await input('Zendesk workspace', 'evil.example');
    assert.equal(
      await evaluate(
        `!!document.querySelector('input[aria-label="Zendesk OAuth client ID"]')`,
      ),
      false,
    );
    await click('Connect Zendesk');
    await waitFor(`!!document.querySelector('[role="alert"]')`);
    assert.equal(
      (await evaluate('window.supahelp.getZendesk()')).value.state,
      'disconnected',
    );
    await input('Zendesk workspace', 'acme.zendesk.com');
    assert.equal(
      await evaluate(
        `document.querySelector('select[aria-label="Zendesk access"]').value`,
      ),
      'Read + changes',
    );
    await evaluate(
      `(() => {const el=document.querySelector('select[aria-label="Zendesk access"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'Read only'); el.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
    for (const appearance of ['light', 'dark']) {
      nativeTheme.themeSource = appearance;
      await new Promise((resolve) => setTimeout(resolve, 150));
      writeFileSync(
        join(tmpdir(), `zendesk-setup-${appearance}.png`),
        (await running.window.webContents.capturePage()).toPNG(),
      );
    }
    await click('Connect Zendesk');
    await waitFor(`document.body.textContent.includes('Disconnect Zendesk')`);
    assert.deepEqual(
      (await evaluate('window.supahelp.getZendesk()')).value.tools.map(
        (tool) => tool.name,
      ),
      [
        'search_tickets',
        'get_ticket',
        'list_comments',
        'search_customers',
        'get_customer',
      ],
    );
    assert.equal(
      await evaluate(
        `document.body.textContent.includes('Supahelp only reads from Zendesk')`,
      ),
      true,
    );
    assert.equal(
      await evaluate(
        `!!document.querySelector('code') && document.body.textContent.includes('reply_to_ticket')`,
      ),
      false,
    );
    await click('Disconnect Zendesk');
    await waitFor(
      `!!document.querySelector('select[aria-label="Zendesk access"]')`,
    );
    await evaluate(
      `(() => {const el=document.querySelector('select[aria-label="Zendesk access"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'Read + changes'); el.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
    await click('Connect Zendesk');
    await waitFor(`document.body.textContent.includes('Disconnect Zendesk')`);
    assert.equal(
      await evaluate(
        `document.body.textContent.includes('tickets:write') && document.body.textContent.includes('Test Agent')`,
      ),
      true,
    );
    await evaluate(
      `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Disconnect Zendesk').closest('section').scrollIntoView({block:'start'})`,
    );
    for (const appearance of ['light', 'dark']) {
      nativeTheme.themeSource = appearance;
      await new Promise((resolve) => setTimeout(resolve, 150));
      writeFileSync(
        join(tmpdir(), `zendesk-settings-${appearance}.png`),
        (await running.window.webContents.capturePage()).toPNG(),
      );
    }
    await goHome();
    await waitFor(`!!document.querySelector('textarea')`);
    await runZendeskDraft();
    await evaluate(
      'window.dispatchEvent(new KeyboardEvent("keydown", {key:",",metaKey:true}))',
    );
    await click('Connections');
    await openTool('zendesk');
    await waitFor(`document.body.textContent.includes('Disconnect Zendesk')`);
    const staleZendesk = await running.zendesk.agent('revocation-check');
    zendesk.failures.set('/api/v2/tickets/123.json', 401);
    await assert.rejects(
      staleZendesk.call('get_ticket', { ticket_id: 123 }),
      /Reconnect/,
    );
    await waitFor(
      `document.body.textContent.includes('Needs reconnecting') && document.body.textContent.includes('Sign in again')`,
    );
    await click('All connections');
    await waitFor(
      `document.querySelector('[data-tool="zendesk"]').textContent.includes('Reconnect')`,
    );
    zendesk.failures.clear();
    await openTool('zendesk');
    await waitFor(
      `[...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Reconnect Zendesk' && !button.disabled)`,
    );
    await click('Reconnect Zendesk');
    await waitFor(`document.body.textContent.includes('Disconnect Zendesk')`);
    await click('Disconnect Zendesk');
    await waitFor(`document.body.textContent.includes('Connect Zendesk')`);
    assert.equal(
      (await evaluate('window.supahelp.getZendesk()')).value.state,
      'disconnected',
    );
    console.log(
      'PASS: Connections search/groups → Zendesk read-only and write setup → chat API read → approved public reply → audit verification → revoked-access UI → reconnect → disconnect',
    );
    await click('All connections');
    await openTool('custom-mcp');
    await waitFor(
      `!!document.querySelector('input[aria-label="MCP server address"]')`,
    );
    await input('MCP server address', fixture.endpoint);
    await click('Connect Your MCP server');
    await waitFor(
      `document.body.textContent.includes('Disconnect Your MCP server')`,
    );
    assert.equal(
      (
        await evaluate('window.supahelp.getConnections()')
      ).value.connections.find((c) => c.id === 'custom-mcp').tools[0].readOnly,
      false,
    );
    await evaluate(`document.querySelector('details summary').click()`);
    await evaluate(`document.querySelector('input[type="checkbox"]').click()`);
    await waitFor(`document.querySelector('input[type="checkbox"]').checked`);
    const genericAgents = await running.connections.agents('generic-check');
    assert.match(
      (
        await genericAgents
          .find((entry) => entry.name === 'custom_mcp')
          .agent.call('get_issue', { id: 'SUP-1' })
      ).content[0].text,
      /checkout/i,
    );
    await click('Disconnect Your MCP server');
    console.log(
      'PASS: Custom MCP UI → OAuth/PKCE → discovered schema review → controlled transport read → disconnect',
    );
    const writes = [];
    const { createServer } = require('node:http');
    customApi = createServer(async (request, response) => {
      assert.equal(request.headers.authorization, 'Bearer fixture-api-secret');
      response.setHeader('Content-Type', 'application/json');
      if (request.method === 'PATCH') {
        let text = '';
        for await (const chunk of request) text += chunk;
        writes.push(JSON.parse(text));
      }
      response.end(
        JSON.stringify({
          id: 'customer-1',
          status: writes.at(-1)?.status ?? 'open',
        }),
      );
    });
    await new Promise((resolve) => customApi.listen(0, '127.0.0.1', resolve));
    await click('All connections');
    await openTool('custom-api');
    await waitFor(
      `!!document.querySelector('select[aria-label="Credential type"]')`,
    );
    assert.equal(
      await evaluate(`!!document.querySelector('input[aria-label="Token"]')`),
      false,
    );
    await evaluate(
      `(() => {const el=document.querySelector('select[aria-label="Credential type"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'Bearer token');el.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
    await waitFor(`!!document.querySelector('input[aria-label="Token"]')`);
    // Describe the API by hand; the generated JSON is replaced below with the fixture's operations.
    await evaluate(
      `(() => {const el=document.querySelector('select[aria-label="How to describe the API"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'Add endpoints by hand');el.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
    await waitFor(
      `!!document.querySelector('textarea[aria-label="Operations JSON"]')`,
    );
    await input('Name', 'Your REST API');
    await input(
      'API base address',
      `http://127.0.0.1:${customApi.address().port}`,
    );
    await input('Token', 'fixture-api-secret');
    const schema = {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    };
    const operations = [
      {
        name: 'read_record',
        description: 'Read a customer record',
        method: 'GET',
        path: '/records/{id}',
        inputSchema: schema,
        readOnly: true,
      },
      {
        name: 'change_record',
        description: 'Change the reviewed customer status',
        method: 'PATCH',
        path: '/records/{id}',
        inputSchema: {
          ...schema,
          properties: { ...schema.properties, status: { type: 'string' } },
          required: ['id', 'status'],
        },
        readOnly: false,
      },
    ];
    await evaluate(
      `(() => {const el=document.querySelector('textarea[aria-label="Operations JSON"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(JSON.stringify(operations))});el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('select[aria-label="Your REST API access"]').value`,
      ),
      'Read + changes',
    );
    await click('Connect Your REST API');
    await waitFor(
      `document.body.textContent.includes('Disconnect Your REST API')`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('input[type="password"]') === null`,
      ),
      true,
    );
    await click('Disconnect Your REST API');
    await waitFor(
      `!!document.querySelector('select[aria-label="Credential type"]')`,
    );
    assert.equal(
      await evaluate(
        `document.querySelector('input[aria-label="Name"]').value`,
      ),
      'Your REST API',
    );
    await input(
      'API base address',
      `http://127.0.0.1:${customApi.address().port}`,
    );
    await evaluate(
      `(() => {const set=(label,value)=>{const el=document.querySelector('select[aria-label="'+label+'"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('change',{bubbles:true}));};set('Credential type','Bearer token');set('How to describe the API','Add endpoints by hand');})()`,
    );
    await waitFor(
      `!!document.querySelector('textarea[aria-label="Operations JSON"]')`,
    );
    await input('Token', 'fixture-api-secret');
    await evaluate(
      `(() => {const el=document.querySelector('textarea[aria-label="Operations JSON"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(JSON.stringify(operations))});el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    await click('Connect Your REST API');
    await waitFor(
      `document.body.textContent.includes('Disconnect Your REST API')`,
    );
    for (const appearance of ['light', 'dark']) {
      nativeTheme.themeSource = appearance;
      await new Promise((resolve) => setTimeout(resolve, 150));
      writeFileSync(
        join(tmpdir(), `custom-api-settings-${appearance}.png`),
        (await running.window.webContents.capturePage()).toPNG(),
      );
    }
    await goHome();
    await waitFor(`!!document.querySelector('textarea')`);
    await evaluate(
      `(() => {const el=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Update the customer using our custom API');el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    await waitFor(
      `!document.querySelector('button[aria-label="Send"]').disabled`,
    );
    await evaluate(
      `document.querySelector('button[aria-label="Send"]').click()`,
    );
    await waitFor(
      `document.body.textContent.includes('Approve Your REST API action')`,
    );
    assert.equal(writes.length, 0);
    await click('Approve Your REST API action');
    await waitFor(
      `document.body.textContent.includes('The custom API accepted the requested status.')`,
    );
    assert.deepEqual(writes, [{ status: 'investigating' }]);
    assert.equal(
      await evaluate(
        `document.body.textContent.includes('fixture-api-secret')`,
      ),
      false,
    );
    console.log(
      'PASS: Custom REST UI → bounded API read through model bridge → exact approval → controlled write → credential isolation',
    );
    await runOutlook();
    await running.setAccount('5ca46fdb-84bc-4f64-a676-2c5e38907f59', true);
    await waitFor(
      `!!document.querySelector('button[aria-label="Fixture team · Support"][aria-current]')`,
    );
    await evaluate(
      'window.dispatchEvent(new KeyboardEvent("keydown", {key:",",metaKey:true}))',
    );
    await click('Connections');
    await openTool('linear');
    const linearStatus = () => evaluate('window.supahelp.getLinear()');
    assert.equal((await linearStatus()).value.state, 'disconnected');
    await waitFor(
      `[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Connect Linear' && !button.disabled)`,
    );
    await click('Connect Linear');
    await waitFor(`document.body.textContent.includes('Disconnect Linear')`);
    assert.equal((await linearStatus()).value.state, 'connected');
    assert.equal((await linearStatus()).value.context.context.kind, 'team');
    await click('Disconnect Linear');
    await waitFor(`document.body.textContent.includes('Connect Linear')`);
    assert.equal((await linearStatus()).value.state, 'disconnected');
    assert.equal((await linearStatus()).value.context.context.kind, 'team');
    console.log(
      'PASS: Team Connections catalog, personal Linear setup and disconnect without switching.',
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    globalThis.fetch = realFetch;
    clearTimeout(timeout);
    await running?.close();
    await fixture?.close();
    await zendesk?.close();
    if (customApi) await new Promise((resolve) => customApi.close(resolve));
    rmSync(profile, { recursive: true, force: true });
    app.exit(process.exitCode ?? 0);
  }
});
