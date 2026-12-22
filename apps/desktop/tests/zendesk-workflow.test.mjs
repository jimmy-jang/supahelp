import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ZendeskConnector } from '../src/main/features/zendesk/service.ts';
import { ZendeskRemote } from '../src/main/integrations/zendesk.ts';
import { zendeskFixture } from './support/zendesk-server.mjs';
import { registerZendeskIpc } from '../src/main/features/zendesk/ipc.ts';

async function setup(t, access = 'write') {
  const fixture = await zendeskFixture();
  let saved;
  const store = {
    load: async () => saved,
    save: async (value) => {
      saved = structuredClone(value);
    },
  };
  const connector = new ZendeskConnector(
    store,
    (url) => fixture.authorize(url),
    () => {},
    (record, save, open) =>
      new ZendeskRemote(record, save, open, fixture.origin, 0),
    'public-client',
  );
  t.after(async () => {
    await connector.close();
    await fixture.close();
  });
  const status = await connector.connect({
    site: 'acme',
    access,
  });
  assert.equal(status.state, 'connected', status.message);
  return {
    connector,
    fixture,
    store,
    agent: await connector.agent('chat-zendesk'),
  };
}
async function proposed(connector) {
  for (let i = 0; i < 100; i++) {
    const action = connector
      .snapshot()
      .actions.find((action) => action.status === 'pending');
    if (action) return action;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error('Approval was not published.');
}
test('Resolve notes retain source authority and cannot be repeated with changed body after verification', async (t) => {
  const { connector, fixture } = await setup(t);
  const agent = await connector.agent('resolve-chat', {
    caseId: 'case-a',
    resolutionId: 'resolve-a',
  });
  const read = JSON.parse(
    (await agent.call('get_ticket', { ticket_id: 123 })).content[0].text,
  );
  const pending = agent.call('add_internal_note', {
    ticket_id: 123,
    body: 'What fixed it: retry guard',
    updated_stamp: read.updated_at,
  });
  const receipt = await proposed(connector);
  assert.deepEqual(receipt.source, {
    caseId: 'case-a',
    resolutionId: 'resolve-a',
  });
  assert.equal(fixture.writes.length, 0);
  await connector.decide(receipt.id, 'approve');
  await pending;
  assert.equal(connector.snapshot().actions[0].status, 'verified');
  await assert.rejects(
    agent.call('add_internal_note', {
      ticket_id: 123,
      body: 'Different retry text',
      updated_stamp: read.updated_at,
    }),
    /already exists/,
  );
  assert.equal(fixture.writes.length, 1);
});

test('an uncertain Resolve note requires the existing explicit reconciliation before a new proposal', async (t) => {
  const { connector, fixture } = await setup(t),
    agent = await connector.agent('resolve-chat', {
      caseId: 'case-b',
      resolutionId: 'resolve-b',
    });
  const ticket = JSON.parse(
    (await agent.call('get_ticket', { ticket_id: 123 })).content[0].text,
  );
  fixture.failures.set('/api/v2/tickets/123/audits/1.json', 503);
  const sent = agent.call('add_internal_note', {
    ticket_id: 123,
    body: 'What fixed it',
    updated_stamp: ticket.updated_at,
  });
  const first = await proposed(connector);
  await connector.decide(first.id, 'approve');
  await sent;
  assert.equal(connector.snapshot().actions[0].status, 'unknown');
  await assert.rejects(
    agent.call('add_internal_note', {
      ticket_id: 123,
      body: 'Changed body',
      updated_stamp: fixture.ticket.updated_at,
    }),
    /already exists/,
  );
  await connector.decide(first.id, 'checked');
  const retried = agent
    .call('add_internal_note', {
      ticket_id: 123,
      body: 'Changed body',
      updated_stamp: fixture.ticket.updated_at,
    })
    .catch((error) => error);
  const next = await proposed(connector);
  assert.notEqual(next.id, first.id);
  await connector.decide(next.id, 'deny');
  await retried;
  assert.equal(fixture.writes.length, 1);
});
test('Zendesk setup reads identity and grants, then sends and independently verifies an approved public reply', async (t) => {
  const { connector, fixture, agent, store } = await setup(t);
  assert.equal(connector.snapshot().account, 'Test Agent');
  assert.deepEqual(connector.snapshot().scopes, [
    'tickets:read',
    'users:read',
    'tickets:write',
  ]);
  assert.doesNotMatch(
    JSON.stringify(connector.snapshot()),
    /zendesk-fixture-access|zendesk-fixture-refresh/,
  );
  const read = await agent.call('get_ticket', { ticket_id: 123 });
  const ticket = JSON.parse(read.content[0].text);
  const write = agent.call('reply_to_ticket', {
    ticket_id: 123,
    body: 'We are investigating checkout.',
    updated_stamp: ticket.updated_at,
  });
  const action = await proposed(connector);
  assert.equal(fixture.writes.length, 0);
  assert.equal(action.arguments.body, 'We are investigating checkout.');
  await connector.decide(action.id, 'approve');
  await write;
  assert.deepEqual(fixture.comments, [
    { id: 1, body: 'We are investigating checkout.', public: true },
  ]);
  assert.equal((await store.load()).actions[0].status, 'verified');
  assert.ok(
    fixture.requests.some(
      (request) => request.path === '/api/v2/tickets/123/audits/1.json',
    ),
  );
  await connector.disconnect();
  assert.equal((await store.load()).tokens, undefined);
  await assert.rejects(
    agent.call('get_ticket', { ticket_id: 123 }),
    /disconnected/,
  );
});
test('Zendesk sign-in asks for ticket_views:read only when Autopilot is available', async (t) => {
  const fixture = await zendeskFixture();
  const opened = [];
  let autoRun = () => false;
  const connector = new ZendeskConnector(
    { load: async () => undefined, save: async () => {} },
    (url) => {
      opened.push(new URL(url).searchParams.get('scope'));
      return fixture.authorize(url);
    },
    () => {},
    (record, save, open) =>
      new ZendeskRemote(record, save, open, fixture.origin, 0, () => autoRun()),
    'public-client',
  );
  t.after(async () => {
    await connector.close();
    await fixture.close();
  });
  const connect = async (access) =>
    assert.equal(
      (await connector.connect({ site: 'acme', access })).state,
      'connected',
    );
  // Without Autopilot: exactly the scopes from before views were needed.
  await connect('read');
  await connect('write');
  autoRun = () => true;
  await connect('read');
  assert.deepEqual(connector.snapshot().scopes, [
    'tickets:read',
    'users:read',
    'ticket_views:read',
  ]);
  await connect('write');
  // A flag that cannot be read never blocks the sign-in.
  autoRun = () => {
    throw Error('signed out');
  };
  await connect('read');
  assert.deepEqual(opened, [
    'tickets:read users:read',
    'tickets:read users:read tickets:write',
    'tickets:read users:read ticket_views:read',
    'tickets:read users:read tickets:write ticket_views:read',
    'tickets:read users:read',
  ]);
  // Every connect is a new sign-in, not the stored token.
  assert.equal(
    fixture.requests.filter(
      (r) =>
        r.path === '/oauth/tokens' &&
        r.body.grant_type === 'authorization_code',
    ).length,
    5,
  );
});
test('Autopilot asks the shared Zendesk client for views', async (t) => {
  const fixture = await zendeskFixture();
  const opened = [];
  const connector = new ZendeskConnector(
    { load: async () => undefined, save: async () => {} },
    (url) => {
      opened.push(new URL(url).searchParams.get('scope'));
      return fixture.authorize(url);
    },
    () => {},
    (record, save, open) =>
      new ZendeskRemote(record, save, open, fixture.origin, 0, () => true),
    'zdg-supahelp',
  );
  t.after(async () => {
    await connector.close();
    await fixture.close();
  });
  for (const access of ['read', 'write'])
    await connector.connect({ site: 'acme', access });
  assert.deepEqual(opened, [
    'tickets:read users:read ticket_views:read',
    'tickets:read users:read tickets:write ticket_views:read',
  ]);
});
test('a failed Zendesk reconnect keeps the stored site and access for a retry', async (t) => {
  const fixture = await zendeskFixture();
  const opened = [];
  let fail = false;
  const connector = new ZendeskConnector(
    { load: async () => undefined, save: async () => {} },
    (url) => {
      opened.push(new URL(url).searchParams.get('scope'));
      return fail
        ? Promise.reject(Error('Zendesk sign-in cancelled.'))
        : fixture.authorize(url);
    },
    () => {},
    (record, save, open) =>
      new ZendeskRemote(record, save, open, fixture.origin, 0),
    'public-client',
    {
      principal: () => 'acct-a',
      generation: () => 1,
      canUse: async () => true,
    },
  );
  t.after(async () => {
    await connector.close();
    await fixture.close();
  });
  await connector.connect({ site: 'acme', access: 'write' });
  fail = true;
  assert.equal((await connector.reconnect()).state, 'error');
  // Tokens are gone, the setup is not.
  const failed = connector.snapshot();
  assert.deepEqual(failed.setup, { site: failed.site, access: 'write' });
  assert.equal(failed.setupBy, 'acct-a');
  fail = false;
  assert.equal((await connector.reconnect()).state, 'connected');
  const write = 'tickets:read users:read tickets:write';
  assert.deepEqual(opened, [write, write, write]);
});

test('a Zendesk reconnect refuses another account', async (t) => {
  const fixture = await zendeskFixture();
  let principal = 'acct-a';
  const opened = [];
  const connector = new ZendeskConnector(
    { load: async () => undefined, save: async () => {} },
    (url) => {
      opened.push(url);
      return fixture.authorize(url);
    },
    () => {},
    (record, save, open) =>
      new ZendeskRemote(record, save, open, fixture.origin, 0),
    'public-client',
    {
      principal: () => principal,
      generation: () => 1,
      canUse: async () => true,
    },
  );
  t.after(async () => {
    await connector.close();
    await fixture.close();
  });
  await connector.connect({ site: 'acme', access: 'write' });
  principal = 'acct-b';
  await assert.rejects(connector.reconnect(), /Connect Zendesk/);
  assert.equal(opened.length, 1);
});
test('a Zendesk connection saved before setupBy belongs to the account that restores it', async (t) => {
  const fixture = await zendeskFixture();
  const opened = [];
  const connector = new ZendeskConnector(
    {
      load: async () => ({
        access: 'write',
        actions: [],
        site: 'https://acme.zendesk.com',
        clientId: 'public-client',
        tokens: {
          access_token: 'zendesk-fixture-access',
          token_type: 'bearer',
          scope: 'tickets:read users:read tickets:write',
        },
      }),
      save: async () => {},
    },
    (url) => {
      opened.push(new URL(url).searchParams.get('scope'));
      return fixture.authorize(url);
    },
    () => {},
    (record, save, open) =>
      new ZendeskRemote(record, save, open, fixture.origin, 0),
    'public-client',
    {
      principal: () => 'acct-a',
      generation: () => 1,
      canUse: async () => true,
    },
  );
  t.after(async () => {
    await connector.close();
    await fixture.close();
  });
  assert.equal((await connector.status()).setupBy, 'acct-a');
  assert.equal((await connector.reconnect()).state, 'connected');
  assert.deepEqual(opened, ['tickets:read users:read tickets:write']);
});
const legacyRecord = () => ({
  access: 'write',
  actions: [],
  site: 'https://acme.zendesk.com',
  clientId: 'public-client',
  tokens: {
    access_token: 'zendesk-fixture-access',
    token_type: 'bearer',
    scope: 'tickets:read users:read tickets:write',
  },
});

test('a guest cannot reconnect an older connection that another account owns', async (t) => {
  const fixture = await zendeskFixture();
  const opened = [];
  const connector = new ZendeskConnector(
    { load: async () => legacyRecord(), save: async () => {} },
    (url) => {
      opened.push(url);
      return fixture.authorize(url);
    },
    () => {},
    (record, save, open) =>
      new ZendeskRemote(record, save, open, fixture.origin, 0),
    'public-client',
    // The guest is current; the connection is acct-a's.
    { principal: () => null, generation: () => 1, canUse: async () => false },
  );
  t.after(async () => {
    await connector.close();
    await fixture.close();
  });
  await connector.status();
  await assert.rejects(connector.reconnect(), /Connect Zendesk/);
  assert.equal(opened.length, 0);
  // acct-a's tokens are kept.
  assert.deepEqual(connector.snapshot().scopes, [
    'tickets:read',
    'users:read',
    'tickets:write',
  ]);
});

test('a guest setup is stored as the guest, not as no one', async (t) => {
  const fixture = await zendeskFixture();
  const connector = new ZendeskConnector(
    { load: async () => undefined, save: async () => {} },
    (url) => fixture.authorize(url),
    () => {},
    (record, save, open) =>
      new ZendeskRemote(record, save, open, fixture.origin, 0),
    'public-client',
    { principal: () => null, generation: () => 1, canUse: async () => true },
  );
  t.after(async () => {
    await connector.close();
    await fixture.close();
  });
  await connector.connect({ site: 'acme', access: 'read' });
  assert.equal(connector.snapshot().setupBy, null);
});

test('an account switch during restore adopts no one', async (t) => {
  let principal = 'acct-a';
  const connector = new ZendeskConnector(
    { load: async () => legacyRecord(), save: async () => {} },
    async () => {},
    () => {},
    () => ({
      connect: async () => {
        principal = 'acct-b';
      },
      close: async () => {},
    }),
    'public-client',
    {
      principal: () => principal,
      generation: () => (principal === 'acct-a' ? 1 : 2),
      canUse: async () => true,
    },
  );
  t.after(() => connector.close());
  await connector.status();
  assert.equal(connector.snapshot().setupBy, undefined);
});
test('Zendesk internal notes remain private and status changes are read back', async (t) => {
  const { connector, fixture, agent } = await setup(t);
  const note = agent.call('add_internal_note', {
    ticket_id: 123,
    body: 'Internal evidence',
    updated_stamp: fixture.ticket.updated_at,
  });
  await connector.decide((await proposed(connector)).id, 'approve');
  await note;
  assert.equal(fixture.comments[0].public, false);
  fixture.comments[0].attachments = [
    { content_url: 'https://example.invalid/signed-private-attachment' },
  ];
  const comments = await agent.call('list_comments', { ticket_id: 123 });
  assert.equal(JSON.parse(comments.content[0].text).comments[0].public, false);
  assert.doesNotMatch(comments.content[0].text, /signed-private-attachment/);
  const status = agent.call('update_ticket', {
    ticket_id: 123,
    status: 'pending',
    updated_stamp: fixture.ticket.updated_at,
  });
  await connector.decide((await proposed(connector)).id, 'approve');
  await status;
  assert.equal(fixture.ticket.status, 'pending');
  assert.equal(connector.snapshot().actions[0].status, 'verified');
});
test('Zendesk read-only authorization cannot write and rejects invalid tool inputs', async (t) => {
  const { connector, fixture, agent } = await setup(t, 'read');
  assert.equal(connector.snapshot().access, 'read');
  assert.ok(agent.tools.some((tool) => tool.name === 'search_customers'));
  assert.ok(agent.tools.every((tool) => tool.annotations.readOnlyHint));
  await assert.rejects(
    agent.call('reply_to_ticket', { ticket_id: 123, body: 'No' }),
    /available/,
  );
  await assert.rejects(
    agent.call('get_ticket', { ticket_id: '../users' }),
    /inputs/,
  );
  await assert.rejects(
    agent.call('get_customer', { customer_id: '../users' }),
    /inputs/,
  );
  assert.equal(fixture.writes.length, 0);
});
test('revoked Zendesk authorization marks the connection for sign-in and invalidates existing agents', async (t) => {
  const { connector, fixture, agent } = await setup(t);
  fixture.failures.set('/api/v2/tickets/123.json', 401);
  await assert.rejects(
    agent.call('get_ticket', { ticket_id: 123 }),
    /Reconnect/,
  );
  assert.equal(connector.snapshot().state, 'error');
  assert.deepEqual(connector.snapshot().tools, []);
  assert.match(connector.snapshot().message, /sign in again/i);
  await assert.rejects(
    agent.call('get_ticket', { ticket_id: 123 }),
    /disconnected/,
  );
});
test('a transient Zendesk API failure preserves the authorized connection', async (t) => {
  const { connector, fixture, agent } = await setup(t);
  fixture.failures.set('/api/v2/tickets/123.json', 503);
  await assert.rejects(
    agent.call('get_ticket', { ticket_id: 123 }),
    /complete/,
  );
  assert.equal(connector.snapshot().state, 'connected');
  fixture.failures.clear();
  await agent.call('get_ticket', { ticket_id: 123 });
});
for (const status of [401, 503]) {
  test(`an accepted reply with a failed audit check (${status}) cannot be repeated without checking its outcome`, async (t) => {
    const { connector, fixture, agent } = await setup(t);
    fixture.failures.set('/api/v2/tickets/123/audits/1.json', status);
    const args = {
      ticket_id: 123,
      body: 'Only one customer reply',
      updated_stamp: fixture.ticket.updated_at,
    };
    const write = agent.call('reply_to_ticket', args);
    await connector.decide((await proposed(connector)).id, 'approve');
    await write;
    assert.equal(fixture.comments.length, 1);
    assert.equal(connector.snapshot().actions[0].status, 'unknown');
    assert.equal(
      connector.snapshot().state,
      status === 401 ? 'error' : 'connected',
    );
    fixture.failures.clear();
    let currentAgent = agent;
    if (status === 401) {
      await connector.connect({
        site: 'acme',
        access: 'write',
      });
      currentAgent = await connector.agent('chat-after-reconnect');
    }
    await assert.rejects(
      currentAgent.call('reply_to_ticket', {
        ...args,
        updated_stamp: fixture.ticket.updated_at,
      }),
      /uncertain/,
    );
    assert.equal(fixture.writes.length, 1);
  });
}
test('Zendesk concurrent edits and uncertain replies cannot be silently retried with a fresh version stamp', async (t) => {
  const { connector, fixture, agent } = await setup(t);
  const write = agent.call('reply_to_ticket', {
    ticket_id: 123,
    body: 'Only once',
    updated_stamp: fixture.ticket.updated_at,
  });
  const failure = assert.rejects(write, /ticket changed/);
  const action = await proposed(connector);
  fixture.ticket.updated_at = '2026-11-07T00:01:00Z';
  await connector.decide(action.id, 'approve');
  await failure;
  assert.equal(connector.snapshot().actions[0].status, 'unknown');
  await assert.rejects(
    agent.call('reply_to_ticket', {
      ticket_id: 123,
      body: 'Only once',
      updated_stamp: fixture.ticket.updated_at,
    }),
    /uncertain/,
  );
  assert.equal(fixture.writes.length, 0);
});
test('Zendesk rotates expiring tokens before API requests without exposing them', async (t) => {
  const fixture = await zendeskFixture();
  const record = {
    site: 'https://acme.zendesk.com',
    clientId: 'public-client',
    access: 'read',
    actions: [],
  };
  const remote = new ZendeskRemote(
    record,
    async () => {},
    (url) => fixture.authorize(url),
    fixture.origin,
    0,
  );
  t.after(async () => {
    await remote.close();
    await fixture.close();
  });
  await remote.connect(true);
  record.expiresAt = 1;
  const result = await remote.callTool('get_ticket', { ticket_id: 123 });
  assert.equal(record.tokens.access_token, 'zendesk-fixture-access-1');
  assert.doesNotMatch(JSON.stringify(result), /zendesk-fixture-access/);
  assert.equal(
    fixture.requests.filter(
      (request) => request.body?.grant_type === 'refresh_token',
    ).length,
    1,
  );
});
test('Zendesk IPC rejects untrusted frames, arbitrary hosts, secrets and malformed decisions', async (t) => {
  const { connector } = await setup(t, 'read');
  const handlers = new Map();
  const frame = {};
  const contents = { mainFrame: frame, getURL: () => 'file:///app/index.html' };
  const event = { sender: contents, senderFrame: frame };
  registerZendeskIpc(
    { handle: (name, run) => handlers.set(name, run) },
    () => ({ webContents: contents }),
    'file:///app/index.html',
    connector,
    { refreshTools() {} },
  );
  assert.equal(
    (await handlers.get('zendesk:status')({ ...event, senderFrame: {} })).ok,
    false,
  );
  assert.equal(
    (
      await handlers.get('zendesk:connect')(event, {
        site: 'acme',
        clientId: 'public-client',
        access: 'read',
        accessToken: 'do-not-accept',
      })
    ).ok,
    false,
  );
  assert.equal(
    (
      await handlers.get('zendesk:connect')(event, {
        site: 'https://evil.test',
        access: 'read',
      })
    ).ok,
    false,
  );
  assert.equal(
    (
      await handlers.get('zendesk:decide')(event, {
        id: 'missing',
        decision: 'yes',
      })
    ).ok,
    false,
  );
});

test('a denied reply carries the durable cancellation across the MCP bridge', async (t) => {
  const { connector, agent, fixture } = await setup(t);
  const { connectorAgent } =
    await import('../src/main/integrations/connector-agent.ts');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } =
    await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const bridge = await connectorAgent('zendesk', agent);
  t.after(() => bridge.close());
  const client = new Client({ name: 'receipt-test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(bridge.url), {
      requestInit: { headers: { Authorization: 'Bearer ' + bridge.token } },
    }),
  );
  t.after(() => client.close());
  const reply = client.callTool({
    name: 'reply_to_ticket',
    arguments: {
      ticket_id: 123,
      body: 'We are investigating.',
      updated_stamp: fixture.ticket.updated_at,
    },
  });
  const receipt = await proposed(connector);
  await connector.decide(receipt.id, 'deny');
  const result = await reply;
  assert.equal(fixture.writes.length, 0);
  assert.equal(result.structuredContent?.receipt?.id, receipt.id);
  assert.equal(result.structuredContent?.receipt?.status, 'cancelled');
});

