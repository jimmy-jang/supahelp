import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatWorkAgent } from '../../../src/main/features/chat/chat-work.ts';
import { ApiConnection } from '../../../src/main/integrations/connection-api.ts';
import { providerFor } from '../../../src/main/integrations/connection-providers.ts';
import { connectedInstructions } from '../../../src/main/integrations/connector-agent.ts';

test('Slack chat resolves #new_channel and saves a draft without posting', async (t) => {
  const requested = [];
  let privateChannelAvailable = true;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.pathname, '/api/conversations.info');
    assert.equal(init.method, 'GET');
    const id = url.searchParams.get('channel');
    requested.push(id);
    if (id === 'G7654321' && !privateChannelAvailable)
      return Response.json({ ok: false, error: 'channel_not_found' });
    const name = { C1234567: 'new_channel_archive', G7654321: 'new_channel' }[
      id
    ];
    return Response.json({ ok: true, channel: { id, name } });
  });
  const api = new ApiConnection(
    providerFor('slack'),
    {
      access: 'write',
      actions: [],
      values: { channels: 'C1234567,G7654321', clientId: 'test-client' },
      tokens: { access_token: 'test-token', token_type: 'Bearer' },
    },
    async () => {},
    async () => {},
  );
  t.after(() => api.close());
  const tools = await api.listTools();
  assert.equal(
    tools.find((tool) => tool.name === 'find_channel')?.annotations
      .readOnlyHint,
    true,
  );
  const result = await api.callTool('find_channel', { name: '#new_channel' });
  const match = JSON.parse(result.content[0].text);
  assert.deepEqual(match, {
    channels: [{ id: 'G7654321', name: 'new_channel' }],
    formatting: [],
    close: [{ id: 'C1234567', name: 'new_channel_archive' }],
    unavailable: [],
    complete: true,
  });
  assert.deepEqual(requested, ['C1234567', 'G7654321']);
  assert.deepEqual(
    tools.find((tool) => tool.name === 'post_message').inputSchema.properties
      .channel.enum,
    ['C1234567', 'G7654321'],
  );
  let work = {};
  const chat = chatWorkAgent({
    current: () => work,
    save: (update) => {
      work = { ...work, ...update };
    },
    receipts: async () => [],
    destinations: new Map([
      ['slack', { binding: 'test-slack', destination: 'Slack', tools }],
    ]),
    labelOf: () => 'Slack',
  });
  const draft = {
    connection: 'slack',
    operation: 'post_message',
    parameters: {
      channel: match.channels[0].id,
      text: 'We’re investigating.',
    },
    version: 0,
  };
  assert.deepEqual(
    JSON.parse(
      (await chat.call('save_connector_draft', draft)).content[0].text,
    ),
    { saved: true },
  );
  assert.deepEqual(work.connectorDraft.parameters, draft.parameters);
  assert.deepEqual(requested, ['C1234567', 'G7654321']);

  privateChannelAvailable = false;
  const unavailable = await api.callTool('find_channel', {
    name: 'new_channel',
  });
  assert.deepEqual(JSON.parse(unavailable.content[0].text), {
    channels: [],
    formatting: [],
    close: [{ id: 'C1234567', name: 'new_channel_archive' }],
    unavailable: ['G7654321'],
    complete: false,
  });
});

let slackApi;
function slackWith(t, names) {
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const id = url.searchParams.get('channel');
    requested.push(id);
    return names[id]
      ? Response.json({ ok: true, channel: { id, name: names[id] } })
      : Response.json({ ok: false, error: 'channel_not_found' });
  });
  const api = new ApiConnection(
    providerFor('slack'),
    {
      access: 'write',
      actions: [],
      values: {
        channels: Object.keys(names).join(','),
        clientId: 'test-client',
      },
      tokens: { access_token: 'test-token', token_type: 'Bearer' },
    },
    async () => {},
    async () => {},
  );
  t.after(() => api.close());
  slackApi = api;
  const find = async (name) =>
    JSON.parse((await api.callTool('find_channel', { name })).content[0].text);
  return { find, requested };
}

test('Slack #new_channel finds #new-channel as a formatting match', async (t) => {
  const { find, requested } = slackWith(t, { C1234567: 'new-channel' });
  assert.deepEqual(await find('#new_channel'), {
    channels: [],
    formatting: [{ id: 'C1234567', name: 'new-channel' }],
    close: [],
    unavailable: [],
    complete: true,
  });
  assert.deepEqual(requested, ['C1234567']);
});

test('Slack lookup with an unreadable channel is incomplete', async (t) => {
  const { find } = slackWith(t, { C1234567: 'new-channel', G2345678: '' });
  assert.deepEqual(await find('release'), {
    channels: [],
    formatting: [],
    close: [],
    unavailable: ['G2345678'],
    complete: false,
  });
});

test('Slack exact name is kept apart from its formatting twin', async (t) => {
  const { find } = slackWith(t, {
    C1234567: 'new-channel',
    G7654321: 'new_channel',
  });
  const match = await find('new_channel');
  assert.deepEqual(match.channels, [{ id: 'G7654321', name: 'new_channel' }]);
  assert.deepEqual(match.formatting, [{ id: 'C1234567', name: 'new-channel' }]);
});

test('Slack instructions offer close matches instead of asking for an ID', () => {
  const text = connectedInstructions(['slack']);
  assert.match(text, /ask_chat_choice/);
  assert.match(text, /single formatting match and a complete lookup/);
  assert.doesNotMatch(text, /ask for the configured channel ID and mention/);
});

test('a Slack draft shows the resolved channel name', async (t) => {
  slackWith(t, { C1234567: 'new-channel' });
  assert.equal(
    await slackApi.draftTarget('post_message', {
      channel: 'C1234567',
      text: 'We’re investigating.',
    }),
    '#new-channel',
  );
});
