import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  filterRows,
  namesLine,
  saveSettings,
  sourceRows,
  units,
} from '../../../src/renderer/features/settings/autoRunModel.ts';

const view = { kind: 'zendesk-view', site: 'acme', id: 7, name: 'Billing' };
const channel = (id, name) => ({
  kind: 'slack-channel',
  team: 'T012345',
  id,
  name,
});
const settings = {
  model: { provider: 'claude', model: 'sonnet' },
  sources: [view, channel('C000001', 'support')],
  version: 4,
};
const option = (source) => ({ source, detail: 'detail' });

test('tool rows mark added from the settings and keep saved sources', () => {
  const removed = { ...view, id: 9, name: 'Deleted in Zendesk' };
  const rows = sourceRows(
    [
      option(view),
      option({ ...view, id: 8, name: 'Bugs' }),
      option({ ...view, id: 10, name: 'Refunds' }),
    ],
    { ...settings, sources: [...settings.sources, removed] },
    'zendesk-view',
  );
  assert.deepEqual(
    rows.map((r) => [r.name, r.added]),
    [
      ['Billing', true],
      ['Bugs', false],
      ['Refunds', false],
      // Saved, no longer listed: still there to remove.
      ['Deleted in Zendesk', true],
    ],
  );
  // Without options (a listing error) the saved ones remain.
  const slack = sourceRows([], settings, 'slack-channel');
  assert.deepEqual(
    slack.map((r) => r.name),
    ['#support'],
  );
  // No channel name granted: the ID, without '#'.
  assert.equal(
    sourceRows(
      [option(channel('C000003', 'C000003'))],
      settings,
      'slack-channel',
    )[0].name,
    'C000003',
  );
});

test('search and the Added filter narrow rows; counts read as words', () => {
  const rows = sourceRows(
    [option(view), option({ ...view, id: 8, name: 'Bugs' })],
    settings,
    'zendesk-view',
  );
  assert.deepEqual(
    filterRows(rows, ' bil', 'all').map((r) => r.name),
    ['Billing'],
  );
  assert.deepEqual(
    filterRows(rows, '', 'added').map((r) => r.name),
    ['Billing'],
  );
  assert.deepEqual(filterRows(rows, 'bugs', 'added'), []);
  assert.equal(units(1, 'view'), '1 view');
  assert.equal(units(3, 'channel'), '3 channels');
  assert.equal(namesLine(['a', 'b']), 'a, b');
  assert.equal(namesLine(['a', 'b', 'c', 'd', 'e']), 'a, b, c and 2 more');
});

test('save sends the version', async () => {
  const sent = [];
  const api = (reply) => ({
    saveAutoRun: async (next) => {
      sent.push(next);
      return reply;
    },
  });
  const ok = { ok: true, value: {} };
  assert.equal(await saveSettings(api(ok), settings, { sources: [view] }), ok);
  // The loaded version, not the next one: main adds one.
  assert.deepEqual(sent[0], { ...settings, sources: [view] });

  const stale = await saveSettings(
    api({ ok: false, error: 'settings-changed' }),
    settings,
    { model: { provider: 'chatgpt', model: 'gpt-5' } },
  );
  assert.equal(sent[1].version, 4);
  assert.match(stale.error, /changed.*reloaded/i);
  const other = await saveSettings(
    api({ ok: false, error: 'Autopilot is not available in this workspace.' }),
    settings,
    {},
  );
  assert.equal(other.error, 'Autopilot is not available in this workspace.');
});
