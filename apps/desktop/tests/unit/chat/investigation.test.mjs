import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  INVESTIGATION_METHOD,
  guideFor,
  guideText,
  SCENARIO_GUIDES,
} from '../../../src/main/features/chat/investigation.ts';
import { connectedInstructions } from '../../../src/main/integrations/connector-agent.ts';

test('method states the steps in order', () => {
  const at = [
    'start_investigation',
    'update_plan',
    'Ruled out',
    'root cause',
    "couldn't check",
    'save_connector_draft',
    'propose_decision',
    'summary',
  ].map((s) => INVESTIGATION_METHOD.indexOf(s));
  assert.ok(
    at.every((i) => i >= 0),
    String(at),
  );
  assert.deepEqual(
    at,
    [...at].sort((a, b) => a - b),
  );
  assert.equal(new Set(at).size, at.length);
});

test('refund guide covers logs and disputes', () => {
  const text = guideText('refund');
  for (const s of ['list_disputes', 'Sentry', 'refund_charge'])
    assert.ok(text.includes(s), s);
  assert.match(text, /^Checklist: Duplicate or wrong charge \/ refund\n1\. /);
});

test('guideFor maps refund wording', () => {
  assert.equal(guideFor('billing', 'charged twice'), 'refund');
  assert.equal(guideFor('billing', 'update address'), undefined);
  assert.equal(guideFor('question', 'what plan'), 'plan-question');
  assert.equal(guideFor('question', 'how do I reset'), undefined);
});

test('each guide exists and maps', () => {
  assert.equal(guideFor('bug', 'app crashes on save'), 'bug');
  assert.equal(guideFor('access', 'cannot sign in'), 'access');
  assert.equal(guideFor('question', 'price of the pro plan'), 'plan-question');
  assert.equal(guideFor('other', 'csv export is empty'), 'data-export');
  assert.equal(guideFor('bug', 'export hangs'), 'data-export');
  assert.ok(guideText('bug').includes('Sentry'));
  for (const id of ['access', 'plan-question', 'data-export'])
    assert.match(guideText(id), /^Checklist: .+\n1\. /);
});

test('guide keywords match whole words only', () => {
  assert.equal(guideFor('bug', 'urgent, important: app crashes'), 'bug');
  assert.equal(guideFor('question', 'async job explanation'), undefined);
  assert.equal(guideFor('question', 'unlimited seats?'), undefined);
  assert.equal(guideFor('billing', 'surcharge on invoice'), undefined);
  assert.equal(guideFor('billing', 'charged twice'), 'refund');
  assert.equal(guideFor('billing', 'I was overcharged'), 'refund');
  assert.equal(guideFor('billing', 'customer filed a chargeback'), 'refund');
  assert.equal(guideFor('billing', 'refunding the order'), 'refund');
  assert.equal(guideFor('question', 'pricing for teams'), 'plan-question');
});

test('every guide fits update_plan limits', () => {
  for (const [id, guide] of Object.entries(SCENARIO_GUIDES)) {
    assert.ok(guide.checks.length <= 12, id);
    for (const c of guide.checks) assert.ok(c.fact.length <= 120, c.fact);
  }
});

test('connected prompt carries the method', () => {
  assert.ok(
    connectedInstructions(['supahelp-case', 'supahelp-chat']).includes(
      INVESTIGATION_METHOD,
    ),
  );
  assert.ok(!connectedInstructions(['zendesk']).includes(INVESTIGATION_METHOD));
});

test('the method carries out a picked option', () => {
  assert.ok(
    INVESTIGATION_METHOD.includes(
      'When a person picks an option, carry it out',
    ),
  );
});
