import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  caseLine,
  countCases,
  emptyCasesText,
  groupCases,
  shownStatus,
} from '../../../src/renderer/features/cases/casesModel.ts';
import { toCase } from '../../../src/renderer/features/cases/caseDoc.ts';

const now = new Date('2026-11-28T15:00:00');
const record = (id, status, extra = {}) => ({
  id,
  workspaceId: 'personal',
  number: 1,
  title: `Case ${id}`,
  status,
  ownerId: 'local',
  ticket: 'ZD #1',
  customer: { name: '', confirmed: false },
  chatIds: [],
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
  entries: [],
  changes: [],
  ...extra,
});
const shape = (groups) =>
  groups.map((g) => [g.label, g.cases.map((c) => c.id)]);

test('groups in spec order', () => {
  const cases = [
    record('done', 'done'),
    record('prog', 'wcust'),
    record('q', 'queued'),
    record('inv', 'running'),
    record('res', 'resume'),
    record('hand', 'handoff'),
    record('new', 'new', { fromSource: true }),
  ];
  assert.deepEqual(shape(groupCases(cases, 'all', '')), [
    ['New', ['new']],
    ['Handed off', ['hand']],
    ['Resume required', ['res']],
    ['Investigating', ['inv']],
    ['Queued', ['q']],
    ['In progress', ['prog']],
  ]);
  assert.deepEqual(shape(groupCases(cases, 'done', '')), [
    ['Resolved', ['done']],
  ]);
  assert.deepEqual(shape(groupCases(cases, 'queued', '')), [['Queued', ['q']]]);
  assert.deepEqual(groupCases(cases, 'new', 'no match'), []);
});

test('in progress groups every other open status', () => {
  const open = [
    'inv',
    'wcust',
    'weng',
    'fix',
    'verify',
    'ready',
    'run',
    'appr',
    'unk',
    'fail',
  ];
  const cases = [
    ...open.map((s) => record(s, s)),
    // D1: a manual case stored `new` is In progress, not New.
    record('manual-new', 'new'),
  ];
  assert.deepEqual(shape(groupCases(cases, 'all', '')), [
    ['In progress', [...open, 'manual-new']],
  ]);
  assert.deepEqual(shape(groupCases(cases, 'progress', '')), [
    ['In progress', [...open, 'manual-new']],
  ]);
  assert.equal(shownStatus(record('m', 'new')), 'inv');
  assert.equal(shownStatus(record('s', 'new', { fromSource: true })), 'new');
  assert.equal(countCases(cases).new, 0);
});

test('new requests are ordered by arrival even after an older case is edited', () => {
  const older = record('older', 'new', {
    fromSource: true,
    createdAt: '2026-11-28T01:00:00.000Z',
    updatedAt: '2026-11-28T03:00:00.000Z',
  });
  const newer = record('newer', 'new', {
    fromSource: true,
    createdAt: '2026-11-28T02:00:00.000Z',
    updatedAt: '2026-11-28T02:00:00.000Z',
  });
  assert.deepEqual(shape(groupCases([older, newer], 'all', '')), [
    ['New', ['newer', 'older']],
  ]);
});

test('dismissed never shown', () => {
  const cases = [
    record('gone', 'dismissed', { fromSource: true }),
    record('new', 'new', { fromSource: true }),
  ];
  for (const filter of [
    'all',
    'new',
    'handoff',
    'running',
    'queued',
    'resume',
    'progress',
    'done',
  ])
    for (const group of groupCases(cases, filter, ''))
      assert.ok(!group.cases.some((c) => c.id === 'gone'), filter);
  const counts = countCases(cases);
  assert.equal(counts.all, 1);
  assert.equal(counts.new, 1);
});

test('search filters by title, customer and ref', () => {
  const cases = [
    record('a', 'wcust', { title: 'Charged twice in March' }),
    record('b', 'wcust', {
      customer: { name: 'Brightway Studio', confirmed: true },
    }),
    record('c', 'wcust', { ticket: '#billing-help' }),
  ];
  const ids = (q) =>
    groupCases(cases, 'all', q).flatMap((g) => g.cases.map((c) => c.id));
  assert.deepEqual(ids('  CHARGED '), ['a']);
  assert.deepEqual(ids('brightway'), ['b']);
  assert.deepEqual(ids('#billing'), ['c']);
  assert.deepEqual(ids(''), ['a', 'b', 'c']);
  assert.deepEqual(ids('nothing'), []);
});

