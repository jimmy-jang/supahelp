import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  saveSettings,
  sourceRows,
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
const option = (source, added = false) => ({
  source,
  detail: 'detail',
  added,
});

test('added sources are disabled in the dialog', () => {
  const rows = sourceRows(
    [
      // Saved in the settings, even if main did not flag it.
      option(view),
      option({ ...view, id: 8, name: 'Bugs' }),
      // Flagged by main.
      option(channel('C000002', 'billing-help'), true),
      // No channel name granted: the ID, without '#'.
      option(channel('C000003', 'C000003')),
    ],
    settings,
  );
  assert.deepEqual(
    rows.map((r) => [r.name, r.added]),
    [
      ['Billing', true],
      ['Bugs', false],
      ['#billing-help', true],
      ['C000003', false],
    ],
  );
  assert.equal(new Set(rows.map((r) => r.key)).size, 4);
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
    api({ ok: false, error: 'Auto run is not available in this workspace.' }),
    settings,
    {},
  );
  assert.equal(other.error, 'Auto run is not available in this workspace.');
});
