import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatWorkAgent } from '../../../src/main/features/chat/chat-work.ts';
import { readLabel } from '../../../src/main/features/chat/evidence.ts';

const parse = (result) => JSON.parse(result.content[0].text);

const READ = {
  id: 'ev_1a2b3c4d',
  connector: 'stripe',
  tool: 'list_charges',
  record: 'cus_Aaaa1111',
  ids: ['cus_Aaaa1111', 'ch_Aaaa1111', 'ch_Bbbb2222'],
  summary: 'Two charges of 14900 usd for cus_Aaaa1111 on 2026-12-01.',
  checkedAt: '2026-12-06T10:00:00.000Z',
};
const DRAFT = {
  connection: 'stripe',
  destination: 'Stripe',
  binding: 'b',
  operation: 'refund_charge',
  parameters: {
    charge_id: 'ch_Bbbb2222',
    customer_id: 'cus_Aaaa1111',
    amount: 14900,
    currency: 'usd',
  },
  version: 1,
};
const ACTION = {
  connection: 'stripe',
  operation: 'refund_charge',
  draftVersion: 1,
};
const PROPOSAL = {
  requestType: 'billing',
  conclusion: 'The customer was charged twice for the same plan.',
  confidence: 'high',
  evidence: [READ.id],
  notChecked: ['Disputes'],
  options: [
    {
      id: 'refund',
      label: 'Refund the duplicate charge',
      reason: 'Two identical charges on one day.',
      recommended: true,
      action: ACTION,
    },
    { id: 'ask', label: 'Ask the customer', reason: 'Confirm first.' },
  ],
};

const BEFORE = { id: 'earlier' };

function agent(work = {}) {
  work = { reads: [READ], connectorDraft: DRAFT, decision: BEFORE, ...work };
  const tools = chatWorkAgent({
    current: () => work,
    save: (update) => {
      work = { ...work, ...update };
    },
    receipts: async () => [],
    labelOf: (read) => readLabel(read, 'Stripe'),
  });
  return { tools, work: () => work };
}

test('refund decision is stored', async () => {
  assert.ok(!READ.summary.includes('ch_Bbbb2222'));
  const { tools, work } = agent();
  const result = await tools.call('propose_decision', PROPOSAL);
  assert.notEqual(result.isError, true, result.content[0].text);
  const { decision } = work();
  assert.deepEqual(parse(result), { decisionId: decision.id });
  assert.match(decision.id, /^[0-9a-f-]{36}$/);
  assert.match(decision.evidence[0], /^Read: /);
  assert.equal(decision.evidence[0], readLabel(READ, 'Stripe'));
  assert.deepEqual(decision.options[0].action, ACTION);
});

test('unknown evidence id is refused', async () => {
  const { tools, work } = agent();
  const result = await tools.call('propose_decision', {
    ...PROPOSAL,
    evidence: [READ.id, 'ev_deadbeef'],
  });
  assert.equal(result.isError, true);
  assert.equal(
    parse(result).error,
    'Unknown evidence ID ev_deadbeef. Cite only IDs returned by reads in this chat.',
  );
  assert.equal(work().decision, BEFORE);
});

test('action must match draft version', async () => {
  const { tools, work } = agent({ connectorDraft: { ...DRAFT, version: 2 } });
  const result = await tools.call('propose_decision', PROPOSAL);
  assert.equal(result.isError, true);
  assert.equal(
    parse(result).error,
    'The prepared action does not match the saved draft. Save it again.',
  );
  assert.equal(work().decision, BEFORE);
  const none = agent({ connectorDraft: undefined });
  assert.equal(
    parse(await none.tools.call('propose_decision', PROPOSAL)).error,
    'The prepared action does not match the saved draft. Save it again.',
  );
});

test('unread target is refused', async () => {
  const { tools, work } = agent({
    connectorDraft: {
      ...DRAFT,
      parameters: { ...DRAFT.parameters, charge_id: 'ch_Zzzz9999' },
    },
  });
  const result = await tools.call('propose_decision', PROPOSAL);
  assert.equal(result.isError, true);
  assert.equal(
    parse(result).error,
    'The prepared action targets ch_Zzzz9999, which no read in this chat returned.',
  );
  assert.equal(work().decision, BEFORE);
});

