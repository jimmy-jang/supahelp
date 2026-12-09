import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  actionFields,
  toolTitle,
} from '../src/renderer/features/chat/action-fields.ts';

test('humanizes tool names', () => {
  assert.equal(toolTitle('create_google_doc'), 'Create Google Doc');
  assert.equal(toolTitle('updateIssue'), 'Update Issue');
  assert.equal(toolTitle('get_ticket_url'), 'Get Ticket URL');
});

test('labels and splits fields by value type', () => {
  const text = 'Summary\n\nDemo refund requests are reviewed.';
  assert.deepEqual(
    actionFields('create_google_doc', { name: 'Refund policy', text }),
    [
      { key: 'name', label: 'Title', text: 'Refund policy', long: false },
      { key: 'text', label: 'Content', text, long: true },
    ],
  );
  assert.deepEqual(
    actionFields('create_issue', {
      file_id: 'abc',
      urgent: true,
      labels: ['bug', 'p1'],
      empty: '',
      gone: null,
      assignee: { user_id: 7 },
    }),
    [
      { key: 'file_id', label: 'File ID', text: 'abc', long: false },
      { key: 'urgent', label: 'Urgent', text: 'Yes', long: false },
      { key: 'labels', label: 'Labels', items: ['bug', 'p1'] },
      {
        key: 'assignee',
        label: 'Assignee',
        fields: [{ key: 'user_id', label: 'User ID', text: '7', long: false }],
      },
    ],
  );
});

test('Outlook draft and approval display the mailbox and message in the same order', () => {
  const message = {
    body: 'Reply',
    subject: 'Update',
    to: ['customer@example.test'],
  };
  const draft = actionFields('send_mail', {
    ...message,
    mailbox: 'help@example.test',
  });
  const approval = actionFields('send_mail', {
    ...message,
    from: 'help@example.test',
  });
  assert.deepEqual(draft, approval);
  assert.deepEqual(
    draft.map(({ label }) => label),
    ['From', 'To', 'Subject', 'Message'],
  );
});

test('Front approval prominently shows the frozen recipients and message', () => {
  const fields = actionFields('send_message', {
    draftId: 'msg_1',
    _review: {
      id: 'msg_1',
      draft_version: 'v1',
      recipients: [
        { handle: 'customer@example.test', role: 'to' },
        { handle: 'colleague@example.test', role: 'cc' },
      ],
      body: 'Reviewed reply',
    },
  });
  assert.deepEqual(fields, [
    { key: 'to', label: 'To', items: ['customer@example.test'] },
    { key: 'cc', label: 'Cc', items: ['colleague@example.test'] },
    { key: 'body', label: 'Message', text: 'Reviewed reply', long: true },
    { key: 'draftId', label: 'Draft ID', text: 'msg_1', long: false },
  ]);
});

const shown = (tool, args, connection = 'stripe') =>
  Object.fromEntries(
    actionFields(tool, args, undefined, connection).map((f) => [f.key, f.text]),
  );

test('shows Stripe minor units as money', () => {
  const refund = { amount: 5800, currency: 'usd' };
  assert.deepEqual(shown('refund_charge', refund), {
    amount: '$58.00',
    currency: 'USD',
  });
  assert.equal(shown('add_credit', refund).amount, '$58.00');
  assert.equal(
    shown('change_plan', { new_price_amount: 0, currency: 'usd' })
      .new_price_amount,
    '$0.00',
  );
  const amount = (value, currency) =>
    shown('refund_charge', { amount: value, currency }).amount;
  assert.equal(amount(5800, 'jpy'), '¥5,800');
  assert.match(amount(5800, 'kwd'), /5\.800$/);
  // Stripe sends ISK and HUF with two decimals, unlike the locale data.
  assert.match(amount(5800, 'isk'), /58\.00$/);
  assert.match(amount(5800, 'huf'), /58\.00$/);
});

test('leaves other amounts exactly as sent', () => {
  const args = { amount: 5800, currency: 'usd' };
  assert.equal(shown('custom_refund', args).amount, '5800');
  assert.equal(
    shown('refund_charge', args, 'custom-mcp-1a2b3c4d').amount,
    '5800',
  );
  assert.equal(shown('refund_charge', { amount: 5800 }).amount, '5800');
  assert.equal(
    shown('refund_charge', { amount: 5800, currency: 'dollars' }).amount,
    '5800',
  );
});

test('formats ISO dates in date fields only', () => {
  const day = new Date('2026-12-12T00:00:00Z').toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const out = shown('save_issue', {
    dueDate: '2026-12-12',
    due_at: '2026-12-12T09:30:00Z',
    title: '2026-12-12',
    start: 'next week',
  });
  assert.equal(out.dueDate, day);
  assert.doesNotMatch(out.due_at, /T09|Z$/);
  assert.equal(out.title, '2026-12-12');
  assert.equal(out.start, 'next week');
});
