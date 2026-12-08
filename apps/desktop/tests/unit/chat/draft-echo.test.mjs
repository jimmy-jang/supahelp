import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withoutDraftText } from '../../../src/main/features/chat/service.ts';

const draft = `Hi,

Since the widget shows in preview and the snippet is in the page source, the embed is likely fine.

Please check these in order:

1. Console errors. On the live pricing page, open DevTools and reload.
2. Network request. Filter for "widget" and reload.

Could you send a screenshot of the Console errors?`;

test('a quoted copy of the saved draft is removed', () => {
  const quoted = draft
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
  const reply = `I shortened the draft and saved it as version 2.\n\nThe new version:\n\n${quoted}\n\nTell me when you want it sent.`;
  assert.equal(
    withoutDraftText(reply, [draft]),
    'I shortened the draft and saved it as version 2.\n\nThe new version:\n\nTell me when you want it sent.',
  );
});

test('a plain copy and a still-streaming copy are removed', () => {
  assert.equal(withoutDraftText(`Saved.\n\n${draft}`, [draft]), 'Saved.');
  assert.equal(
    withoutDraftText(
      `Saved.\n\n> Hi,\n>\n> Since the widget shows in preview and the sni`,
      [draft],
    ),
    'Saved.',
  );
});

test('short shared phrases and unrelated text stay', () => {
  const reply =
    'Hi, I saved it. Please check these in order: the card shows it.';
  assert.equal(withoutDraftText(reply, [draft]), reply);
  assert.equal(withoutDraftText('Nothing to strip.', []), 'Nothing to strip.');
});
