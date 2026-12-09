import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  READ_INTENT,
  situationNote,
} from '../../../src/main/features/chat/situation.ts';
import { connectedInstructions } from '../../../src/main/integrations/connector-agent.ts';

const now = new Date('2026-12-09T08:00:00Z');

test('empty chat says nothing is attached', () => {
  const note = situationNote({ messages: [] }, undefined, now);
  assert.match(note, /Date: 2026-12-09/);
  assert.match(note, /No case is attached/);
  assert.match(note, /first message/);
});

test('names the attached case and open chat work', () => {
  const note = situationNote(
    {
      messages: [
        { role: 'user', text: 'hi' },
        { role: 'case', text: 'x' },
      ],
      investigation: {
        goal: 'Why the customer was charged twice',
        requestType: 'billing',
        steps: [{ status: 'done' }, { status: 'pending' }],
      },
      decision: {
        conclusion: 'Retry double-charged.',
        options: [{ id: 'a', label: 'Refund one charge' }],
        outcome: { kind: 'accepted', optionId: 'a' },
      },
      connectorDraft: {
        operation: 'refund_charge',
        connection: 'stripe',
        version: 2,
      },
    },
    'case-412',
    now,
  );
  assert.match(
    note,
    /Case attached to this chat: case-412\. Read it with read_case/,
  );
  assert.match(note, /Earlier messages in this chat: 1\./);
  assert.match(note, /charged twice \(1 of 2 steps done\)/);
  assert.match(note, /Outcome: accepted \(Refund one charge\)/);
  assert.match(note, /refund_charge on stripe, version 2/);
});

test('reasoning rule leads the chat instructions', () => {
  const text = connectedInstructions(['supahelp-chat', 'supahelp-case']);
  assert.ok(text.startsWith(READ_INTENT));
  assert.match(READ_INTENT, /most likely meaning/);
});
