process.env.SUPAHELP_DISABLE_SUBSCRIPTIONS = '1';
const { app, BrowserWindow, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { mkdtempSync } = require('node:fs');
app.setPath('userData', mkdtempSync(join(tmpdir(), 'supahelp-billing-')));
app.whenReady().then(async () => {
  let window;
  try {
    window = new BrowserWindow({
      width: 1280,
      height: 1000,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    window.webContents.on('console-message', (_event, ...args) =>
      console.log('Renderer:', ...args),
    );
    const run = (s) => window.webContents.executeJavaScript(s);
    await window.loadFile(join(tmpdir(), 'supahelp-billing-ui/index.html'));
    const wait = async (s) => {
      for (let i = 0; i < 100; i++) {
        if (await run(s)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error(`Timed out: ${s}`);
    };
    const has = (s) =>
      `document.body.textContent.includes(${JSON.stringify(s)})`;
    const click = async (s) => {
      await wait(
        `[...document.querySelectorAll('button')].some(b=>b.textContent.trim()===${JSON.stringify(s)}&&!b.disabled)`,
      );
      await run(
        `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(s)}).click()`,
      );
    };
    const reset = async (mode) => {
      await run(`window.billingTest.reset(${JSON.stringify(mode)})`);
      await new Promise((r) => setTimeout(r, 100));
    };
    const workspace = 'button[title="Switch workspace"]';
    const organization = 'button[title="Switch organization"]';
    const openSwitcher = async (selector) => {
      await wait(`!!document.querySelector('${selector}')`);
      await run(`document.querySelector('${selector}').click()`);
      await wait(`!!document.querySelector(':popover-open')`);
    };
    const choose = async (label) => {
      const button = `[...document.querySelectorAll(':popover-open button')].find(button=>button.textContent.includes(${JSON.stringify(label)}))`;
      await wait(`!!(${button})`);
      await run(`(${button}).click()`);
    };
    const activeWorkspace = (label) =>
      wait(
        `document.querySelector('${workspace}')?.textContent.includes(${JSON.stringify(label)})`,
      );
    const notice = 'document.querySelector("dialog[open]")';
    await reset('trial-renewing');
    assert.equal(await run(`!!${notice}`), false);
    await reset('trial-ending');
    await wait(`${notice}?.textContent.includes('Your Team trial ends soon')`);
    await wait(`${notice}?.textContent.includes('read-only for 30 days')`);
    await run(
      `[...${notice}.querySelectorAll('button')].find(b => b.textContent === 'Plan & billing').click()`,
    );
    await wait(`window.billingTest.billingTarget() === 'org' && !${notice}`);
    await reset('trial-ending');
    assert.equal(await run(`!!${notice}`), false);
    await reset('trial-ended');
    await wait(`${notice}?.textContent.includes('Your Team trial ended')`);
    await click('Got it');
    await reset('trial-member');
    await wait(`${notice}?.textContent.includes('Your Team trial ended')`);
    await wait(
      `${notice}?.textContent.includes('Ask your organization owner')`,
    );
    assert.equal(await run(`${notice}.querySelectorAll('button').length`), 1);
    await click('Got it');
    await wait(`!${notice}`);
    console.log(
      'Trial notices show before and after expiry, with the right billing action.',
    );

    await reset('individual-new');
    await wait(has('US$9 per month'));
    await click('Start free trial');
    await wait(has('Your free trial runs through'));
    await click('Subscribe');
    await wait("window.billingTest.calls().includes('individual:checkout')");
    await reset('individual-ended');
    await wait(
      `${notice}?.textContent.includes('Your Individual trial ended')`,
    );
    await click('Got it');
    await click('Export Personal work');
    await wait("window.billingTest.calls().includes('individual:export')");
    await reset('individual-team');
    await wait(has('Your Team seat covers Personal'));
    await click('Manage Individual');
    await wait("window.billingTest.calls().includes('individual:portal')");
    console.log(
      'Individual settings start a trial, open Checkout or the portal, and export after expiry.',
    );

    await reset('paid');
    await run("window.billingTest.confirm('active')");
    await wait(has('Review change'));
    await run('document.querySelector(\'[aria-label="More seats"]\').click()');
    await click('Review change');
    await click('Continue to Stripe');
    await wait(has('Finish payment in your browser'));
    await run("window.billingTest.confirm('active')");
    await click('Check payment status');
    assert.equal(await run(has('Seat change confirmed')), false);
    await run("window.billingTest.confirm('active', 6)");
    await wait(has('Seat change confirmed'));
    console.log(
      'Seat checkout waits for the confirmed capacity before showing success.',
    );

    await reset('icon-switcher');
    await activeWorkspace('Personal');
    await openSwitcher(workspace);
    await choose('Customer Care');
    await activeWorkspace('Customer Care');
    await openSwitcher(organization);
    await wait(
      `[...document.querySelectorAll(':popover-open button img')].some(img=>img.naturalWidth > 0)`,
    );
    await choose('Acme');
    await activeWorkspace('General');
    const previousIcon = await run(
      `document.querySelector('${organization} img').src`,
    );
    await run(`window.billingTest.setIcon('blue')`);
    await wait(
      `document.querySelector('${organization} img')?.src !== ${JSON.stringify(previousIcon)} && document.querySelector('${organization} img')?.naturalWidth > 0`,
    );
    await openSwitcher(workspace);
    assert.equal(
      await run(
        `document.querySelector(':popover-open [aria-current="true"]').textContent`,
      ),
      'General',
    );
    assert.equal(
      await run(
        `document.querySelector(':popover-open').textContent.includes('Customer Care')`,
      ),
      true,
    );
    await choose('Escalations');
    await activeWorkspace('Escalations');
    await openSwitcher(workspace);
    await choose('Customer Care');
    await activeWorkspace('Customer Care');
    await openSwitcher(organization);
    await choose('Acme');
    await activeWorkspace('Escalations');
    await openSwitcher(workspace);
    await choose('Personal');
    await activeWorkspace('Personal');
    await openSwitcher(organization);
    await choose('Acme');
    await activeWorkspace('Escalations');
    await openSwitcher(organization);
    await choose('Setup not finished');
    await wait(`window.billingTest.billingTarget() === 'setup'`);
    await activeWorkspace('Escalations');
    await window.webContents.reload();
    await wait('!!window.billingTest');
    await reset('icon-switcher');
    await openSwitcher(organization);
    await choose('Acme');
    await activeWorkspace('Escalations');

    // An account with an organization can still start another one.
    await reset('owner');
    await openSwitcher(organization);
    await choose('New organization');
    await wait(has('Set up another organization'));
    await click('Start 14-day free trial');
    await wait(has('Create organization and start trial'));
    assert.equal(
      await run(
        `document.querySelector('select[aria-label="Billing organization"]').value`,
      ),
      'new',
    );
    await reset('owner');
    await wait(has('Add payment method'));
    await click('Add payment method');
    await wait(has('Seats for Acme'));
    assert.equal(await run(has('$149.00/month before applicable tax')), true);
    assert.equal(await run('window.billingTest.calls().length'), 0);
    await click('Continue to save payment method');
    await wait(has('Finish payment in your browser'));
    await run(`window.billingTest.confirm('incomplete')`);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await run(has('Subscription confirmed')), false);
    await run('window.billingTest.confirm()');
    await wait(has('Subscription confirmed'));
    await reset('expired');
    await click('Subscribe now');
    await wait(has('Billing starts immediately after successful payment.'));
    await reset('owner');
    await click('Add payment method');
    await click('Continue to save payment method');
    await wait(has('Finish payment in your browser'));
    await reset('signed-out');
    await new Promise((resolve) => setTimeout(resolve, 3100));
    assert.equal(await run('window.billingTest.reads()'), 0);
    await reset('owner');
    await click('Add payment method');
    await run(
      `(()=>{const e=document.querySelector('[aria-label="Purchased seat capacity"]');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(e,'6');e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    await wait(has('End trial and continue to payment'));
    await wait(has('$178.00/month before applicable tax'));
    await wait(has('This ends your free trial early.'));
    await click('Cancel');
    assert.equal(await run('window.billingTest.calls().length'), 0);
    for (const [mode, text] of [
      ['signed-out', 'Sign in to start Team'],
      ['no-org', 'Start 14-day free trial'],
      ['member', 'Billing is managed by your organization owner'],
      ['disabled', "Billing isn't available yet"],
    ]) {
      await reset(mode);
      await wait(has(text));
      if (mode === 'member' || mode === 'signed-out' || mode === 'no-org')
        assert.equal(await run('window.billingTest.reads()'), 0);
    }
    await reset('no-org');
    await click('Subscribe');
    await wait(`!!document.querySelector('[aria-label="Organization name"]')`);
    await run(
      `(()=>{const e=document.querySelector('[aria-label="Organization name"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'Acme');e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    await click('Continue to seats');
    await wait(has('Seats for Acme'));
    await run(
      `document.querySelector('[aria-label="Purchased seat capacity"]').scrollIntoView({block:'center'})`,
    );
    await window
      .capturePage()
      .then((image) =>
        require('node:fs').writeFileSync(
          '/tmp/supahelp-billing-light.png',
          image.toPNG(),
        ),
      );
    nativeTheme.themeSource = 'dark';
    await new Promise((r) => setTimeout(r, 200));
    await window
      .capturePage()
      .then((image) =>
        require('node:fs').writeFileSync(
          '/tmp/supahelp-billing-dark.png',
          image.toPNG(),
        ),
      );
    console.log(
      'Billing UI smoke passed: workspace and organization switching, remembered workspace after reload, access states, org creation, review, cancellation, early trial end, incomplete subscription and confirmed return.',
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    if (window && !window.isDestroyed())
      console.log(
        await window.webContents.executeJavaScript('document.body.innerText'),
      );
    app.exit(1);
  }
});
setTimeout(() => {
  console.error('Billing smoke timed out');
  app.exit(1);
}, 60000).unref();
