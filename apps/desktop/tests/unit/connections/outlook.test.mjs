import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Connections } from '../../../src/main/features/connections/service.ts';
import { providerFor } from '../../../src/main/integrations/connection-providers.ts';

const graph = 'https://graph.microsoft.com';
const own = 'jane@example.test';
const shared = 'support@example.test';
const customer = 'customer@example.test';
const replyTo = 'replies@example.test';
const sharedPath = `/v1.0/users/${encodeURIComponent(shared)}`;
const json = (value, status = 200) => Response.json(value, { status });
const result = (value) => JSON.parse(value.content[0].text);

function fixture(
  t,
  {
    denied = false,
    lost = false,
    rejected = false,
    otherAccount = false,
    access = 'write',
  } = {},
) {
  const prior = process.env.SUPAHELP_OUTLOOK_CLIENT_ID;
  process.env.SUPAHELP_OUTLOOK_CLIENT_ID = 'fixture-outlook-app';
  t.after(() => {
    if (prior === undefined) delete process.env.SUPAHELP_OUTLOOK_CLIENT_ID;
    else process.env.SUPAHELP_OUTLOOK_CLIENT_ID = prior;
  });
  const writes = [];
  const consent = [];
  const searches = [];
  const records = new Map();
  let service;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'login.microsoftonline.com') {
      const form = new URLSearchParams(init.body);
      assert.equal(form.get('client_id'), 'fixture-outlook-app');
      assert.equal(form.has('client_secret'), false);
      if (form.get('grant_type') === 'refresh_token') {
        assert.equal(form.get('refresh_token'), 'refresh-graph-token');
        return json({ access_token: 'renewed-graph-token', expires_in: 3600 });
      }
      assert.ok(form.get('code_verifier'));
      const scopes = consent.at(-1).searchParams.get('scope');
      return json({
        access_token: url.pathname.includes('/organizations/')
          ? 'shared-graph-token'
          : 'own-graph-token',
        refresh_token: 'refresh-graph-token',
        scope: scopes,
      });
    }
    assert.equal(url.origin, graph);
    const token = new Headers(init.headers).get('authorization');
    if (url.pathname === '/v1.0/me')
      return json({
        id:
          otherAccount && token === 'Bearer shared-graph-token'
            ? 'different-account-id'
            : 'microsoft-account-id',
        mail: own,
      });
    if (url.pathname === '/v1.0/me/mailFolders/inbox')
      return json({ id: 'personal-inbox' });
    if (url.pathname === `${sharedPath}/mailFolders/inbox`)
      return denied ? json({}, 403) : json({ id: 'shared-inbox' });
    if (init.method === 'POST') {
      writes.push({ url: url.pathname, body: JSON.parse(init.body) });
      if (lost) throw Error('Connection dropped after request');
      if (rejected) return json({}, 403);
      return new Response(null, { status: 202 });
    }
    const message = {
      id: 'graph-message-id',
      subject: 'Customer question',
      body: { contentType: 'text', content: 'Could you help?' },
      from: { emailAddress: { address: customer } },
      replyTo: [{ emailAddress: { address: replyTo } }],
    };
    if (url.pathname.endsWith('/messages')) {
      searches.push({ url, token });
      return json({
        value: [message],
        ...(!url.searchParams.has('$skiptoken')
          ? {
              '@odata.nextLink': `${url.origin}${url.pathname}?$skiptoken=fixture-page&$select=id,subject,from,receivedDateTime,webLink`,
            }
          : {}),
      });
    }
    assert.ok(url.pathname.endsWith('/messages/graph-message-id'));
    return json(message);
  });
  const buildService = () =>
    new Connections(
      (id) => ({
        load: async () => records.get(id),
        save: async (record) => records.set(id, structuredClone(record)),
      }),
      async (address) => {
        const url = new URL(address);
        consent.push(url);
        assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
        const callback = new URL(url.searchParams.get('redirect_uri'));
        callback.searchParams.set('state', url.searchParams.get('state'));
        callback.searchParams.set('code', 'fixture-code');
        const response = await realFetch(callback);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('connection'), 'close');
        await response.text();
      },
      () => {},
    );
  service = buildService();
  t.after(() => service.close());
  const connection = () =>
    service.snapshot().connections.find((item) => item.id === 'outlook');
  return {
    service,
    consent,
    writes,
    searches,
    connection,
    async restart() {
      await service.close();
      records.get('outlook').expiresAt = Date.now() - 1;
      service = buildService();
      await service.status();
      return (await service.agents('chat')).find(
        (item) => item.id === 'outlook',
      ).agent;
    },
    async connect(sharedMailbox = shared) {
      await service.connect({
        id: 'outlook',
        access,
        values: { sharedMailbox },
      });
      assert.equal(connection().state, 'connected');
      return (await service.agents('chat')).find(
        (item) => item.id === 'outlook',
      ).agent;
    },
  };
}

const realFetch = globalThis.fetch;