test('clarification, revision, cancellation and send use the saved public reply', async (t) => {
  const { chatWorkAgent } =
    await import('../src/main/features/chat/chat-work.ts');
  const { connector, agent, fixture } = await setup(t);
  const saved = {};
  const open = () =>
    chatWorkAgent({
      current: () => saved,
      save: (update) => Object.assign(saved, update),
      receipts: async () => connector.snapshot().actions,
      zendesk: { site: 'https://acme.zendesk.com', agent },
    });
  let work = open();
  await work.call('ask_chat_choice', {
    question: 'Which draft?',
    options: ['Customer reply', 'Case Resolution'],
  });
  assert.deepEqual(saved.clarification.options, [
    'Customer reply',
    'Case Resolution',
  ]);
  delete saved.clarification;
  await work.call('save_zendesk_reply', {
    ticket_id: 123,
    body: 'We are investigating.',
    version: 0,
  });
  const first = work.call('propose_zendesk_reply', { version: 1 });
  const denied = assert.rejects(first, /cancelled/);
  const firstReceipt = await proposed(connector);
  assert.deepEqual(firstReceipt.draftReview, { version: 1 });
  await connector.decide(firstReceipt.id, 'deny');
  await denied;
  work = open();
  const body = 'Hi,\n\nWe are investigating the widget.\n\nBest,\nSupport';
  await work.call('save_zendesk_reply', { ticket_id: 123, body, version: 1 });
  assert.equal(
    (await work.call('propose_zendesk_reply', { version: 1 })).isError,
    true,
  );
  const send = work.call('propose_zendesk_reply', { version: 2 });
  const receipt = await proposed(connector);
  assert.deepEqual(receipt.draftReview, { version: 2 });
  assert.equal(receipt.arguments.body, body);
  assert.equal(fixture.writes.length, 0);
  fixture.failures.set('/api/v2/tickets/123/audits/1.json', 503);
  await connector.decide(receipt.id, 'approve');
  await send;
  assert.equal(fixture.writes.length, 1);
  assert.equal(connector.snapshot().actions[0].status, 'unknown');
  assert.equal(
    (
      await work.call('save_zendesk_reply', {
        ticket_id: 123,
        body: body + '!',
        version: 2,
      })
    ).isError,
    undefined,
  );
  await assert.rejects(
    work.call('propose_zendesk_reply', { version: 3 }),
    /uncertain/,
  );
  fixture.failures.clear();
  await agent.call('check_reply_receipt', { id: receipt.id });
  assert.equal(connector.snapshot().actions[0].status, 'verified');
  assert.equal(fixture.writes.length, 1);
});

