import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { AccountCache } from '../src/main/platform/account-cache.ts';
import { AccountService } from '../src/main/features/accounts/service.ts';
import { AccountApiError } from '../src/main/integrations/account-api.ts';
const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: (v) => Buffer.from(v),
  decryptString: (b) => b.toString(),
};
test('offline restart restores only the OS-protected account projection matching the retained auth subject', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'account-offline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cache = new AccountCache(join(root, 'view.enc'), encryption),
    view = {
      account: { id: randomUUID(), email: 'owner@example.test', name: 'Owner' },
      organizations: [],
      workspaces: [],
      featureFlags: { 'release.playbook-templates': true },
    };
  const auth = {
    cachedSubject: async () => 'user_retained',
    close: async () => {},
    signOut: async () => {},
  };
  const opts = {
    auth,
    cache,
    access: { allows: async () => false },
    changed: () => {},
    invalidate: async () => {},
    api: { view: async () => view, mine: async () => [] },
  };
  let accounts = new AccountService(opts);
  await accounts.refresh();
  assert.equal(accounts.principal(), view.account.id);
  assert.deepEqual(accounts.snapshot().view.featureFlags, view.featureFlags);
  assert.equal((await cache.load()).view.featureFlags, undefined);
  await accounts.close();
  accounts = new AccountService({
    ...opts,
    api: {
      view: async () => {
        throw new AccountApiError(503);
      },
    },
  });
  await accounts.refresh();
  assert.equal(accounts.principal(), view.account.id);
  assert.equal(accounts.snapshot().status, 'unavailable');
  assert.equal(accounts.snapshot().view.featureFlags, undefined);
  await accounts.close();
  accounts = new AccountService({
    ...opts,
    auth: { ...auth, cachedSubject: async () => 'user_other' },
    api: {
      view: async () => {
        throw new AccountApiError(503);
      },
    },
  });
  await accounts.refresh();
  assert.equal(accounts.principal(), null);
  await accounts.close();
  accounts = new AccountService({
    ...opts,
    api: {
      view: async () => {
        throw new AccountApiError(401, 'unauthenticated');
      },
    },
  });
  await accounts.refresh();
  assert.equal(accounts.principal(), null);
  assert.equal(await cache.load(), undefined);
  await accounts.close();
});

test('feature flag decisions expire and clear when switching accounts or going offline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const key = 'release.playbook-templates';
  let id = randomUUID();
  let featureFlags = { [key]: true };
  let offline = false;
  const snapshots = [];
  const accounts = new AccountService({
    auth: { close: async () => {} },
    access: {},
    changed: (snapshot) => snapshots.push(snapshot),
    invalidate: async () => {},
    api: {
      mine: async () => [],
      view: async () => {
        if (offline) throw new AccountApiError(503);
        return {
          account: { id },
          organizations: [],
          workspaces: [],
          featureFlags,
        };
      },
    },
  });
  t.after(() => accounts.close());
  await accounts.refresh();
  assert.equal(accounts.snapshot().view.featureFlags[key], true);
  t.mock.timers.tick(5 * 60_000);
  assert.equal(accounts.snapshot().view.featureFlags, undefined);
  assert.equal(snapshots.at(-1).view.featureFlags, undefined);
  await accounts.refresh();
  offline = true;
  await accounts.refresh();
  assert.equal(accounts.snapshot().view.featureFlags, undefined);
  offline = false;
  id = randomUUID();
  featureFlags = { [key]: false };
  await accounts.refresh();
  assert.equal(accounts.snapshot().view.featureFlags[key], false);
});

test('clearing while a projection is encrypting cannot resurrect the old account cache', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'account-cache-order-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const gate = Promise.withResolvers(),
    entered = Promise.withResolvers();
  const cache = new AccountCache(join(root, 'view.enc'), {
    ...encryption,
    encryptString: async (v) => {
      entered.resolve();
      await gate.promise;
      return Buffer.from(v);
    },
  });
  const saving = cache.save({
    subject: 'user_a',
    at: Date.now(),
    view: { account: { id: randomUUID() }, organizations: [], workspaces: [] },
  });
  await entered.promise;
  const clearing = cache.clear();
  gate.resolve();
  await Promise.all([saving, clearing]);
  assert.equal(await cache.load(), undefined);
});
