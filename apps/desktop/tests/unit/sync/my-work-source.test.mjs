import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ZendeskRemote } from '../../../src/main/integrations/zendesk.ts';
import { observeZendeskReplies } from '../../../src/main/features/auto-run/customer-replies.ts';

const after = '2026-12-17T00:00:00.000Z';
const at = '2026-12-17T00:05:00.000Z';
const through = '2026-12-17T00:10:00.000Z';

test('Zendesk counts only public comments actually submitted by the end-user requester', async (t) => {
  const urls = [];
  const comment = {
    type: 'Comment',
    author_id: 71,
    public: true,
    created_at: at,
    body: 'private payload',
  };
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname, searchParams } = new URL(url);
    urls.push(pathname);
    if (pathname.endsWith('/47.json'))
      return Response.json({ ticket: { id: 47, requester_id: 71 } });
    if (pathname.endsWith('/71.json'))
      return Response.json({ user: { id: 71, role: 'end-user' } });
    if (pathname.endsWith('/comments.json')) {
      if (searchParams.get('page[after]') === 'cursor-value')
        return Response.json({
          comments: [{ ...comment, id: 10, audit_id: 110 }],
        });
      return Response.json({
        comments: [
          { ...comment, id: 13, audit_id: 113, author_id: 72 },
          { ...comment, id: 12, audit_id: 112, public: false },
          { ...comment, id: 11, audit_id: 111 },
        ],
        meta: { has_more: true, after_cursor: 'cursor-value' },
        links: { next: 'https://another.example.test/leak' },
      });
    }
    if (pathname.endsWith('/111.json'))
      return Response.json({
        audit: { id: 111, ticket_id: 47, author_id: 72 },
      });
    if (pathname.endsWith('/110.json'))
      return Response.json({
        audit: {
          id: 110,
          ticket_id: 47,
          author_id: 71,
          events: [{ id: 10, type: 'Comment', public: true }],
        },
      });
    assert.fail(pathname);
  });
  const remote = new ZendeskRemote(
    {
      access: 'read',
      actions: [],
      site: 'https://acme.zendesk.com',
      clientId: 'test',
      tokens: {
        access_token: 'fixture',
        token_type: 'Bearer',
        scope: 'tickets:read users:read',
      },
    },
    async () => {},
    async () => {},
  );
  t.after(() => remote.close());
  assert.deepEqual(await remote.requesterReplies(47, after, through), [
    { eventId: '10', at },
  ]);
  assert.equal(
    urls.filter((path) => path.endsWith('/comments.json')).length,
    2,
  );
});

test('the watcher uses the original tenant and ticket and leaves the interval retryable after a lost acknowledgement', async () => {
  const target = {
    caseId: 'original',
    generation: 1,
    requestKey: 'zd:acme:47',
    after,
  };
  const saved = [];
  let fail = true;
  const read = async (site, id) => {
    assert.equal(site, 'acme');
    assert.equal(id, 47);
    return [
      { eventId: '10', at },
      { eventId: '10', at },
    ];
  };
  const record = async (batch) => {
    saved.push(batch);
    if (fail) throw TypeError('Failed to fetch');
  };
  const watch = {
    through,
    targets: [target, { ...target, requestKey: 'zd:other:47' }],
  };
  await assert.rejects(
    observeZendeskReplies('acme', watch, read, record, () => {}),
    /Failed to fetch/,
  );
  fail = false;
  await observeZendeskReplies('acme', watch, read, record, () => {});
  assert.deepEqual(saved, [
    {
      caseId: 'original',
      generation: 1,
      requestKey: 'zd:acme:47',
      through,
      events: [{ eventId: '10', at }],
    },
    {
      caseId: 'original',
      generation: 1,
      requestKey: 'zd:acme:47',
      through,
      events: [{ eventId: '10', at }],
    },
    {
      caseId: 'original',
      generation: 1,
      requestKey: 'zd:acme:47',
      through,
      events: [],
    },
  ]);
});
