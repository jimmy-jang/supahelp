import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { EMAIL_SHAPED } from '@supahelp/contracts/auto-run';
import { registerCollaborationIpc } from '../../../src/main/features/collaboration/ipc.ts';

// A team workspace whose local notification file cannot be read.
function team() {
  const accountId = randomUUID();
  const context = {
    generation: 1,
    accountId,
    context: {
      kind: 'team',
      organizationId: randomUUID(),
      workspaceId: randomUUID(),
    },
  };
  const f = {
    context,
    caseId: randomUUID(),
    entryId: randomUUID(),
    held: [],
    read: [],
  };
  const event = { id: randomUUID(), documentId: f.caseId };
  const handlers = new Map();
  const transport = {
    holdAnswer: async (_w, candidate) => f.held.push(candidate),
    readEvent: async (_w, id) => f.read.push(id),
  };
  registerCollaborationIpc(
    { handle: (channel, run) => handlers.set(channel, run) },
    {
      snapshot: () => ({ cases: [] }),
      assertContext: (stamp) => assert.deepEqual(stamp, context),
      operationSignal: () => new AbortController().signal,
    },
    {
      activate: async () => {},
      guard: () => ({ accountId, enrollment: 'e' }),
      cases: () => [
        {
          id: f.caseId,
          entries: [
            {
              id: f.entryId,
              section: 'questions',
              recipientId: accountId,
              pill: 'Open',
              version: 1,
            },
          ],
        },
      ],
      online: async (run) => run(transport, context.context.workspaceId),
      onlineFor: async (stamp, run) => {
        assert.deepEqual(stamp, context);
        return run(
          transport,
          context.context.workspaceId,
          new AbortController().signal,
        );
      },
      collaboration: async () => ({
        members: [],
        candidates: [],
        events: [event],
        preferences: {},
      }),
    },
    { assertCurrentContext() {} },
    undefined,
    async () => ({}),
    {
      local: async () => {
        throw Error('notification store');
      },
      preferences: async () => {},
      deliver: async () => {},
    },
  );
  f.events = [event];
  f.call = (kind, input = {}) =>
    handlers.get(`sync:${kind}`)(undefined, { context, ...input });
  return f;
}

test('a failing local notification store does not fail a team command', async () => {
  const f = team();
  const feed = await f.call('collaboration');
  assert.equal(feed.ok, true);
  assert.deepEqual(feed.value.events, f.events);
  const id = randomUUID();
  assert.equal((await f.call('read-notification', { id })).ok, true);
  assert.deepEqual(f.read, [id]);
});

test('a held answer carries nothing the server refuses as an email address', async () => {
  const f = team();
  await f.call('answer', {
    id: randomUUID(),
    caseId: f.caseId,
    entryId: f.entryId,
    base: 1,
    // The masker leaves this one: its domain has an underscore.
    text: 'Ask svc@build_host.internal.io',
  });
  assert.equal(f.held.length, 1);
  assert.doesNotMatch(f.held[0].text, EMAIL_SHAPED);
  assert.equal(f.held[0].text, 'Ask [EMAIL]');
});
