import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyChange,
  caseMarkdown,
  forYouFirst,
  groupFindings,
  standRows,
  undoChange,
} from '../src/renderer/features/cases/caseDoc.ts';

const doc = () => ({
  ownerId: 'jimmy',
  contributorIds: ['sam'],
  customer: { name: 'Brightway Studio', id: 'cus_Nf7a', confirmed: true },
  issue: 'Linear ENG-311',
  playbook: { id: 'pb1', state: 'suggested' },
  updated: '9:41 · AI for Jimmy',
  sync: 'Synced',
  sections: {
    summary: { text: 'Charged twice\non renewal.' },
    customer: { rows: [['Account', 'Team plan']] },
    findings: {
      entries: [
        {
          id: 'f1',
          pill: 'Confirmed',
          text: 'Two invoices',
          detail: 'Stripe in_1',
          by: 'Jimmy',
        },
      ],
    },
    next: { text: 'Approve the refund.' },
  },
  similar: [{ title: '#287 · Retry duplicate', note: 'Refunded', by: 'Marco' }],
  log: [],
  fresh: [],
});

const names = { jimmy: 'Jimmy (support)', sam: 'Sam (developer)' };
const md = (d) =>
  caseMarkdown(
    {
      number: 412,
      title: 'Charged twice in March',
      ticket: 'ZD #48213',
      doc: d,
    },
    {
      status: 'Needs approval',
      person: (id) => names[id],
      playbook: 'Duplicate charge after webhook retry',
    },
  );

test('Markdown follows the hand-off brief order', () => {
  assert.equal(
    md(doc()),
    `# Case #412 · Charged twice in March

- **Status:** Needs approval
- **Customer:** Brightway Studio · \`cus_Nf7a\` (Confirmed)
- **Ticket:** \`ZD #48213\` · \`Linear ENG-311\`
- **Owner:** Jimmy (support)

## Where it stands

Charged twice on renewal.

- **Next step:** Approve the refund.

## What we know

- **Confirmed:** Two invoices — Stripe in_1 _(Jimmy)_

## Details

- **Contributors:** Sam (developer)
- **Playbook:** Duplicate charge after webhook retry (suggested)
- **Updated:** 9:41 · AI for Jimmy

### Customer information

- **Account:** Team plan

## Similar cases

- #287 · Retry duplicate — Refunded _(Marco)_
`,
  );
});

test('Markdown leaves out Owner and Contributors when unset', () => {
  const out = md({ ...doc(), ownerId: '', contributorIds: [] });
  assert.ok(!out.includes('**Owner:**'));
  assert.ok(!out.includes('**Contributors:**'));
});

test('Markdown puts reproduction under Request', () => {
  const d = doc();
  d.sections.problem = { rows: [['Observed', 'Two charges']] };
  d.sections.reproduction = { rows: [['Expected', 'One invoice']] };
  assert.ok(
    md(d).includes(
      '## Request\n\n- **Observed:** Two charges\n\n### Steps to reproduce\n\n- **Expected:** One invoice',
    ),
  );
});

test('Markdown orders findings Confirmed, Guess, other, Ruled out', () => {
  const d = doc();
  const f = (id, pill) => ({ id, pill, text: id, by: 'AI' });
  d.sections.findings = {
    entries: [f('r', 'Ruled out'), f('g', 'Guess'), f('c', 'Confirmed')],
  };
  const out = md(d);
  const at = (p) => out.indexOf(`**${p}:**`);
  assert.ok(at('Confirmed') < at('Guess'));
  assert.ok(at('Guess') < at('Ruled out'));
});

test('groupFindings puts unknown pills in other and keeps order', () => {
  const e = ['Ruled out', 'Guess', 'Confirmed', 'Unverified', 'Confirmed'].map(
    (pill, i) => ({ id: String(i), pill }),
  );
  const g = groupFindings(e);
  assert.deepEqual(
    g.confirmed.map((x) => x.id),
    ['2', '4'],
  );
  assert.deepEqual(
    g.guess.map((x) => x.id),
    ['1'],
  );
  assert.deepEqual(
    g.other.map((x) => x.pill),
    ['Unverified'],
  );
  assert.deepEqual(
    g.ruledOut.map((x) => x.id),
    ['0'],
  );
});

test('forYouFirst moves questions for me to the top, stable', () => {
  const q = [{ id: 'a' }, { id: 'b', recipientId: 'me' }, { id: 'c' }];
  assert.deepEqual(
    forYouFirst(q, 'me').map((x) => x.id),
    ['b', 'a', 'c'],
  );
  assert.deepEqual(
    forYouFirst(q, undefined).map((x) => x.id),
    ['a', 'b', 'c'],
  );
});

test('standRows is empty when the case has no summary, next step or hand-off', () => {
  assert.deepEqual(standRows({}), []);
  assert.deepEqual(standRows({ notDone: [] }), []);
});

test('standRows keeps summary, next, notDone order', () => {
  assert.deepEqual(standRows({ notDone: ['A'], summary: true, next: true }), [
    'summary',
    'next',
    'notDone',
  ]);
});

test('empty sections are left out of the Markdown', () => {
  const out = md(doc());
  assert.ok(!out.includes('Open questions'));
  assert.ok(!out.includes('Resolution'));
});

test('Undo reverts an added entry and refuses when it changed since', () => {
  const entry = { id: 'f2', pill: 'Ruled out', text: 'Double click', by: 'AI' };
  const change = { section: 'findings', entryId: 'f2', after: entry };
  const edited = applyChange(doc(), change);
  assert.equal(edited.sections.findings.entries.length, 2);

  const undone = undoChange(edited, change);
  assert.ok('doc' in undone);
  assert.deepEqual(undone.doc.sections.findings, doc().sections.findings);

  const changed = applyChange(edited, {
    section: 'findings',
    entryId: 'f2',
    after: { ...entry, text: 'Edited' },
  });
  assert.deepEqual(undoChange(changed, change), {
    error: 'Changed since. Edit it instead.',
  });
});

test('Undo of a section-level edit hides a section that was empty', () => {
  const change = { section: 'resolution', after: { text: 'Refunded' } };
  const edited = applyChange(doc(), change);
  assert.ok(edited.sections.resolution);
  const undone = undoChange(edited, change);
  assert.equal(undone.doc.sections.resolution, undefined);
});