test('manual review records whether a public reply was found', async (t) => {
  const { connector, agent, fixture } = await setup(t);
  fixture.failures.set('/api/v2/tickets/123/audits/1.json', 503);
  const args = {
    ticket_id: 123,
    updated_stamp: fixture.ticket.updated_at,
    body: 'One public reply',
  };
  const sent = agent.call('reply_to_ticket', args);
  const receipt = await proposed(connector);
  await connector.decide(receipt.id, 'approve');
  await sent;
  await connector.decide(receipt.id, 'checked');
  await assert.rejects(
    agent.call('reply_to_ticket', { ...args, body: 'Reformatted reply' }),
    /uncertain/,
  );
  await connector.decide(receipt.id, 'reply-found');
  assert.equal(connector.snapshot().actions[0].zendeskReview, 'reply-found');
  await assert.rejects(
    connector.decide(receipt.id, 'reply-not-found'),
    /no longer awaiting/,
  );
  await assert.rejects(agent.call('reply_to_ticket', args), /already verified/);
  assert.equal(fixture.writes.length, 1);
});

test('draft review submits the saved version to approval with no model turn', async (t) => {
  const { connector, fixture } = await setup(t);
  const handlers = new Map();
  const frame = {};
  const contents = { mainFrame: frame, getURL: () => 'file:///app/index.html' };
  const event = { sender: contents, senderFrame: frame };
  const draft = {
    site: 'https://acme.zendesk.com',
    ticketId: 123,
    body: 'Hi,\n\nWe are checking the settings.',
    version: 2,
  };
  registerZendeskIpc(
    { handle: (name, run) => handlers.set(name, run) },
    () => ({ webContents: contents }),
    'file:///app/index.html',
    connector,
    {
      readCustomerReply(id, version) {
        assert.equal(id, 'review-chat');
        assert.equal(version, draft.version);
        return { ...draft };
      },
    },
  );
  const review = handlers.get('chat:review-customer-reply');
  assert.equal(typeof review, 'function');
  assert.equal(
    (await review(event, { chatId: 'review-chat', version: 1 })).ok,
    false,
  );
  const request = { chatId: 'review-chat', version: 2 };
  const stale = review(event, request);
  const first = await proposed(connector);
  draft.version++;
  await connector.decide(first.id, 'approve');
  assert.equal((await stale).ok, true);
  assert.equal(fixture.writes.length, 0);
  const current = review(event, { ...request, version: 3 });
  const receipt = await proposed(connector);
  assert.equal(receipt.arguments.body, draft.body);
  assert.equal(receipt.arguments.ticket_id, 123);
  assert.equal(fixture.writes.length, 0);
  await connector.decide(receipt.id, 'approve');
  assert.equal((await current).ok, true);
  assert.deepEqual(
    fixture.comments.map(({ body, public: visible }) => [body, visible]),
    [[draft.body, true]],
  );
});

