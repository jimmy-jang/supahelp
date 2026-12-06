import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canConfirm,
  confirmLabel,
  shownStep,
  orderedOptions,
  outcomeText,
  usesDraft,
} from '../../../src/renderer/features/chat/decision-model.ts';

const refund = {
  id: 'refund',
  label: 'Refund ch_B',
  reason: 'Duplicate charge.',
  recommended: true,
  action: { connection: 'stripe', operation: 'create_refund', draftVersion: 1 },
};
const ask = { id: 'ask', label: 'Ask the customer', reason: 'Unsure.' };
const reply = { id: 'reply', label: 'Explain', reason: 'R.', reply: 'Hi' };

test('recommended first', () => {
  const decision = { options: [ask, reply, refund] };
  assert.deepEqual(
    orderedOptions(decision).map((o) => o.id),
    ['refund', 'ask', 'reply'],
  );
  assert.deepEqual(
    decision.options.map((o) => o.id),
    ['ask', 'reply', 'refund'],
    'input is not reordered',
  );
});

test('confirm label for a refund', () => {
  assert.equal(confirmLabel(refund, 'refund'), 'Review refund');
  assert.equal(confirmLabel(refund), 'Review action');
  assert.equal(confirmLabel(reply), 'Use this reply');
  assert.equal(confirmLabel(ask), 'Go with this');
});

test('outcome text per kind', () => {
  const at = '2026-12-06T00:00:00.000Z';
  assert.equal(
    outcomeText({ kind: 'accepted', optionId: 'refund', at }, refund),
    'Confirmed: Refund ch_B',
  );
  assert.equal(
    outcomeText({ kind: 'other', optionId: 'ask', at }, ask),
    'Chose: Ask the customer',
  );
  assert.equal(
    outcomeText({ kind: 'declined', reason: 'Already refunded', at }),
    'Declined: Already refunded',
  );
});

test('an option uses a draft only with the same connection, operation and version', () => {
  const draft = {
    connection: 'stripe',
    operation: 'create_refund',
    version: 1,
  };
  assert.equal(usesDraft(refund, draft), true);
  assert.equal(usesDraft(refund, { ...draft, version: 2 }), false);
  assert.equal(usesDraft(refund, { ...draft, operation: 'x' }), false);
  assert.equal(usesDraft(refund, { ...draft, connection: 'y' }), false);
  assert.equal(usesDraft(refund, undefined), false);
  assert.equal(usesDraft(reply, draft), false);
});

test('confirm needs the prepared draft when the option has an action', () => {
  const draft = {
    connection: 'stripe',
    operation: 'create_refund',
    version: 1,
  };
  assert.equal(canConfirm(refund, draft), true);
  assert.equal(canConfirm(refund, { ...draft, version: 2 }), false);
  assert.equal(canConfirm(refund, undefined), false);
  assert.equal(canConfirm(ask, undefined), true);
  assert.equal(canConfirm(reply, draft), true);
  assert.equal(canConfirm(undefined, draft), false);
});

test('an active step is unfinished once nothing runs', () => {
  assert.equal(shownStep('active', true), 'active');
  assert.equal(shownStep('active', false), 'unfinished');
  for (const status of ['pending', 'done', 'skipped'])
    for (const running of [true, false])
      assert.equal(shownStep(status, running), status);
});
