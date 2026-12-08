import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatWorkAgent } from '../../../src/main/features/chat/chat-work.ts';
import { ApiConnection } from '../../../src/main/integrations/connection-api.ts';
import { providerFor } from '../../../src/main/integrations/connection-providers.ts';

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
    unavailable: [],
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
    unavailable: ['G7654321'],
  });
});
