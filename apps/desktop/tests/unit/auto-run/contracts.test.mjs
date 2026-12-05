import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkedAutoRunSettings,
  checkedDecision,
  checkedHandoff,
  formatRequestKey,
  parseRequestKey,
} from '@supahelp/contracts/auto-run';
import {
  CASE_STATUS_LABELS,
  isManualCaseStatus,
} from '@supahelp/contracts/cases';

// One hole and no element.
const sparse = [];
sparse.length = 1;

test('request keys round-trip', () => {
  const z = { kind: 'zendesk', subdomain: 'acme', ticketId: 48213 };
  assert.equal(formatRequestKey(z), 'zd:acme:48213');
  assert.deepEqual(parseRequestKey('zd:acme:48213'), z);
  const s = {
    kind: 'slack',
    team: 'T01ABCDE',
    channel: 'C01ABCDE',
    ts: '1732700000.123456',
  };
  assert.equal(formatRequestKey(s), 'sl:T01ABCDE:C01ABCDE:1732700000.123456');
  assert.deepEqual(
    parseRequestKey('sl:T01ABCDE:C01ABCDE:1732700000.123456'),
    s,
  );
});

test('bad keys are rejected', () => {
  for (const k of [
    'zd:Acme:1',
    'zd:acme:x',
    'zd:acme:01',
    'zd:acme:1:2',
    'zd:acme:99999999999999999999',
    'sl:t:c:1',
    'sl:T01ABCDE:C01ABCDE:1732700000.1',
    'gh:a:1',
    1,
  ])
    assert.equal(parseRequestKey(k), undefined, String(k));
  assert.throws(
    () => formatRequestKey({ kind: 'zendesk', subdomain: 'a:b', ticketId: 1 }),
    /invalid-input/,
  );
  const slackParts = {
    team: 'T01ABCDE',
    channel: 'C01ABCDE',
    ts: '1732700000.123456',
  };
  for (const bad of [null, { kind: 'email', ...slackParts }])
    assert.throws(() => formatRequestKey(bad), /invalid-input/);
});

test('run statuses are labelled and not manual', () => {
  assert.equal(CASE_STATUS_LABELS.running, 'Investigating');
  assert.equal(CASE_STATUS_LABELS.inv, 'In progress');
  assert.deepEqual(
    ['queued', 'running', 'resume', 'handoff', 'dismissed'].map(
      (s) => CASE_STATUS_LABELS[s],
    ),
    ['Queued', 'Investigating', 'Resume required', 'Handed off', 'Dismissed'],
  );
  for (const s of ['queued', 'running', 'resume', 'handoff', 'dismissed'])
    assert.equal(isManualCaseStatus(s), false);
});

test('checkedHandoff enforces limits', () => {
  const base = { found: [], notDone: [], next: 'n' };
  for (const bad of [
    { next: 'x'.repeat(1001) },
    { found: Array(11).fill('a') },
    { notDone: ['x'.repeat(501)] },
    { found: [1] },
    { found: 'a' },
    { next: undefined },
    { draftReply: 'x'.repeat(4001) },
    { stoppedReason: 'tired' },
    { stoppedDetail: 'x'.repeat(501) },
    { extra: true },
    // A hole in a sparse array is not a string.
    { found: sparse },
  ])
    assert.throws(() => checkedHandoff({ ...base, ...bad }), /invalid-input/);
  assert.throws(() => checkedHandoff(null), /invalid-input/);
  assert.equal(
    checkedHandoff({
      found: ['a'],
      notDone: [],
      next: 'n',
      stoppedReason: 'closed',
    }).stoppedReason,
    'closed',
  );
  const full = {
    found: Array(10).fill('x'.repeat(500)),
    notDone: [],
    next: 'x'.repeat(1000),
    draftReply: 'x'.repeat(4000),
  };
  assert.deepEqual(checkedHandoff(full), full);
});

