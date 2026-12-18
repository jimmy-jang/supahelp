import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergePublicationMatches } from '../../../src/main/features/playbooks/search.ts';

test('search keeps the reviewed version and deduplicates its workspace source', () => {
  const local = {
    id: 'source',
    title: 'Workspace title',
    excerpt: 'Internal evidence',
  };
  const other = {
    id: 'other',
    title: 'Other workspace Playbook',
    excerpt: 'Verified',
  };
  const approved = {
    ref: { id: 'publication', version: 1 },
    title: 'Troubleshooting',
    text: 'Flush the session cache.',
    localPlaybookId: local.id,
    maintainedBy: 'Support',
    audience: 'organization',
    publishedAt: '2026-12-17T00:00:00.000Z',
  };
  const matches = mergePublicationMatches('cache', [local, other], [approved]);
  assert.deepEqual(
    matches.map(({ id }) => id),
    ['publication', 'other'],
  );
  assert.equal(matches[0].publication.ref.version, 1);
  assert.doesNotMatch(
    JSON.stringify(matches),
    /Internal evidence|Workspace title/,
  );
});

test('the chat tool reads only the attached publication version using the current investigation', async () => {
  const { playbookAgent } =
    await import('../../../src/main/features/playbooks/agent.ts');
  const signal = new AbortController().signal;
  const calls = [];
  const ref = { id: 'publication', version: 1 };
  const target = { kind: 'request', id: 'investigation' };
  const books = {
    cases: { operationSignal: () => signal },
    async publication(command) {
      calls.push(command);
      return {
        ref,
        title: 'Troubleshooting',
        text: 'Flush the cache.',
        localPlaybookId: 'source',
      };
    },
  };
  const context = { context: { kind: 'team' } };
  const agent = playbookAgent(
    books,
    [],
    { signal, context },
    undefined,
    false,
    undefined,
    {
      ref,
      target: () => target,
    },
  );
  assert.equal(
    (
      await agent.call('read_published_playbook', {
        ref: { ...ref, version: 2 },
      })
    ).isError,
    true,
  );
  assert.deepEqual(calls, []);
  const reply = await agent.call('read_published_playbook', {});
  assert.deepEqual(calls, [{ action: 'use', ref, target }]);
  assert.deepEqual(JSON.parse(reply.content[0].text), {
    ref,
    title: 'Troubleshooting',
    text: 'Flush the cache.',
  });
});
