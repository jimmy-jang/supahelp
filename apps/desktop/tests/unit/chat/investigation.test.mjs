import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  INVESTIGATION_METHOD,
  guideFor,
  guideText,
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
  assert.equal(guideFor('question', 'what plan'), undefined);
});

test('connected prompt carries the method', () => {
  assert.ok(
    connectedInstructions(['supahelp-case', 'supahelp-chat']).includes(
      INVESTIGATION_METHOD,
    ),
  );
  assert.ok(!connectedInstructions(['zendesk']).includes(INVESTIGATION_METHOD));
});
