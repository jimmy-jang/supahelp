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
