import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CaseService,
  caseEvidence,
} from '../../../src/main/features/cases/service.ts';
import { caseAgent } from '../../../src/main/features/cases/agent.ts';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import { readLabel } from '../../../src/main/features/chat/evidence.ts';
import {
  caseEnvironment,
  caseOperation,
} from '../../support/case-environment.mjs';

const read = {
  id: 'ev_00000001',
  connector: 'stripe',
  tool: 'retrieve_charge',
  record: 'ch_123',
  summary: 'Charge ch_123 succeeded.',
  checkedAt: new Date().toISOString(),
};
const label = readLabel(read, 'Stripe');

async function setup(t, own = read) {
  const ownLabel = own === read ? label : readLabel(own, 'Stripe');
  const { environment } = caseEnvironment();
  const cases = new CaseService(
    new CaseStore(':memory:'),
    () => {},
    environment,
  );
  t.after(() => cases.close());
  const op = () => caseOperation(environment.context());
  const id = await cases.create(
    { id: 'chat-1', title: 'Refund', messages: [] },
    op(),
  );
  const agent = caseAgent(
    cases,
    'chat-1',
    op(),
    undefined,
    undefined,
    (ev) => (ev === read.id ? { label: ownLabel } : undefined),
    (value) => value === ownLabel,
  );
  const add = async (pill, detail) => {
    const result = await agent.call('add_entry', {
      section: 'findings',
      kind: 'item',
      text: 'Two charges',
      pill,
      ...(detail !== undefined && { detail }),
    });
    assert.equal(result.isError, undefined, result.content[0].text);
    return cases
      .read(id, op())
      .entries.find((e) => e.id === JSON.parse(result.content[0].text).entryId);
  };
  return { cases, op, id, agent, add };
}

test('cited read stays Confirmed', async (t) => {
  const { add } = await setup(t);
  const entry = await add('Confirmed', 'ev_00000001');
  assert.equal(entry.pill, 'Confirmed');
  assert.ok(entry.detail.startsWith('Read: Stripe'));
  assert.equal(entry.detail, label);
});

test('typed Stripe id becomes Guess', async (t) => {
  const { add } = await setup(t);
  const entry = await add('Confirmed', 'Stripe ch_123');
  assert.equal(entry.pill, 'Guess');
});

test('cross-chat id is a Guess', async (t) => {
  const { add } = await setup(t);
  const entry = await add('Confirmed', 'ev_00000002');
  assert.equal(entry.pill, 'Guess');
  assert.equal(entry.detail ?? undefined, undefined);
});

test('Ruled out follows the same rule', async (t) => {
  const { add } = await setup(t);
  assert.equal((await add('Ruled out', 'ev_00000001')).pill, 'Ruled out');
  assert.equal((await add('Ruled out', 'Stripe ch_123')).pill, 'Guess');
  assert.equal((await add('Ruled out')).pill, 'Guess');
});

test('Guess is untouched', async (t) => {
  const { add } = await setup(t);
  const entry = await add('Guess', 'Stripe ch_123');
  assert.equal(entry.pill, 'Guess');
  assert.equal(entry.detail, 'Stripe ch_123');
});

test('editor path keeps old refs', () => {
  assert.equal(caseEvidence('Stripe ch_123'), 'Stripe ch_123');
});

test('hyphenated tool names pass', () => {
  const value = 'Read: Datadog search-logs svc-1 at 2026-12-06T00:00:00.000Z';
  assert.equal(caseEvidence(value), value);
  assert.equal(caseEvidence(label), label);
});

test('stored Read: detail survives a person editing the text', async (t) => {
  const { cases, op, id, add } = await setup(t);
  const entry = await add('Confirmed', 'ev_00000001');
  await cases.edit(
    id,
    entry.id,
    {
      section: 'findings',
      kind: 'item',
      text: 'Two charges 41 s apart',
      pill: 'Confirmed',
      detail: entry.detail,
    },
    op(),
    entry.version,
  );
  const after = cases.read(id, op()).entries.find((e) => e.id === entry.id);
  assert.equal(after.pill, 'Confirmed');
  assert.equal(after.detail, label);
});

test('model resending an unchanged cited finding keeps it Confirmed', async (t) => {
  const { cases, op, id, agent, add } = await setup(t);
  const entry = await add('Confirmed', 'ev_00000001');
  const result = await agent.call('update_entry', {
    entryId: entry.id,
    version: entry.version,
    value: {
      section: 'findings',
      kind: 'item',
      text: 'Two charges, fixed typo',
      pill: 'Confirmed',
      detail: entry.detail,
    },
  });
  assert.equal(result.isError, undefined, result.content[0].text);
  const after = cases.read(id, op()).entries.find((e) => e.id === entry.id);
  assert.equal(after.pill, 'Confirmed');
  assert.equal(after.detail, label);
});

test('model update with a typed reference becomes Guess', async (t) => {
  const { cases, op, id, agent, add } = await setup(t);
  const entry = await add('Confirmed', 'ev_00000001');
  await agent.call('update_entry', {
    entryId: entry.id,
    version: entry.version,
    value: {
      section: 'findings',
      kind: 'item',
      text: 'Two charges',
      pill: 'Confirmed',
      detail: 'Stripe ch_999',
    },
  });
  const after = cases.read(id, op()).entries.find((e) => e.id === entry.id);
  assert.equal(after.pill, 'Guess');
});

const stored = async (s, detail) => {
  const { entryId } = await s.cases.edit(
    s.id,
    undefined,
    {
      section: 'findings',
      kind: 'item',
      text: 'Two charges',
      pill: 'Confirmed',
      detail,
    },
    s.op(),
  );
  return s.cases.read(s.id, s.op()).entries.find((e) => e.id === entryId);
};
for (const [name, detail] of [
  ['person-typed reference', 'Stripe ch_123'],
  [
    'Read: label from another chat',
    'Read: Stripe retrieve_charge ch_999 at 2026-12-06T00:00:00.000Z',
  ],
])
  test(`model rewrite of a ${name} finding becomes Guess`, async (t) => {
    const s = await setup(t);
    const entry = await stored(s, detail);
    assert.equal(entry.pill, 'Confirmed');
    const result = await s.agent.call('update_entry', {
      entryId: entry.id,
      version: entry.version,
      value: {
        section: 'findings',
        kind: 'item',
        text: 'Rewritten',
        pill: 'Confirmed',
        detail,
      },
    });
    assert.equal(result.isError, undefined, result.content[0].text);
    const after = s.cases
      .read(s.id, s.op())
      .entries.find((e) => e.id === entry.id);
    assert.equal(after.pill, 'Guess');
  });

for (const record of [
  '[EMAIL]',
  'Refund for double charge',
  'ch_' + 'a'.repeat(107),
  'José',
])
  test(`read with record ${record.slice(0, 20)} keeps a valid label`, async (t) => {
    const odd = { ...read, record };
    const value = readLabel(odd, 'Stripe');
    assert.equal(caseEvidence(value), value);
    assert.ok(!value.includes(record));
    const s = await setup(t, odd);
    const entry = await s.add('Confirmed', 'ev_00000001');
    assert.equal(entry.pill, 'Confirmed');
    assert.equal(entry.detail, value);
  });

test('long tool names pass', () => {
  const value = readLabel({ ...read, tool: 'a'.repeat(120) }, 'Stripe');
  assert.equal(caseEvidence(value), value);
});
