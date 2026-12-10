import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatWorkAgent } from '../../../src/main/features/chat/chat-work.ts';
import { ChatModels } from '../../../src/main/features/chat/models.ts';
import { Connections } from '../../../src/main/features/connections/service.ts';
import { ApiConnection } from '../../../src/main/integrations/connection-api.ts';
import { providerFor } from '../../../src/main/integrations/connection-providers.ts';

const record = (values) => ({
  access: 'write',
  values,
  actions: [],
  tokens: { access_token: 'fixture-token', token_type: 'Bearer' },
});
const noOp = async () => {};
const apiFor = (id, values = {}) =>
  new ApiConnection(providerFor(id), record(values), noOp, noOp);
const bodyOf = (result) => JSON.parse(result.content[0].text);
const tool = (name, readOnlyHint = true) => ({
  name,
  annotations: { readOnlyHint },
  inputSchema: { type: 'object' },
});

test('a Teams draft verifies the named channel and displays the matched name', async (t) => {
  const api = apiFor('teams', {
    teamId: 'team-1',
    channelId: 'channel-1',
    clientId: 'fixture',
  });
  t.after(() => api.close());
  let channelName = 'Support';
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    assert.equal(url.pathname, '/v1.0/teams/team-1/channels/channel-1');
    assert.equal(req.method, 'GET');
    return Response.json({ id: 'channel-1', displayName: channelName });
  });
  let work = {};
  const tools = await api.listTools();
  const agent = chatWorkAgent({
    current: () => work,
    save: (update) => {
      work = { ...work, ...update };
    },
    receipts: async () => [],
    labelOf: () => 'Teams',
    destinations: new Map([
      [
        'teams',
        {
          binding: 'binding',
          destination: 'Microsoft Teams',
          tools,
          draftTarget: api.draftTarget.bind(api),
        },
      ],
    ]),
  });
  const parameters = { text: 'We’re investigating.' };
  const draft = { connection: 'teams', operation: 'post_message', version: 0 };
  for (const [channel, error] of [
    [undefined, /Specify the Teams channel/],
    ['Escalations', /does not match/],
  ]) {
    const result = await agent.call('save_connector_draft', {
      ...draft,
      parameters: channel ? { ...parameters, channel } : parameters,
    });
    assert.equal(result.isError, true);
    assert.match(bodyOf(result).error, error);
    assert.equal(work.connectorDraft, undefined);
  }
  const named = { ...parameters, channel: '#support' };
  assert.deepEqual(
    bodyOf(
      await agent.call('save_connector_draft', { ...draft, parameters: named }),
    ),
    { saved: true },
  );
  assert.equal(work.connectorDraft.destination, 'Microsoft Teams · Support');
  channelName = 'Customer Success';
  await assert.rejects(api.callTool('post_message', named), /does not match/);
});

test('Drive checks app authorization before staging or writing a document edit', async (t) => {
  const api = apiFor('google-drive', { clientId: 'fixture' });
  t.after(() => api.close());
  let authorized = false;
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    assert.equal(req.method, 'GET');
    assert.equal(url.pathname, '/drive/v3/files/doc-1');
    return Response.json({
      id: 'doc-1',
      name: 'Refund policy',
      mimeType: 'application/vnd.google-apps.document',
      isAppAuthorized: authorized,
      capabilities: { canEdit: true, canModifyContent: true },
    });
  });
  const parameters = { id: 'doc-1', text: 'New copy' };
  await assert.rejects(
    api.draftTarget('replace_google_doc_text', parameters),
    /cannot edit/,
  );
  await assert.rejects(
    api.callTool('replace_google_doc_text', parameters),
    /cannot edit/,
  );
  authorized = true;
  assert.equal(
    await api.draftTarget('replace_google_doc_text', parameters),
    'Refund policy',
  );
});

test('a saved connector draft survives token refresh and an explicit disconnect invalidates it', async (t) => {
  let saved = record({ channels: 'C1234567' });
  let active;
  const connections = new Connections(
    (id) => ({
      load: async () => (id === 'slack' ? structuredClone(saved) : undefined),
      save: async (value) => {
        if (id === 'slack') saved = structuredClone(value);
      },
    }),
    noOp,
    noOp,
    (_provider, current, save) => {
      active = { current, save };
      return {
        connect: async () => 'Slack workspace',
        listTools: async () => [tool('post_message', false)],
        callTool: async () =>
          assert.fail('The fixture never approved a write.'),
        finish() {},
        close: noOp,
      };
    },
  );
  t.after(() => connections.close());
  const [before] = await connections.agents('chat');
  const draft = {
    connection: 'slack',
    binding: before.binding,
    operation: 'post_message',
    parameters: {},
    version: 1,
  };
  active.current.tokens = {
    ...active.current.tokens,
    access_token: 'rotated-fixture-token',
  };
  await active.save();
  const [after] = await connections.agents('chat');
  assert.equal(after.binding, before.binding);
  assert.equal(saved.draftBinding, before.binding);
  const models = new ChatModels(
    '/dev/null',
    {},
    {},
    undefined,
    undefined,
    connections,
  );
  const stop = new Error('Approval was reached');
  await assert.rejects(
    models.reviewConnectorDraft(
      'chat',
      () => draft,
      () => {},
      () => {
        throw stop;
      },
    ),
    stop,
  );
  await connections.disconnect('slack');
  await assert.rejects(
    models.reviewConnectorDraft(
      'chat',
      () => draft,
      () => {},
    ),
    /connector-draft-changed/,
  );
});