test('all open leaves out resolved cases; Resolved lists every one', () => {
  const cases = [
    record('today', 'done'),
    record('old', 'done', { updatedAt: '2026-11-27T23:59:00' }),
    record('open', 'wcust'),
  ];
  assert.deepEqual(shape(groupCases(cases, 'all', '')), [
    ['In progress', ['open']],
  ]);
  assert.deepEqual(shape(groupCases(cases, 'done', '')), [
    ['Resolved', ['today', 'old']],
  ]);
  // Counts agree with the rows.
  assert.equal(countCases(cases).all, 1);
  assert.equal(countCases(cases).done, 2);
});

test('the live line uses only stored case text and the running step', () => {
  const reported = {
    section: 'problem',
    kind: 'row',
    label: 'Reported',
    text: 'We were charged twice',
    systemOwned: true,
  };
  const fresh = record('n', 'new', { fromSource: true, entries: [reported] });
  assert.deepEqual(caseLine(fresh), {
    text: 'We were charged twice',
    attn: false,
  });
  assert.deepEqual(
    caseLine({
      ...fresh,
      title: 'Double charge',
      customer: { name: 'Avery', confirmed: true },
      entries: [{ ...reported, text: 'Double charge:\nWe were charged twice' }],
    }),
    { text: 'Avery · We were charged twice', attn: false },
  );
  assert.equal(caseLine({ ...fresh, title: reported.text }).text, '');
  assert.deepEqual(caseLine({ ...fresh, status: 'running' }, 'Using Stripe…'), {
    text: 'Using Stripe…',
    attn: false,
  });
  const handoff = { found: [], notDone: [], next: 'Refund the duplicate.' };
  assert.deepEqual(caseLine(record('h', 'handoff', { handoff })), {
    text: 'Refund the duplicate.',
    attn: false,
  });
  assert.deepEqual(
    caseLine(
      record('s', 'handoff', {
        handoff: {
          ...handoff,
          stoppedReason: 'closed',
          stoppedDetail: 'Closed in Zendesk',
        },
      }),
    ),
    { text: 'Stopped early · Closed in Zendesk', attn: true },
  );
  assert.equal(caseLine(record('r', 'resume')).attn, true);
  assert.deepEqual(caseLine(record('e', 'wcust')), { text: '', attn: false });
  const summary = {
    section: 'summary',
    text: 'Reviewing the charge',
    updatedAt: '2026-11-27',
  };
  const finding = {
    section: 'findings',
    text: 'Found two charges',
    updatedAt: '2026-11-28',
  };
  const resolution = {
    section: 'resolution',
    text: 'Duplicate charge refunded',
    updatedAt: '2026-11-29',
  };
  const entries = [summary, finding, resolution];
  assert.equal(caseLine(record('p', 'wcust', { entries })).text, finding.text);
  assert.equal(
    caseLine(record('d', 'done', { entries })).text,
    resolution.text,
  );
});

test('a source case names the local person, never "You"', () => {
  const finding = {
    id: 'f',
    section: 'findings',
    kind: 'item',
    text: 'Two invoices',
    pill: 'Confirmed',
    position: 1,
    version: 1,
    authorId: 'local',
    updatedAt: now.toISOString(),
  };
  const c = record('s', 'new', { fromSource: true, entries: [finding] });
  const shown = toCase(c, () => '', [], 'Jimmy Chang');
  assert.equal(shown.doc.sections.findings.entries[0].by, 'Jimmy Chang');
  assert.equal(shown.status, 'new');
  assert.equal(toCase({ ...c, fromSource: undefined }).status, 'inv');
});

test('empty wording says match only when something narrows the list', () => {
  assert.equal(emptyCasesText('all', false, true), 'No open cases.');
  assert.equal(emptyCasesText('done', false, true), 'No resolved cases.');
  assert.equal(emptyCasesText('all', true, true), 'No cases match.');
  assert.equal(emptyCasesText('all', false, false), 'No cases yet.');
});
