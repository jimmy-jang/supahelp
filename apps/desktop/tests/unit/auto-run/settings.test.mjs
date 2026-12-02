import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AutoRunSettingsStore } from '../../../src/main/features/auto-run/settings.ts';

const memory = () => {
  const rows = new Map();
  return {
    rows,
    get: (id) => structuredClone(rows.get(id)),
    put: (id, value) => rows.set(id, structuredClone(value)),
  };
};
const model = { provider: 'claude', model: 'sonnet' };
const view = (id) => ({
  kind: 'zendesk-view',
  site: 'acme',
  id,
  name: `V${id}`,
});

test('settings default to no sources at version 0', () => {
  const settings = new AutoRunSettingsStore(() => memory());
  assert.deepEqual(settings.get(), { model, sources: [], version: 0 });
});

test('save stores under auto-run/settings and bumps the version', () => {
  const store = memory();
  const settings = new AutoRunSettingsStore(() => store);
  const saved = settings.save({ model, sources: [view(1)], version: 0 }, 0);
  assert.equal(saved.version, 1);
  assert.deepEqual(store.rows.get('auto-run/settings'), saved);
  assert.deepEqual(settings.get(), saved);
});

test('save rejects a stale version', () => {
  const store = memory();
  const settings = new AutoRunSettingsStore(() => store);
  settings.save({ model, sources: [] }, 0);
  assert.throws(
    () => settings.save({ model, sources: [view(1)] }, 0),
    /settings-changed/,
  );
  assert.equal(settings.get().sources.length, 0);
});

test('save rejects 21 sources', () => {
  const settings = new AutoRunSettingsStore(() => memory());
  const sources = Array.from({ length: 21 }, (_, i) => view(i + 1));
  assert.throws(() => settings.save({ model, sources }, 0), /invalid-input/);
  assert.equal(settings.get().version, 0);
});

test('save rejects duplicate sources', () => {
  const settings = new AutoRunSettingsStore(() => memory());
  const channel = {
    kind: 'slack-channel',
    team: 'T01ABCDE',
    id: 'C01ABCDE',
    name: 'support',
  };
  for (const sources of [
    [view(7), { ...view(7), name: 'Renamed' }],
    [channel, { ...channel, name: 'other' }],
  ])
    assert.throws(
      () => settings.save({ model, sources }, 0),
      /duplicate-source/,
    );
  assert.equal(
    settings.save(
      { model, sources: [view(7), { ...view(7), site: 'beta' }] },
      0,
    ).sources.length,
    2,
  );
});

test('save rejects non-object input and bad versions', () => {
  const settings = new AutoRunSettingsStore(() => memory());
  for (const [next, version] of [
    [null, 0],
    ['x', 0],
    [[], 0],
    [{ model, sources: [] }, -1],
    [{ model, sources: [] }, 1.5],
    [{ model, sources: [], extra: 1 }, 0],
  ])
    assert.throws(() => settings.save(next, version), /invalid-input/);
});

test('settings follow the current personal store', () => {
  let store = memory();
  const settings = new AutoRunSettingsStore(() => store);
  settings.save({ model, sources: [view(1)] }, 0);
  store = memory();
  assert.equal(settings.get().version, 0);
});

test('saving assigns a trusted email activation time and preserves it through other edits', () => {
  const store = memory();
  const settings = new AutoRunSettingsStore(() => store);
  const source = {
    kind: 'gmail-label',
    id: 'Label_1',
    name: 'Support',
    mailbox: 'a'.repeat(64),
  };
  const before = Date.now();
  let saved = settings.save({ model, sources: [{ ...source, since: 1 }] }, 0);
  const since = saved.sources[0].since;
  assert.ok(since >= before && since <= Date.now());
  saved = settings.save(
    { model, sources: [{ ...source, name: 'Requests', since: 2 }] },
    saved.version,
  );
  assert.deepEqual(saved.sources, [{ ...source, name: 'Requests', since }]);
});
