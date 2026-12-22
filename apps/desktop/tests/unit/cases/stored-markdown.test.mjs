import assert from 'node:assert/strict';
import { test } from 'node:test';
import { storedCaseMarkdown } from '../../../src/main/features/cases/markdown.ts';

let n = 0;
const entry = (section, kind, text, extra = {}) => ({
  id: `e${++n}`,
  section,
  kind,
  text,
  position: n,
  version: 1,
  authorId: 'local',
  updatedAt: '2026-12-03T09:00:00Z',
  ...extra,
});

const record = (extra = {}) => ({
  id: 'c1',
  workspaceId: 'personal',
  number: 412,
  title: 'Charged twice in March',
  status: 'inv',
  ownerId: 'local',
  customer: { name: 'Brightway Studio', confirmed: true },
  ticket: 'ZD #48213',
  updatedAt: '2026-12-03T09:44:00Z',
  chatIds: [],
  changes: [],
  entries: [
    entry('questions', 'item', 'Refund the other two?', { pill: 'Open' }),
    entry('findings', 'item', 'Customer double-clicked', { pill: 'Ruled out' }),
    entry('next', 'text', 'Approve the refund'),
    entry('actions', 'item', 'Draft refund', { pill: 'Proposed' }),
    entry('findings', 'item', 'Two invoices 41 s apart', { pill: 'Confirmed' }),
    entry('reproduction', 'row', 'One invoice', { label: 'Expected' }),
    entry('findings', 'item', 'Webhook retry', { pill: 'Guess' }),
    entry('problem', 'row', 'Two charges', { label: 'Observed' }),
    entry('summary', 'text', 'Charged twice on renewal'),
  ],
  handoff: { found: [], notDone: ['Couldn’t read New Relic'], next: 'x' },
  ...extra,
});

test('stored Markdown follows the brief order', () => {
  const md = storedCaseMarkdown(record());
  const order = [
    '## Where it stands',
    '## Request',
    '### Steps to reproduce',
    '## What we know',
    '## What we tried',
    '## Open questions',
  ].map((h) => md.indexOf(h));
  assert.ok(
    order.every((i) => i >= 0),
    md,
  );
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
  assert.ok(!md.includes('## 1.'));
  const at = (p) => md.indexOf(`**${p}:**`);
  assert.ok(at('Confirmed') < at('Guess') && at('Guess') < at('Ruled out'));
});

test('stored Markdown lists Autopilot Not done under Where it stands', () => {
  const md = storedCaseMarkdown(record());
  assert.ok(md.includes('- **Not done (Autopilot):** Couldn’t read New Relic'));
  assert.ok(md.indexOf('Not done') < md.indexOf('## Request'));
});

test('stored Markdown keeps every entry text', () => {
  const r = record();
  const md = storedCaseMarkdown(r);
  for (const e of r.entries) assert.ok(md.includes(e.text), e.text);
});

test('stored Markdown says Nobody yet when no one owns the case', () => {
  const md = storedCaseMarkdown(record({ ownerId: null }));
  assert.ok(md.includes('- **Owner:** Nobody yet'), md);
});

test('stored Markdown keeps the Next step detail', () => {
  const r = record();
  r.entries.find((e) => e.section === 'next').detail =
    'after billing signs off';
  assert.ok(
    storedCaseMarkdown(r).includes(
      '- **Next step:** Approve the refund — after billing signs off',
    ),
  );
});

test('stored Markdown displays a detail-only request and names the person behind AI edits', () => {
  const r = record({
    entries: [
      entry('problem', 'text', '', {
        detail: 'The retry charged both invoices.',
        authorId: 'assistant',
        onBehalfOf: 'person',
      }),
      entry('customer', 'text', 'Uses annual billing.'),
    ],
  });
  const md = storedCaseMarkdown(r, [{ id: 'person', name: 'James Lee' }]);
  assert.ok(
    md.includes(
      '## Request\n\nThe retry charged both invoices.\n\n_James Lee_',
    ),
  );
  assert.ok(md.includes('### Customer information\n\nUses annual billing.'));
});
