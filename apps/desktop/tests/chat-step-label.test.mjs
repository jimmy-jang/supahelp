import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepLabel } from '../src/renderer/features/chat/step-label.ts';

test('names the connected tool a reply is using', () => {
  assert.deepEqual(stepLabel({ server: 'helpscout', tool: 'list' }), {
    text: 'Using Help Scout…',
    logo: 'helpscout',
  });
  assert.equal(
    stepLabel({ server: 'github_issues', tool: 'x' }).logo,
    'github-issues',
  );
  assert.equal(
    stepLabel({ server: 'supahelp-case', tool: 'read_case' }).text,
    'Reading the case…',
  );
  assert.equal(stepLabel({ server: 'acme', tool: 'x' }).text, 'Using Acme…');
});

test('names the investigation tools', () => {
  const labels = {
    start_investigation: 'Planning the investigation…',
    update_plan: 'Updating the plan…',
    propose_decision: 'Preparing a decision…',
  };
  for (const [tool, text] of Object.entries(labels))
    assert.deepEqual(stepLabel({ server: 'supahelp-chat', tool }), {
      text,
      logo: '',
    });
});

test('describes built-in chat work in user-facing terms', () => {
  const labels = {
    get_chat_work: 'Checking your draft…',
    save_zendesk_reply: 'Saving your reply draft…',
    propose_zendesk_reply: 'Preparing your reply for approval…',
    ask_chat_choice: 'Working on your request…',
    unknown: 'Working on your request…',
  };
  for (const [tool, text] of Object.entries(labels))
    assert.deepEqual(stepLabel({ server: 'supahelp-chat', tool }), {
      text,
      logo: '',
    });
});
