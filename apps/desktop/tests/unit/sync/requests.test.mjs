import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MyWorkService } from '../../../src/main/features/my-work/service.ts';

test('request creation passes through the current Team context and discards a stale acknowledgement', async () => {
  const context = {
    generation: 1,
    accountId: 'account',
    context: {
      kind: 'team',
      organizationId: 'organization',
      workspaceId: 'home',
    },
  };
  let active = true;
  let respond;
  const accounts = {
    assertCurrentContext(stamp) {
      assert.equal(stamp, context);
      if (!active) throw Error('case-context');
    },
    snapshot: () => ({
      view: {
        organizations: [{ id: 'organization', access: 'active' }],
        workspaces: [
          { id: 'home', organizationId: 'organization', role: 'member' },
        ],
      },
    }),
  };
  const draft = {
    commandId: 'command',
    workspaceId: 'home',
    destinationId: 'other-team',
  };
  const service = new MyWorkService(
    accounts,
    {
      createRequest(organizationId, input) {
        assert.equal(organizationId, 'organization');
        assert.equal(input, draft);
        return new Promise((resolve) => {
          respond = resolve;
        });
      },
    },
    () => new AbortController().signal,
  );
  const pending = service.createRequest(context, draft);
  active = false;
  respond({ id: 'request' });
  await assert.rejects(pending, /case-context/);
});

test('outbound preview masks secrets, customer contact details and private links', async () => {
  const { maskRequestText } = await import('@supahelp/contracts/sync');
  const input =
    'Email alice@example.test, call +1 415 555 0123. token=abc123 https://internal.example.test/case/12';
  const preview = maskRequestText(input);
  assert.equal(preview, 'Email [EMAIL], call [PHONE]. token=[SECRET] [LINK]');
  assert.equal(maskRequestText(preview), preview);
  assert.equal(
    maskRequestText('[private attachment](../secure/file.png)'),
    '[LINK]',
  );
  assert.equal(
    maskRequestText('See supahelp:case/123 or www.example.test/ticket'),
    'See [LINK] or [LINK]',
  );
});

test('request queue binds to the receiving workspace and drops a stale response', async () => {
  const context = {
    generation: 1,
    accountId: 'responder',
    context: {
      kind: 'team',
      organizationId: 'organization',
      workspaceId: 'receiving',
    },
  };
  let active = true;
  let deliver;
  const accounts = {
    assertCurrentContext() {
      if (!active) throw Error('case-context');
    },
    snapshot: () => ({
      view: {
        organizations: [{ id: 'organization', access: 'active' }],
        workspaces: [
          { id: 'receiving', organizationId: 'organization', role: 'member' },
        ],
      },
    }),
  };
  const service = new MyWorkService(
    accounts,
    {
      requestQueue(organizationId, workspaceId) {
        assert.equal(organizationId, 'organization');
        assert.equal(workspaceId, 'receiving');
        return new Promise((resolve) => {
          deliver = resolve;
        });
      },
    },
    () => new AbortController().signal,
  );
  const pending = service.requestQueue(context);
  active = false;
  deliver({ count: 1, rows: [{ id: 'private-request' }] });
  await assert.rejects(pending, /case-context/);
});

test('an investigation chat is private to its approved workspace context and is reused', async () => {
  const { ChatService } =
    await import('../../../src/main/features/chat/service.ts');
  const chats = new ChatService({}, () => {});
  const context = {
    generation: 1,
    accountId: 'responder',
    context: {
      kind: 'team',
      organizationId: 'organization',
      workspaceId: 'receiving',
    },
  };
  const target = {
    organizationId: 'organization',
    workspaceId: 'receiving',
    id: 'request',
  };
  const id = chats.openRequestInvestigation(target, context);
  assert.equal(chats.openRequestInvestigation(target, context), id);
  assert.deepEqual(
    chats.visibleSnapshot(context).chats.map((chat) => chat.id),
    [id],
  );
  assert.equal(
    chats.visibleSnapshot({ ...context, generation: 2 }).chats.length,
    0,
  );
  assert.equal(
    chats.visibleSnapshot({
      ...context,
      context: { ...context.context, workspaceId: 'other' },
    }).chats.length,
    0,
  );
  assert.equal(
    chats.visibleSnapshot({
      ...context,
      context: { kind: 'personal' },
    }).chats.length,
    0,
  );
  await chats.close();
});