async function pending(connection) {
  for (let i = 0; i < 100; i++) {
    const action = connection().actions.find(
      (item) => item.status === 'pending',
    );
    if (action) return action;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail('Expected an Outlook approval');
}

test('Outlook shared replies use the approved sender and original Reply-To', async (t) => {
  assert.equal(providerFor('outlook').name, 'Outlook');
  const { service, connection, consent, writes, connect } = fixture(t);
  const agent = await connect();
  assert.match(consent[0].pathname, /\/common\//);
  assert.match(consent[1].pathname, /\/organizations\//);
  assert.match(consent[1].searchParams.get('scope'), /Mail.Send.Shared/);
  const search = result(
    await agent.call('search_mail', { mailbox: shared, query: 'customer' }),
  );
  const messageId = search.messages[0].id;
  await assert.rejects(
    agent.call('read_mail', { mailbox: own, messageId }),
    /mailbox/i,
  );
  const sending = agent.call('reply_to_mail', {
    mailbox: shared,
    messageId,
    body: 'Hello\nHere is the answer.',
  });
  sending.catch(() => {});
  const action = await pending(connection);
  assert.equal(action.arguments.from, shared);
  assert.deepEqual(action.arguments.to, [replyTo]);
  assert.equal(action.arguments.subject, 'Re: Customer question');
  assert.equal(action.arguments.body, 'Hello\nHere is the answer.');
  assert.deepEqual(writes, []);
  await service.decide('outlook', action.id, 'approve');
  assert.match(result(await sending).status, /accepted/i);
  assert.equal(writes[0].url, `${sharedPath}/messages/graph-message-id/reply`);
  assert.equal(writes[0].body.message.from.emailAddress.address, shared);
  assert.equal(
    writes[0].body.message.toRecipients[0].emailAddress.address,
    replyTo,
  );
  assert.equal(writes[0].body.message.body.content, action.arguments.body);
  assert.match(connection().actions[0].message, /accepted/i);
});

test('a denied shared mailbox keeps signed-in mail available and restricts senders', async (t) => {
  const { connection, connect } = fixture(t, { denied: true });
  const agent = await connect();
  assert.match(connection().message, /shared mailbox/i);
  assert.match(connection().account, /jane@example\.test/);
  assert.equal(
    result(await agent.call('search_mail', { query: 'customer' })).messages
      .length,
    1,
  );
  await assert.rejects(
    agent.call('search_mail', { mailbox: shared, query: 'customer' }),
    /invalid|mailbox/i,
  );
});

test('read-only Outlook uses a read grant and exposes only read tools', async (t) => {
  const { connect, consent } = fixture(t, { access: 'read' });
  const agent = await connect('');
  assert.equal(consent.length, 1);
  assert.doesNotMatch(consent[0].searchParams.get('scope'), /Mail.Send/);
  assert.deepEqual(
    agent.tools.map((tool) => tool.name),
    ['search_mail', 'read_mail'],
  );
});

test('a saved Outlook connection refreshes and search continuations stay scoped to their query and mailbox', async (t) => {
  const { connect, restart, searches, consent } = fixture(t);
  await connect();
  const agent = await restart();
  assert.equal(consent.length, 2);
  const args = { mailbox: shared, query: 'customer' };
  const first = result(await agent.call('search_mail', args));
  assert.equal(searches[0].token, 'Bearer renewed-graph-token');
  await assert.rejects(
    agent.call('search_mail', {
      ...args,
      mailbox: own,
      pageToken: first.nextPageToken,
    }),
    /mailbox/,
  );
  await assert.rejects(
    agent.call('search_mail', {
      ...args,
      query: 'other',
      pageToken: first.nextPageToken,
    }),
    /continuation/,
  );
  const second = result(
    await agent.call('search_mail', {
      ...args,
      pageToken: first.nextPageToken,
    }),
  );
  assert.equal(searches[1].url.searchParams.get('$skiptoken'), 'fixture-page');
  assert.equal(second.messages.length, 1);
  assert.equal(second.nextPageToken, undefined);
});

test('shared mailbox consent cannot switch the signed-in Microsoft account', async (t) => {
  const { connect, searches, connection } = fixture(t, { otherAccount: true });
  const agent = await connect();
  assert.match(connection().message, /shared mailbox could not connect/i);
  await agent.call('search_mail', { query: 'customer' });
  assert.equal(searches[0].token, 'Bearer own-graph-token');
});

test('Outlook reports a definite Microsoft permission denial without changing the sender', async (t) => {
  const { connect, service, connection, writes } = fixture(t, {
    rejected: true,
  });
  const agent = await connect();
  const sending = agent.call('send_mail', {
    mailbox: shared,
    to: [customer],
    subject: 'Update',
    body: 'Here is the update.',
  });
  sending.catch(() => {});
  await service.decide('outlook', (await pending(connection)).id, 'approve');
  await assert.rejects(sending, /mailbox access/);
  assert.equal(connection().actions[0].status, 'failed');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].url, `${sharedPath}/sendMail`);
});

test('cancelled Outlook mail sends nothing and a lost response blocks a repeat', async (t) => {
  const { connect, service, connection, writes } = fixture(t, { lost: true });
  const agent = await connect('');
  const args = {
    to: [customer],
    subject: 'Update',
    body: 'Here is the update.',
  };
  const first = agent.call('send_mail', args);
  first.catch(() => {});
  await service.decide('outlook', (await pending(connection)).id, 'deny');
  await assert.rejects(first, /cancel/i);
  assert.deepEqual(writes, []);
  const second = agent.call('send_mail', args);
  second.catch(() => {});
  await service.decide('outlook', (await pending(connection)).id, 'approve');
  await assert.rejects(second, /uncertain|check Outlook/i);
  assert.equal(connection().actions[0].status, 'unknown');
  assert.equal(writes.length, 1);
  await assert.rejects(
    agent.call('send_mail', args),
    /already exists|uncertain/,
  );
  assert.equal(writes.length, 1);
});