test('new proposal replaces old', async () => {
  const { tools, work } = agent();
  const first = parse(await tools.call('propose_decision', PROPOSAL));
  const second = parse(
    await tools.call('propose_decision', {
      ...PROPOSAL,
      conclusion: 'Only one charge is a duplicate.',
    }),
  );
  assert.notEqual(first.decisionId, second.decisionId);
  assert.equal(work().decision.id, second.decisionId);
  assert.equal(work().decision.conclusion, 'Only one charge is a duplicate.');
});

test('input outcome is ignored', async () => {
  const { tools, work } = agent();
  const result = await tools.call('propose_decision', {
    ...PROPOSAL,
    id: '6f1c2a54-8d3e-4b7a-9c10-2e5f7a8b9c01',
    outcome: { kind: 'accepted', at: '2026-12-06T10:00:00.000Z' },
  });
  assert.notEqual(result.isError, true, result.content[0].text);
  assert.equal(work().decision.outcome, undefined);
  assert.notEqual(work().decision.id, '6f1c2a54-8d3e-4b7a-9c10-2e5f7a8b9c01');
});

test('invalid decision is refused and keeps the earlier one', async () => {
  const { tools, work } = agent();
  await tools.call('propose_decision', PROPOSAL);
  const before = work().decision;
  const [a, b] = PROPOSAL.options;
  const result = await tools.call('propose_decision', {
    ...PROPOSAL,
    options: [a, { ...b, id: 'refund' }],
  });
  assert.equal(result.isError, true);
  assert.equal(work().decision, before);
});

test('two recommended options are refused with the rules', async () => {
  const { tools, work } = agent();
  const [a, b] = PROPOSAL.options;
  const result = await tools.call('propose_decision', {
    ...PROPOSAL,
    options: [a, { ...b, recommended: true }],
  });
  assert.equal(result.isError, true);
  assert.equal(
    parse(result).error,
    'Use 2–4 options with unique ids, exactly one with recommended: true and the others omitting recommended (do not send false); evidence and notChecked up to 10 items each; text limits: conclusion and rootCause 500, reason/risk and each notChecked item 300, label 80, reply 4000.',
  );
  assert.equal(work().decision, BEFORE);
});

const CREDIT = {
  connection: 'stripe',
  destination: 'Stripe',
  binding: 'b',
  operation: 'add_credit',
  parameters: { id: 'cus_Zzzz9999', amount: 14900, currency: 'usd' },
  version: 1,
};
const CREDIT_PROPOSAL = {
  ...PROPOSAL,
  options: [
    {
      ...PROPOSAL.options[0],
      action: {
        connection: 'stripe',
        operation: 'add_credit',
        draftVersion: 1,
      },
    },
    PROPOSAL.options[1],
  ],
};

test('unread id target is refused', async () => {
  const { tools, work } = agent({ connectorDraft: CREDIT });
  const result = await tools.call('propose_decision', CREDIT_PROPOSAL);
  assert.equal(result.isError, true);
  assert.equal(
    parse(result).error,
    'The prepared action targets cus_Zzzz9999, which no read in this chat returned.',
  );
  assert.equal(work().decision, BEFORE);
});

test('read id target is accepted', async () => {
  const { tools, work } = agent({
    connectorDraft: CREDIT,
    reads: [{ ...READ, ids: [...READ.ids, 'cus_Zzzz9999'] }],
  });
  const result = await tools.call('propose_decision', CREDIT_PROPOSAL);
  assert.notEqual(result.isError, true, result.content[0].text);
  assert.equal(work().decision.options[0].action.operation, 'add_credit');
});

test('the same ID read in another connector or connection cannot verify a target', async () => {
  for (const read of [
    { ...READ, connector: 'other-stripe' },
    { ...READ, binding: 'previous-grant' },
  ]) {
    const { tools } = agent({ reads: [read] });
    const result = await tools.call('propose_decision', PROPOSAL);
    assert.equal(result.isError, true);
    assert.match(parse(result).error, /no read in this chat/);
  }
});