test('structured questions preserve choice details and support a required typed answer', async () => {
  const { chatWorkAgent } =
    await import('../src/main/features/chat/chat-work.ts');
  const work = {};
  const agent = chatWorkAgent({
    current: () => work,
    save: (update) => Object.assign(work, update),
    receipts: async () => [],
  });
  await agent.call('ask_chat_choice', {
    question: 'Which draft?',
    options: [
      { label: 'Customer reply', detail: 'Draft an investigation update.' },
      { label: 'Resolution', detail: 'Record what fixed the case.' },
    ],
  });
  assert.deepEqual(work.clarification.options, [
    'Customer reply',
    'Resolution',
  ]);
  assert.deepEqual(work.clarification.details, [
    'Draft an investigation update.',
    'Record what fixed the case.',
  ]);
  delete work.clarification;
  await agent.call('ask_chat_question', { question: 'What fixed the issue?' });
  assert.equal(work.clarification.question, 'What fixed the issue?');
  assert.deepEqual(work.clarification.options, []);
});

test('evidence opens only the stored ticket on the current Zendesk site', async (t) => {
  const { connector, fixture } = await setup(t);
  const handlers = new Map();
  const frame = {};
  const contents = { mainFrame: frame, getURL: () => 'file:///app/index.html' };
  const event = { sender: contents, senderFrame: frame };
  const opened = [];
  registerZendeskIpc(
    { handle: (name, run) => handlers.set(name, run) },
    () => ({ webContents: contents }),
    'file:///app/index.html',
    connector,
    {
      readChatEvidence: (id, ticketId) =>
        id === 'current-chat' && ticketId === 123
          ? { site: 'https://acme.zendesk.com', ticketId }
          : undefined,
    },
    async (url) => {
      opened.push(url);
    },
  );
  const open = handlers.get('zendesk:open-chat-evidence');
  assert.equal(
    (await open(event, { chatId: 'other-chat', ticketId: 123 })).ok,
    false,
  );
  assert.equal(
    (await open(event, { chatId: 'current-chat', ticketId: 7 })).ok,
    false,
  );
  assert.equal(
    (await open(event, { chatId: 'current-chat', ticketId: 123 })).ok,
    true,
  );
  assert.deepEqual(opened, ['https://acme.zendesk.com/agent/tickets/123']);
  await connector.connect({ site: 'other', access: 'write' });
  assert.equal(
    (await open(event, { chatId: 'current-chat', ticketId: 123 })).ok,
    false,
  );
  assert.equal(opened.length, 1);
  assert.equal(fixture.writes.length, 0);
});