test('checkedAutoRunSettings enforces shape and the 20 source limit', () => {
  const zendesk = {
    kind: 'zendesk-view',
    site: 'acme',
    id: 7,
    name: 'Unsolved',
  };
  const slack = {
    kind: 'slack-channel',
    team: 'T01ABCDE',
    id: 'C01ABCDE',
    name: 'support',
  };
  const settings = {
    model: { provider: 'claude', model: 'claude-sonnet-5-5' },
    sources: [zendesk, slack],
    version: 0,
  };
  assert.deepEqual(checkedAutoRunSettings(settings), settings);
  assert.equal(
    checkedAutoRunSettings({ ...settings, sources: Array(20).fill(slack) })
      .sources.length,
    20,
  );
  for (const bad of [
    { sources: Array(21).fill(slack) },
    { sources: [{ ...zendesk, id: '7' }] },
    { sources: [{ ...zendesk, site: 'https://acme.zendesk.com' }] },
    { sources: [{ ...zendesk, site: 'Acme' }] },
    { sources: sparse },
    { sources: [{ ...slack, id: 'c1' }] },
    { sources: [{ ...slack, token: 'x' }] },
    { sources: [{ kind: 'github', id: 'a', name: 'a' }] },
    { model: { provider: 'other', model: 'm' } },
    { version: -1 },
    { enabled: true },
  ])
    assert.throws(
      () => checkedAutoRunSettings({ ...settings, ...bad }),
      /invalid-input/,
    );
});

test('mail request keys round-trip and reject unscoped or unsafe IDs', () => {
  const mailbox = 'a'.repeat(64);
  for (const kind of ['gmail', 'outlook']) {
    const ref = { kind, mailbox, messageId: 'A/B+C=' };
    assert.deepEqual(parseRequestKey(formatRequestKey(ref)), ref);
    assert.throws(
      () => formatRequestKey({ ...ref, mailbox: 'person@example.test' }),
      /invalid-input/,
    );
    for (const messageId of ['..', 'a:b', '../a', 'a?b', 'a'.repeat(513)])
      assert.throws(
        () => formatRequestKey({ ...ref, messageId }),
        /invalid-input/,
      );
  }
});

const DECISION = {
  id: '6f1c2a54-8d3e-4b7a-9c10-2e5f7a8b9c01',
  requestType: 'billing',
  conclusion: 'The customer was charged twice.',
  confidence: 'high',
  evidence: ['Two charges of $149 on the same day.'],
  notChecked: [],
  options: [
    {
      id: 'refund',
      label: 'Refund the duplicate',
      reason: 'It is a duplicate.',
      recommended: true,
      action: {
        connection: 'stripe',
        operation: 'refund_charge',
        draftVersion: 1,
      },
    },
    { id: 'reply', label: 'Ask first', reason: 'Be sure.', reply: 'Hi' },
  ],
};

test('checkedDecision accepts a refund decision', () => {
  assert.deepEqual(checkedDecision(DECISION), DECISION);
});

test('checkedDecision limits', () => {
  const [a, b] = DECISION.options;
  const plain = { ...b, id: 'c' };
  const bad = [
    { options: [{ ...a, recommended: undefined }, b] },
    { options: [a, { ...b, recommended: true }] },
    { options: [a] },
    { options: [a, b, plain, { ...plain, id: 'd' }, { ...plain, id: 'e' }] },
    { options: [{ ...a, id: 'Bad Id' }, b] },
    { conclusion: 'x'.repeat(501) },
    { evidence: Array(11).fill('e') },
    { evidence: ['x'.repeat(301)] },
    { options: [a, { ...b, id: 'refund' }] },
    {
      options: [{ ...a, action: { ...a.action, draftVersion: 0 } }, b],
    },
    { options: [{ ...a, action: { ...a.action, operation: 'bad op' } }, b] },
    { extra: true },
  ];
  for (const change of bad)
    assert.throws(
      () => checkedDecision({ ...DECISION, ...change }),
      /invalid-input/,
    );
});

test('checkedDecision allows 300-character evidence', () => {
  const decision = { ...DECISION, evidence: ['x'.repeat(300)] };
  assert.deepEqual(checkedDecision(decision), decision);
});

test('checkedDecision accepts any connector operation name', () => {
  const [a, b] = DECISION.options;
  const action = { ...a.action, operation: 'createRefund' };
  const decision = { ...DECISION, options: [{ ...a, action }, b] };
  assert.deepEqual(checkedDecision(decision), decision);
});

test('checkedHandoff keeps a valid decision', () => {
  const handoff = { found: [], notDone: [], next: 'n', decision: DECISION };
  assert.deepEqual(checkedHandoff(handoff), handoff);
});

test('checkedHandoff without decision is unchanged', () => {
  const handoff = { found: ['a'], notDone: [], next: 'n' };
  assert.deepEqual(checkedHandoff(handoff), handoff);
});