test('provider tool changes replace stale schemas and keep known lookups read only', async (t) => {
  let notify;
  let choices = [tool('listJiraProjects')];
  const service = new Connections(
    (id) => ({
      load: async () =>
        id === 'jira' ? { ...record({}), access: 'read' } : undefined,
      save: noOp,
    }),
    noOp,
    noOp,
    (_provider, _record, _save, _open, changed) => {
      notify = changed;
      return {
        connect: noOp,
        listTools: async () => choices,
        callTool: noOp,
        finish() {},
        close: noOp,
      };
    },
  );
  t.after(() => service.close());
  const [before] = await service.agents('chat');
  choices = [
    tool('lookupJiraAccountId'),
    tool('getJiraUser', false),
    tool('unreviewed_search'),
  ];
  notify(true);
  await assert.rejects(
    before.agent.call('listJiraProjects', {}),
    /connection changed/,
  );
  const [after] = await service.agents('chat');
  assert.deepEqual(
    after.agent.tools.map(({ name }) => name),
    ['lookupJiraAccountId'],
  );
});

test('connector lookup requests preserve filters and pagination', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    requests.push({
      host: url.host,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: req.body && JSON.parse(req.body),
    });
    return Response.json({ data: [] });
  });
  const cases = [
    [
      'gitbook',
      { key: 'fixture-key', spaceId: 'space-1' },
      'list_change_requests',
      { status: 'draft', page: 'next' },
    ],
    [
      'intercom',
      { clientId: 'fixture' },
      'search_contacts',
      { field: 'email', query: 'jane@example.com' },
    ],
    [
      'intercom',
      { clientId: 'fixture' },
      'search_contact_conversations',
      { field: 'contact', query: 'contact-1', starting_after: 'next' },
    ],
    [
      'zoho-desk',
      { region: 'US', orgId: '12345', clientId: 'fixture' },
      'find_ticket_by_number',
      { ticketNumber: '004812' },
    ],
    [
      'zoho-desk',
      { region: 'US', orgId: '12345', clientId: 'fixture' },
      'find_customer_tickets',
      { email: 'jane@example.com', from: 50 },
    ],
    [
      'salesforce-service',
      { site: 'example.my.salesforce.com', clientId: 'fixture' },
      'find_case_by_number',
      { number: '004812' },
    ],
    [
      'stripe',
      { environment: 'Test', key: 'rk_test_fixturekey' },
      'find_products',
      { name: 'Pro', page: 'next' },
    ],
    [
      'stripe',
      { environment: 'Test', key: 'rk_test_fixturekey' },
      'list_prices',
      { product_id: 'prod_X', starting_after: 'price_X' },
    ],
    [
      'stripe',
      { environment: 'Test', key: 'rk_test_fixturekey' },
      'list_charges',
      { customer_id: 'cus_X', starting_after: 'ch_X' },
    ],
    [
      'google-drive',
      { clientId: 'fixture' },
      'find_files',
      { query: 'Refund policy', pageToken: 'next' },
    ],
  ];
  for (const [provider, values, name, args] of cases) {
    const api = apiFor(provider, values);
    t.after(() => api.close());
    assert.equal(
      (await api.listTools()).find((tool) => tool.name === name).annotations
        .readOnlyHint,
      true,
    );
    await api.callTool(name, args);
  }
  const [
    gitbook,
    contacts,
    conversations,
    zoho,
    customerTickets,
    salesforce,
    products,
    prices,
    charges,
    drive,
  ] = requests;
  assert.equal(gitbook.path, '/v1/spaces/space-1/change-requests');
  assert.deepEqual(gitbook.query, {
    status: 'draft',
    page: 'next',
    limit: '50',
  });
  assert.deepEqual(contacts.body.query, {
    field: 'email',
    operator: '=',
    value: 'jane@example.com',
  });
  assert.deepEqual(conversations.body, {
    query: { field: 'contact_ids', operator: '=', value: 'contact-1' },
    pagination: { starting_after: 'next' },
  });
  assert.equal(zoho.query.ticketNumber, '004812');
  assert.deepEqual(customerTickets.query, {
    email: 'jane@example.com',
    from: '50',
    limit: '50',
  });
  assert.match(salesforce.query.q, /CaseNumber = '004812'/);
  assert.deepEqual(products.query, {
    query: 'active:"true" AND name:"Pro"',
    page: 'next',
  });
  assert.deepEqual(prices.query, {
    active: 'true',
    type: 'recurring',
    product: 'prod_X',
    limit: '50',
    starting_after: 'price_X',
  });
  assert.equal(charges.query.starting_after, 'ch_X');
  assert.equal(drive.query.pageToken, 'next');
});

test('documented MCP lookups are classified as reads for draft targets', () => {
  for (const [provider, name] of [
    ['front', 'list_drafts'],
    ['hubspot', 'search_owners'],
    ['hubspot-service', 'search_properties'],
    ['notion', 'notion-get-tool-access'],
    ['github-issues', 'search_repositories'],
    ['github-issues', 'pull_request_read'],
    ['github-issues', 'search_code'],
    ['github-issues', 'list_releases'],
  ])
    assert.equal(
      providerFor(provider).reads.test(name),
      true,
      `${provider}/${name}`,
    );
  assert.equal(providerFor('front').reads.test('send_message'), false);
  assert.equal(providerFor('github-issues').reads.test('issue_write'), false);
});