test('connected non-Zendesk destinations can save an exact draft without executing a write', async () => {
  const { chatWorkAgent } =
    await import('../src/main/features/chat/chat-work.ts');
  const work = {};
  const agent = chatWorkAgent({
    current: () => work,
    save: (change) => Object.assign(work, change),
    receipts: async () => [],
    destinations: new Map([
      [
        'slack',
        {
          destination: 'Slack',
          binding: 'workspace-a',
          tools: [
            {
              name: 'post_message',
              inputSchema: {
                type: 'object',
                properties: {
                  channel: { type: 'string' },
                  text: { type: 'string' },
                },
                required: ['channel', 'text'],
                additionalProperties: false,
              },
            },
          ],
        },
      ],
    ]),
  });
  const request = {
    connection: 'slack',
    operation: 'post_message',
    parameters: { channel: 'case-updates', text: 'Checking.' },
    version: 0,
  };
  assert.equal(
    (await agent.call('save_connector_draft', request)).isError,
    undefined,
  );
  assert.deepEqual(work.connectorDraft.parameters, request.parameters);
  assert.equal(
    (await agent.call('save_connector_draft', request)).isError,
    true,
  );
  assert.equal(
    (
      await agent.call('save_connector_draft', {
        ...request,
        connection: 'missing',
        version: 1,
      })
    ).isError,
    true,
  );
});
