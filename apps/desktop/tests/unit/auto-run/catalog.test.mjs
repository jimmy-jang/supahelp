import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ZendeskRemote } from '../../../src/main/integrations/zendesk.ts';
import { configureSlack } from '../../../src/main/integrations/connection-api/slack.ts';
import { Connections } from '../../../src/main/features/connections/service.ts';
import {
  registerAutoRunIpc,
  sourceUrl,
} from '../../../src/main/features/auto-run/ipc.ts';
import {
  AutoRunSettingsStore,
  resolveAutoRunModel,
  AutoRunState,
} from '../../../src/main/features/auto-run/settings.ts';

const zendesk = (
  t,
  respond,
  scope = 'tickets:read users:read',
  clientId = 'public-client',
) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push({ url: String(url), method: init?.method ?? 'GET' });
    return respond(new URL(url));
  });
  const remote = new ZendeskRemote(
    {
      access: 'read',
      actions: [],
      site: 'https://acme.zendesk.com',
      clientId,
      tokens: {
        access_token: 'fixture-token',
        token_type: 'Bearer',
        scope,
      },
    },
    async () => {},
    async () => {},
  );
  t.after(() => remote.close());
  return { remote, seen };
};

test('zendesk listViews maps active views', async (t) => {
  const { remote, seen } = zendesk(t, () =>
    Response.json({
      views: [
        { id: 360001, title: 'Billing view', active: true, conditions: {} },
        { id: 360002, title: '' },
        { id: 'bad', title: 'Broken' },
      ],
    }),
  );
  assert.deepEqual(await remote.listViews(), [
    { id: 360001, title: 'Billing view' },
    { id: 360002, title: 'View 360002' },
  ]);
  assert.deepEqual(seen, [
    {
      url: 'https://acme.zendesk.com/api/v2/views/active.json?per_page=100&page=1',
      method: 'GET',
    },
  ]);
});

test('zendesk listViews reads every page', async (t) => {
  const { remote, seen } = zendesk(t, (url) =>
    url.searchParams.get('page') === '1'
      ? Response.json({
          views: [{ id: 1, title: 'One' }],
          next_page: 'https://elsewhere.example/page2',
        })
      : Response.json({ views: [{ id: 2, title: 'Two' }], next_page: null }),
  );
  assert.deepEqual(
    (await remote.listViews()).map((v) => v.id),
    [1, 2],
  );
  // The next_page address is only a flag.
  assert.deepEqual(
    seen.map((s) => new URL(s.url).search),
    ['?per_page=100&page=1', '?per_page=100&page=2'],
  );
});

test('zendesk 403 on views asks for reconnect', async (t) => {
  const { remote } = zendesk(t, () => new Response('{}', { status: 403 }));
  await assert.rejects(remote.listViews(), /^Error: zendesk-reconnect$/);
});

test('zendesk 403 on views never asks to reconnect a client without that scope', async (t) => {
  const { remote } = zendesk(
    t,
    () => new Response('{}', { status: 403 }),
    undefined,
    'zdg-supahelp',
  );
  await assert.rejects(
    remote.listViews(),
    /^Error: zendesk-views-unavailable$/,
  );
});

test('zendesk 403 on views with the read scope blames the role', async (t) => {
  const { remote } = zendesk(
    t,
    () => new Response('{}', { status: 403 }),
    'read tickets:read users:read',
  );
  await assert.rejects(remote.listViews(), /^Error: zendesk-views-forbidden$/);
});

test('zendesk 403 on views with ticket_views:read blames the role', async (t) => {
  const { remote } = zendesk(
    t,
    () => new Response('{}', { status: 403 }),
    'tickets:read users:read ticket_views:read',
  );
  await assert.rejects(remote.listViews(), /^Error: zendesk-views-forbidden$/);
});

test('zendesk keeps its public error text and the status', async (t) => {
  const { remote } = zendesk(t, () => new Response('{}', { status: 429 }));
  await assert.rejects(remote.viewTickets(5), (error) => {
    assert.equal(
      error.message,
      'Zendesk rate limit reached. No automatic retry was made.',
    );
    assert.equal(error.status, 429);
    return true;
  });
});

test('zendesk viewTickets reads newest first and keeps usable rows', async (t) => {
  const tickets = Array.from({ length: 105 }, (_, i) => ({
    id: i + 1,
    subject: `Ticket ${i + 1}`,
    description: 'It broke',
    status: 'open',
    created_at: '2026-11-27T00:00:00Z',
    updated_at: '2026-11-27T01:00:00Z',
    requester_id: 77,
    via: { channel: 'email' },
  }));
  tickets[1] = { id: 2, updated_at: '2026-11-27T01:00:00Z' };
  const { remote, seen } = zendesk(t, () => Response.json({ tickets }));
  const result = await remote.viewTickets(42);
  assert.equal(
    seen[0].url,
    'https://acme.zendesk.com/api/v2/views/42/tickets.json?sort_by=updated_at&sort_order=desc&per_page=100&page=1',
  );
  assert.equal(seen.length, 1);
  assert.equal(result.length, 105);
  assert.deepEqual(result[0], {
    id: 1,
    subject: 'Ticket 1',
    description: 'It broke',
    status: 'open',
    created_at: '2026-11-27T00:00:00Z',
    updated_at: '2026-11-27T01:00:00Z',
    requester_id: 77,
  });
  assert.deepEqual(result[1], {
    id: 2,
    subject: '',
    description: '',
    status: '',
    created_at: '',
    updated_at: '2026-11-27T01:00:00Z',
    requester_id: 0,
  });
  await assert.rejects(remote.viewTickets(0));
  await assert.rejects(remote.viewTickets('1/../x'));
});

const paged = (t, respond) =>
  zendesk(t, (url) => respond(Number(url.searchParams.get('page'))));
const pageOf = (page, more) =>
  Response.json({
    tickets: [{ id: page, updated_at: '2026-11-27T01:00:00Z' }],
    // Only whether it is set matters; the address is never followed.
    next_page: more ? 'https://elsewhere.example/next' : null,
  });

test('zendesk viewTickets reads every page', async (t) => {
  const { remote, seen } = paged(t, (page) => pageOf(page, page < 3));
  assert.deepEqual(
    (await remote.viewTickets(42)).map((ticket) => ticket.id),
    [1, 2, 3],
  );
  assert.deepEqual(
    seen.map((read) => new URL(read.url).host),
    Array(3).fill('acme.zendesk.com'),
  );
});

test('zendesk viewTickets stops at 30 pages', async (t) => {
  const { remote, seen } = paged(t, (page) => pageOf(page, true));
  assert.equal((await remote.viewTickets(42)).length, 30);
  assert.equal(seen.length, 30);
});

test('zendesk viewTickets fails whole when one page fails', async (t) => {
  const { remote } = paged(t, (page) =>
    page === 2 ? new Response('{}', { status: 429 }) : pageOf(page, true),
  );
  await assert.rejects(remote.viewTickets(42), { status: 429 });
});

test('zendesk ticketState maps solved, closed and 404', async (t) => {
  const states = { 1: 'open', 2: 'solved', 3: 'closed', 4: 'pending' };
  const { remote } = zendesk(t, (url) => {
    const id = Number(url.pathname.match(/tickets\/(\d+)/)[1]);
    return states[id]
      ? Response.json({ ticket: { id, status: states[id] } })
      : new Response('{}', { status: 404 });
  });
  assert.equal(await remote.ticketState(1), 'open');
  assert.equal(await remote.ticketState(2), 'closed');
  assert.equal(await remote.ticketState(3), 'closed');
  assert.equal(await remote.ticketState(4), 'open');
  assert.equal(await remote.ticketState(9), 'deleted');
});

test('slack channel_info and read_channel only take allowed channels; oldest is optional', () => {
  const { operations, endpoints } = configureSlack({
    access: 'read',
    actions: [],
    values: { channels: 'C1234567,G7654321' },
  });
  const op = (name) => operations.find((item) => item.name === name);
  for (const name of ['channel_info', 'read_channel', 'read_thread'])
    assert.deepEqual(op(name).inputSchema.properties.channel.enum, [
      'C1234567',
      'G7654321',
    ]);
  assert.deepEqual(op('read_channel').inputSchema.required, ['channel']);
  assert.ok(op('read_channel').inputSchema.properties.oldest);
  assert.deepEqual(
    op('read_channel').inputSchema.properties.latest,
    op('read_channel').inputSchema.properties.oldest,
  );
  assert.equal(op('channel_info').path, '/conversations.info');
  assert.equal(op('user_info').path, '/users.info');
  assert.deepEqual(op('user_info').inputSchema.required, ['user']);
  for (const name of ['channel_info', 'user_info'])
    assert.equal(op(name).annotations.readOnlyHint, true);
  assert.equal(
    endpoints.extra.user_scope,
    'channels:history,groups:history,channels:read,groups:read,users:read',
  );
});

const read = (name) => ({
  name,
  inputSchema: {
    type: 'object',
    properties: {
      channel: { type: 'string', enum: ['C1234567', 'G7654321'] },
    },
    required: ['channel'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
});
function slackConnections(t, { canUse = true, slack = {} } = {}) {
  const calls = [];
  const service = new Connections(
    (id) => ({
      load: async () =>
        id === 'slack'
          ? {
              access: 'write',
              actions: [],
              values: { channels: 'C1234567,G7654321' },
              tokens: { access_token: 'slack-token', token_type: 'Bearer' },
            }
          : undefined,
      save: async () => {},
    }),
    async () => {},
    () => {},
    (_provider, record) => ({
      async connect() {
        record.values.slackTeam = 'T01ABCDE';
        record.values.slackUser = 'U01ABCDE';
      },
      async listTools() {
        return [
          read('read_channel'),
          read('channel_info'),
          read('refund_payment'),
          { ...read('post_message'), annotations: { readOnlyHint: false } },
        ];
      },
      async callTool(name, args) {
        calls.push({ name, args });
        if (slack[args.channel] instanceof Error) throw slack[args.channel];
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(slack[args.channel] ?? { ok: true }),
            },
          ],
        };
      },
      finish() {},
      async close() {},
    }),
    {
      principal: () => null,
      generation: () => 1,
      canUse: async () => canUse,
    },
  );
  t.after(() => service.close());
  return { service, calls };
}

test('readForIntake refuses a write tool', async (t) => {
  const { service, calls } = slackConnections(t);
  await service.status();
  for (const name of ['post_message', 'refund_payment', 'missing_tool'])
    await assert.rejects(
      service.readForIntake('slack', name, { channel: 'C1234567' }),
      /Invalid intake read/,
      name,
    );
  await assert.rejects(
    service.readForIntake('slack', 'read_channel', { channel: 'C9999999' }),
    /Invalid intake read/,
  );
  assert.deepEqual(calls, []);
  const result = await service.readForIntake('slack', 'read_channel', {
    channel: 'C1234567',
  });
  assert.equal(result.content[0].text, '{"ok":true}');
  assert.deepEqual(calls, [
    { name: 'read_channel', args: { channel: 'C1234567' } },
  ]);
});

test('readForIntake refuses a connection the account cannot use', async (t) => {
  const { service, calls } = slackConnections(t, { canUse: false });
  await service.status();
  await assert.rejects(
    service.readForIntake('slack', 'read_channel', { channel: 'C1234567' }),
    /Invalid intake read/,
  );
  assert.deepEqual(calls, []);
});

test('slackSource exposes team, user and allowed channels', async (t) => {
  const { service } = slackConnections(t);
  await service.status();
  assert.deepEqual(service.slackSource(), {
    team: 'T01ABCDE',
    user: 'U01ABCDE',
    channels: ['C1234567', 'G7654321'],
  });
  await service.disconnect('slack');
  assert.equal(service.slackSource(), undefined);
});

test('a Slack connection saved earlier learns its team and user on restore', async (t) => {
  // Stands in for the build's Slack app; restore needs one to be configured.
  const before = process.env.SUPAHELP_SLACK_CLIENT_ID;
  process.env.SUPAHELP_SLACK_CLIENT_ID = 'fixture-client';
  t.after(() => {
    if (before === undefined) delete process.env.SUPAHELP_SLACK_CLIENT_ID;
    else process.env.SUPAHELP_SLACK_CLIENT_ID = before;
  });
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    seen.push(String(url));
    return Response.json({
      ok: true,
      team_id: 'T01ABCDE',
      user_id: 'U01ABCDE',
    });
  });
  let saved;
  const opened = [];
  // The real ApiConnection, with the record an earlier build saved.
  const service = new Connections(
    (id) => ({
      load: async () =>
        id === 'slack'
          ? {
              access: 'read',
              actions: [],
              values: { channels: 'C1234567' },
              tokens: { access_token: 'slack-token', token_type: 'Bearer' },
            }
          : undefined,
      save: async (record) => {
        if (id === 'slack') saved = structuredClone(record);
      },
    }),
    async (url) => opened.push(url),
    () => {},
  );
  t.after(() => service.close());
  await service.status();
  assert.deepEqual(service.slackSource(), {
    team: 'T01ABCDE',
    user: 'U01ABCDE',
    channels: ['C1234567'],
  });
  assert.equal(saved.values.slackTeam, 'T01ABCDE');
  assert.equal(saved.values.slackUser, 'U01ABCDE');
  assert.deepEqual(seen, ['https://slack.com/api/auth.test']);
  assert.deepEqual(opened, []);
});

// IPC harness: one trusted window, a fake account and in-memory settings.
const frame = {};
const webContents = {
  mainFrame: frame,
  getURL: () => 'file:///app/index.html',
};
const trusted = { sender: webContents, senderFrame: frame };
function ipc(
  t,
  {
    kind = 'personal',
    flag = true,
    connections,
    views = [{ id: 11, title: 'Billing view' }],
    cancel = new AbortController(),
    lookupTimeout,
    teamFails = false,
    teamSettings,
    providerReady = async () => true,
  } = {},
) {
  const context = {
    accountId: 'acct-1',
    generation: 3,
    context:
      kind === 'personal'
        ? { kind }
        : { kind, organizationId: 'org', workspaceId: 'ws' },
  };
  const rows = new Map();
  const snapshot = () => ({
    context,
    view: { featureFlags: { 'release.auto-run': flag } },
  });
  // A team whose server has not said Auto run is on.
  const state = new AutoRunState({
    snapshot,
    read: async () => {
      if (teamSettings) return teamSettings;
      throw Object.assign(Error('not found'), { status: 404 });
    },
    write: async () => {
      throw Error('unused');
    },
    changed() {},
  });
  const settings = new AutoRunSettingsStore(
    () => ({
      get: (id) => structuredClone(rows.get(id)),
      put: (id, value) => rows.set(id, structuredClone(value)),
    }),
    state,
  );
  const handlers = new Map();
  const listed = [];
  const forgotten = [];
  const calls = [];
  const opened = [];
  const signal = cancel.signal;
  registerAutoRunIpc(
    { handle: (name, run) => handlers.set(name, run) },
    () => ({ webContents }),
    'file:///app/index.html',
    {
      available: () => state.available(),
      async teamInsights(stamp, from, to, signal) {
        // The foreground workspace can finish syncing before the HTTP read starts.
        await Promise.resolve();
        signal?.throwIfAborted();
        if (teamFails) throw new TypeError('fetch failed');
        calls.push(['team-insights', stamp, from, to]);
        return { resolved: 7, perPerson: [] };
      },
      accounts: {
        snapshot,
        assertCurrentContext(stamp) {
          if (JSON.stringify(stamp) !== JSON.stringify(context))
            throw Error('case-context');
        },
      },
      settings,
      models: async () => {
        const claude = { provider: 'claude', model: 'sonnet' };
        const chatgpt = { provider: 'chatgpt', model: 'gpt-5.5' };
        const defaults = {};
        const models = [];
        if (await providerReady('claude')) {
          defaults.claude = claude;
          models.push(claude, { provider: 'claude', model: 'opus' });
        }
        if (await providerReady('chatgpt')) {
          defaults.chatgpt = chatgpt;
          models.push(chatgpt);
        }
        return { models, defaults, selected: chatgpt };
      },
      skipped: () => ({ 'zd:acme:view:11': 4 }),
      forget: async (keys) => void forgotten.push(keys),
      zendesk: {
        snapshot: () => ({
          state: 'connected',
          site: 'https://acme.zendesk.com',
        }),
        async listViews(signal) {
          listed.push(signal);
          if (views instanceof Error) throw views;
          return views;
        },
      },
      connections: connections ?? {
        slackSource: () => undefined,
        readForIntake: async () => {
          throw Error('unused');
        },
      },
      cases: {
        operationSignal: () => signal,
        run(caseId, op) {
          calls.push(['run', caseId, op]);
          if (caseId === 'unconfirmed') throw Error('claim-unconfirmed');
          if (caseId === 'taken') throw Error('case-changed');
          return { status: 'queued' };
        },
        dismiss: (caseId, op) => {
          calls.push(['dismiss', caseId, op]);
          if (caseId === 'unconfirmed') throw Error('claim-unconfirmed');
        },
        requestKey: (caseId) =>
          caseId === 'manual'
            ? undefined
            : caseId === 'slack'
              ? 'sl:T01ABCDEF:C02GHIJKL:1764230400.000100'
              : 'zd:acme:48213',
        async insightEvents(op) {
          calls.push(['insights', op]);
          return [
            {
              caseId: 'a',
              kind: 'received',
              at: '2026-11-03T10:00:00.000Z',
            },
            {
              caseId: 'a',
              kind: 'handed_off',
              at: '2026-11-03T10:03:00.000Z',
            },
            {
              caseId: 'a',
              kind: 'resolved',
              at: '2026-11-03T10:05:00.000Z',
            },
          ];
        },
        insightHandoffs(ids, op) {
          calls.push(['handoffs', ids, op]);
          return [
            {
              found: [],
              notDone: [],
              next: 'Refund',
              decision: {
                id: 'd',
                requestType: 'billing',
                conclusion: 'Charged twice',
                confidence: 'high',
                evidence: [],
                notChecked: [],
                options: [],
                outcome: { kind: 'accepted', at: '2026-11-03T10:04:00.000Z' },
              },
            },
          ];
        },
      },
      openExternal: async (url) => void opened.push(url),
      lookupTimeout,
      queue: {
        enqueue: (caseId) => void calls.push(['enqueue', caseId]),
        async resume(caseId, op) {
          calls.push(['resume', caseId, op]);
          if (caseId === 'unconfirmed') throw Error('claim-unconfirmed');
        },
      },
    },
  );
  const call = (name, input, event = trusted) =>
    handlers.get(`auto-run:${name}`)(event, { context, input });
  return {
    call,
    handlers,
    state,
    rows,
    listed,
    context,
    forgotten,
    calls,
    signal,
    opened,
  };
}

test('auto run save forgets removed sources', async (t) => {
  const { call, forgotten } = ipc(t);
  const model = { provider: 'claude', model: 'opus' };
  const view = (id) => ({
    kind: 'zendesk-view',
    site: 'acme',
    id,
    name: 'View',
  });
  await call('save', { model, sources: [view(1), view(2)], version: 0 });
  await call('save', { model, sources: [view(2), view(3)], version: 1 });
  assert.deepEqual(forgotten, [['zd:acme:view:1']]);
  // A save that is refused removes nothing.
  await call('save', { model, sources: [], version: 1 });
  assert.equal(forgotten.length, 1);
});

test('auto run IPC rejects other windows and frames', async (t) => {
  const { handlers, context } = ipc(t);
  assert.deepEqual([...handlers.keys()].sort(), [
    'auto-run:dismiss',
    'auto-run:get',
    'auto-run:insights',
    'auto-run:open-source',
    'auto-run:resume',
    'auto-run:run',
    'auto-run:save',
    'auto-run:source-options',
  ]);
  for (const run of handlers.values())
    for (const event of [
      { sender: {}, senderFrame: frame },
      { sender: webContents, senderFrame: {} },
    ])
      assert.equal(
        (await run(event, { context, input: { kind: 'zendesk-view' } })).ok,
        false,
      );
});

test('auto run get shows the chat default until settings are saved', async (t) => {
  const { call } = ipc(t);
  assert.deepEqual(await call('get'), {
    ok: true,
    value: {
      available: true,
      canEdit: true,
      modelReady: true,
      settings: {
        model: { provider: 'chatgpt', model: 'gpt-5.5' },
        sources: [],
        version: 0,
      },
      skipped: { 'zd:acme:view:11': 4 },
    },
  });
  const model = { provider: 'claude', model: 'opus' };
  const saved = await call('save', { model, sources: [], version: 0 });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.value.settings, { model, sources: [], version: 1 });
  assert.deepEqual((await call('get')).value.settings.model, model);
  const stale = await call('save', { model, sources: [], version: 0 });
  assert.equal(stale.ok, false);
  assert.equal(stale.error, 'settings-changed');
  for (const bad of [null, 'x', { model, sources: [] }])
    assert.equal((await call('save', bad)).error, 'invalid-input');
});

test('Auto run uses the exact configured model when it is available again', () => {
  const sonnet = { provider: 'claude', model: 'sonnet' };
  const luna = { provider: 'chatgpt', model: 'gpt-luna' };
  const gptDefault = { provider: 'chatgpt', model: 'gpt-default' };
  const settings = { version: 1, sources: [], model: luna };
  const catalog = {
    selected: sonnet,
    defaults: { claude: sonnet },
    models: [sonnet],
  };
  assert.deepEqual(resolveAutoRunModel(settings, catalog), {
    configured: luna,
    effective: sonnet,
  });
  catalog.defaults.chatgpt = gptDefault;
  catalog.models.push(gptDefault);
  assert.deepEqual(
    resolveAutoRunModel(settings, catalog).effective,
    gptDefault,
  );
  catalog.models.push(luna);
  assert.deepEqual(resolveAutoRunModel(settings, catalog).effective, luna);
});

test('Personal Auto run uses a connected model when the saved provider is disconnected', async (t) => {
  const ready = new Set();
  const { call, calls } = ipc(t, {
    providerReady: async (provider) => ready.has(provider),
  });
  const model = { provider: 'claude', model: 'opus' };
  assert.equal(
    (await call('save', { model, sources: [], version: 0 })).value.modelReady,
    false,
  );
  assert.equal((await call('get')).value.modelReady, false);
  for (const action of ['run', 'resume'])
    assert.deepEqual(await call(action, { caseId: 'c1' }), {
      ok: false,
      error: 'Connect the AI model for Auto run in Settings → Models.',
    });
  assert.deepEqual(calls, []);
  assert.equal((await call('dismiss', { caseId: 'c2' })).ok, true);

  ready.add('chatgpt');
  const { value } = await call('get');
  assert.equal(value.modelReady, true);
  assert.equal('model' in value, false);
  assert.deepEqual(value.settings.model, model);
  assert.equal((await call('run', { caseId: 'c1' })).ok, true);
  assert.equal((await call('resume', { caseId: 'c3' })).ok, true);
  assert.deepEqual(
    calls.map(([action, id]) => [action, id]),
    [
      ['dismiss', 'c2'],
      ['run', 'c1'],
      ['enqueue', 'c1'],
      ['resume', 'c3'],
    ],
  );
  ready.add('claude');
  assert.deepEqual((await call('get')).value.settings.model, model);
});

test('Team Auto run can run with a personal provider fallback without exposing it', async (t) => {
  const model = { provider: 'chatgpt', model: 'gpt-luna' };
  const { call, calls, state } = ipc(t, {
    kind: 'team',
    teamSettings: {
      settings: { model, sources: [], version: 1 },
      canEdit: false,
      ownerName: 'Sam',
    },
    providerReady: async (provider) => provider === 'claude',
  });
  await state.refresh();
  const { value } = await call('get');
  assert.equal(value.modelReady, true);
  assert.equal('model' in value, false);
  assert.deepEqual(value.settings.model, model);
  assert.equal((await call('run', { caseId: 'c1' })).ok, true);
  assert.deepEqual(
    calls.map(([action, id]) => [action, id]),
    [
      ['run', 'c1'],
      ['enqueue', 'c1'],
    ],
  );
});

test('a team whose server has not turned Auto run on sees available false and cannot save', async (t) => {
  const { call, rows } = ipc(t, { kind: 'team' });
  const got = await call('get');
  assert.equal(got.ok, true);
  assert.equal(got.value.available, false);
  assert.equal(
    (
      await call('save', {
        model: { provider: 'claude', model: 'opus' },
        sources: [],
        version: 0,
      })
    ).ok,
    false,
  );
  assert.equal(
    (await call('source-options', { kind: 'zendesk-view' })).ok,
    false,
  );
  assert.equal(rows.size, 0);
});

test('an enabled team can list Gmail labels and Outlook folders', async (t) => {
  const model = { provider: 'claude', model: 'opus' };
  const { call, state } = ipc(t, {
    kind: 'team',
    teamSettings: {
      settings: { model, sources: [], version: 0 },
      canEdit: true,
      ownerName: 'Sam',
    },
    connections: {
      mailFolders: async (provider) => [
        {
          id: 'inbox',
          name: 'Inbox',
          target: { key: provider, address: 'mailbox@example.test' },
        },
      ],
    },
  });
  await state.refresh();
  for (const [kind, mailbox] of [
    ['gmail-label', 'gmail'],
    ['outlook-folder', 'outlook'],
  ]) {
    const result = await call('source-options', { kind });
    assert.equal(result.ok, true);
    assert.deepEqual(result.value[0].source, {
      kind,
      mailbox,
      id: 'inbox',
      name: 'Inbox',
    });
  }
});

test('auto run handlers refuse when the flag is off', async (t) => {
  const { call, rows, listed } = ipc(t, { flag: false });
  assert.equal((await call('get')).value.available, false);
  assert.equal(
    (
      await call('save', {
        model: { provider: 'claude', model: 'opus' },
        sources: [],
        version: 0,
      })
    ).ok,
    false,
  );
  assert.equal(
    (await call('source-options', { kind: 'zendesk-view' })).ok,
    false,
  );
  assert.equal(rows.size, 0);
  assert.equal(listed.length, 0);
  for (const name of ['run', 'dismiss', 'resume'])
    assert.equal((await call(name, { caseId: 'c1' })).ok, false);
});

test('auto run run, dismiss and resume take {caseId}', async (t) => {
  const { call, calls, context, signal } = ipc(t);
  const op = { context, signal };
  assert.deepEqual(await call('run', { caseId: 'c1' }), {
    ok: true,
    value: { status: 'queued' },
  });
  assert.deepEqual(await call('dismiss', { caseId: 'c2' }), {
    ok: true,
    value: undefined,
  });
  assert.deepEqual(await call('resume', { caseId: 'c3' }), {
    ok: true,
    value: { status: 'queued' },
  });
  assert.deepEqual(calls, [
    ['run', 'c1', op],
    ['enqueue', 'c1'],
    ['dismiss', 'c2', op],
    ['resume', 'c3', op],
  ]);
  for (const input of [
    {},
    { caseId: '' },
    { caseId: 1 },
    { caseId: 'c', x: 1 },
  ])
    assert.deepEqual(await call('run', input), {
      ok: false,
      error: 'invalid-input',
    });
  // A case that changed keeps its public message and is not queued.
  const taken = await call('run', { caseId: 'taken' });
  assert.equal(taken.ok, false);
  assert.match(taken.error, /Changed since/);
  assert.equal(calls.filter(([name]) => name === 'enqueue').length, 1);
});

const RANGE = {
  from: '2026-11-02T00:00:00.000Z',
  to: '2026-11-09T00:00:00.000Z',
};

test('an unconfirmed case action names the action before asking for a status check', async (t) => {
  const { call } = ipc(t);
  for (const [name, outcome] of [
    ['run', 'this case was queued for Auto run'],
    ['dismiss', 'this case was dismissed'],
    ['resume', 'Auto run was requeued'],
  ]) {
    assert.deepEqual(await call(name, { caseId: 'unconfirmed' }), {
      ok: false,
      error: `Supahelp couldn’t confirm that ${outcome}. Check the case status before trying again.`,
    });
  }
});

test('insights work in the Personal workspace without auto run', async (t) => {
  const { call, calls, context, signal } = ipc(t, { flag: false });
  assert.deepEqual(await call('insights', RANGE), {
    ok: true,
    value: {
      resolved: 1,
      medianToRun: undefined,
      medianToHandoff: undefined,
      medianToResolve: 300000,
      medianToResolveAutoRun: undefined,
      medianToResolveManual: 300000,
      reopened: 0,
      perWeek: [{ week: RANGE.from, resolved: 1 }],
      decisions: {
        handedOff: 1,
        decisionReady: 1,
        accepted: 1,
        other: 0,
        declined: 0,
        hadToDig: 0,
      },
    },
  });
  assert.deepEqual(calls, [
    ['insights', { context, signal }],
    ['handoffs', ['a'], { context, signal }],
  ]);
});

test('insights in a team are the server numbers, with or without auto run', async (t) => {
  const { call, calls, context } = ipc(t, { kind: 'team' });
  const reply = await call('insights', RANGE);
  assert.deepEqual(reply, { ok: true, value: { resolved: 7, perPerson: [] } });
  assert.deepEqual(calls, [['team-insights', context, RANGE.from, RANGE.to]]);
});

test('first Team Insights load survives the case cache being invalidated', async (t) => {
  const cancel = new AbortController();
  const { call } = ipc(t, { kind: 'team', flag: false, cancel });
  const range = { from: '2026-10-12T00:00:00.000Z', to: RANGE.to };
  const pending = call('insights', range);
  cancel.abort();
  assert.deepEqual(await pending, {
    ok: true,
    value: { resolved: 7, perPerson: [] },
  });
});

test('team insights that cannot be read say so', async (t) => {
  const { call } = ipc(t, { kind: 'team', teamFails: true });
  assert.deepEqual(await call('insights', RANGE), {
    ok: false,
    error:
      'Supahelp couldn’t load Team Insights for this date range. Select Try again to reload the results.',
  });
});

test('insights take a bounded {from, to} range', async (t) => {
  const { call, calls } = ipc(t);
  const { from, to } = RANGE;
  for (const input of [
    undefined,
    {},
    { from },
    { from, to, x: 1 },
    { from: 1, to },
    { from: '2026-11-02', to },
    { from: '2026-11-02T00:00:00Z', to },
    { from, to: 'tomorrow' },
    { from: to, to: from },
    { from: '2025-11-01T00:00:00.000Z', to },
  ])
    assert.deepEqual(await call('insights', input), {
      ok: false,
      error: 'invalid-input',
    });
  assert.equal(calls.length, 0);
  assert.equal((await call('insights', { from, to: from })).ok, true);
});

test('a source link is built only from a valid request key', () => {
  assert.equal(
    sourceUrl('zd:acme:48213'),
    'https://acme.zendesk.com/agent/tickets/48213',
  );
  assert.equal(
    sourceUrl('sl:T01ABCDEF:C02GHIJKL:1764230400.000100'),
    'https://slack.com/archives/C02GHIJKL/p1764230400000100',
  );
  for (const key of [
    undefined,
    'https://evil.example',
    'zd:evil.example/x:1',
    'sl:T01ABCDEF:../x:1764230400.000100',
  ])
    assert.equal(sourceUrl(key), undefined);
});

test('open-source takes {caseId} and never a URL', async (t) => {
  const { call, opened } = ipc(t);
  assert.deepEqual(await call('open-source', { caseId: 'c1' }), {
    ok: true,
    value: undefined,
  });
  assert.equal((await call('open-source', { caseId: 'manual' })).ok, false);
  assert.equal(
    (await call('open-source', { caseId: 'c1', url: 'https://evil.example' }))
      .ok,
    false,
  );
  assert.deepEqual(opened, ['https://acme.zendesk.com/agent/tickets/48213']);
});

test('a stored Zendesk ticket opens with Auto run off', async (t) => {
  const { call, opened } = ipc(t, { flag: false });
  assert.equal((await call('get')).value.available, false);
  assert.equal((await call('open-source', { caseId: 'c1' })).ok, true);
  assert.deepEqual(opened, ['https://acme.zendesk.com/agent/tickets/48213']);
});

test('a stored Slack message opens with Auto run off', async (t) => {
  const { call, opened } = ipc(t, { flag: false });
  assert.equal((await call('get')).value.available, false);
  assert.equal((await call('open-source', { caseId: 'slack' })).ok, true);
  assert.deepEqual(opened, [
    'https://slack.com/archives/C02GHIJKL/p1764230400000100',
  ]);
});

test('auto run run is Personal only', async (t) => {
  const { call, calls } = ipc(t, { kind: 'team' });
  assert.equal((await call('run', { caseId: 'c1' })).ok, false);
  assert.deepEqual(calls, []);
});

test('auto run rejects a stale context', async (t) => {
  const { handlers, context } = ipc(t);
  const reply = await handlers.get('auto-run:get')(trusted, {
    context: { ...context, generation: 2 },
  });
  assert.equal(reply.ok, false);
  assert.match(reply.error, /account or workspace changed/);
});

test('zendesk catalog lists views with the bare subdomain', async (t) => {
  const { call } = ipc(t, {
    views: [
      { id: 11, title: 'Billing view' },
      { id: 12, title: 'x'.repeat(300) },
    ],
  });
  const model = { provider: 'claude', model: 'opus' };
  const billing = {
    kind: 'zendesk-view',
    site: 'acme',
    id: 11,
    name: 'Billing view',
  };
  await call('save', { model, sources: [billing], version: 0 });
  const reply = await call('source-options', { kind: 'zendesk-view' });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.value[0], {
    source: billing,
    detail: 'Zendesk view',
  });
  assert.equal(reply.value[1].source.name.length, 200);
  // Every option round-trips through save.
  assert.equal(
    (
      await call('save', {
        model,
        sources: reply.value.map((o) => o.source),
        version: 1,
      })
    ).ok,
    true,
  );
  for (const bad of [
    null,
    { kind: 'intercom' },
    { kind: 'zendesk-view', x: 1 },
  ])
    assert.equal((await call('source-options', bad)).ok, false);
});

test('zendesk 403 codes reach the renderer as codes', async (t) => {
  for (const code of [
    'zendesk-reconnect',
    'zendesk-views-forbidden',
    'zendesk-views-unavailable',
  ]) {
    const { call } = ipc(t, { views: Error(code) });
    assert.deepEqual(await call('source-options', { kind: 'zendesk-view' }), {
      ok: false,
      error: code,
    });
  }
});

// One channel_info that never answers, until its signal aborts.
const slowSlack = (calls) => ({
  slackSource: () => ({ team: 'T01ABCDE', channels: ['C1', 'C2', 'C3'] }),
  readForIntake: (_id, _tool, { channel }, signal) => {
    calls.push(channel);
    if (channel === 'C1')
      return Promise.resolve({
        content: [{ type: 'text', text: '{"channel":{"name":"support"}}' }],
      });
    return new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason)),
    );
  },
});

test('slack names past the lookup limit fall back to IDs', async (t) => {
  const calls = [];
  const { call } = ipc(t, { connections: slowSlack(calls), lookupTimeout: 20 });
  const reply = await call('source-options', { kind: 'slack-channel' });
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(
    reply.value.map((o) => o.source.name),
    ['support', 'C2', 'C3'],
  );
  // No lookups after the limit.
  assert.deepEqual(calls, ['C1', 'C2']);
});

test('a cancel still stops the slack listing', async (t) => {
  const cancel = new AbortController();
  const calls = [];
  const { call } = ipc(t, { connections: slowSlack(calls), cancel });
  const started = Date.now();
  const pending = call('source-options', { kind: 'slack-channel' });
  setTimeout(() => cancel.abort(), 10);
  assert.equal((await pending).ok, false);
  // The cancel, not the 30 s listing limit.
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(calls, ['C1', 'C2']);
});

test('slack catalog lists only channels allowed on the connection', async (t) => {
  const { service, calls } = slackConnections(t, {
    slack: {
      C1234567: {
        ok: true,
        channel: { id: 'C1234567', name: 'support', is_private: false },
      },
      G7654321: Error('The provider rejected the operation.'),
    },
  });
  await service.status();
  const { call } = ipc(t, { connections: service });
  const reply = await call('source-options', { kind: 'slack-channel' });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.value, [
    {
      source: {
        kind: 'slack-channel',
        team: 'T01ABCDE',
        id: 'C1234567',
        name: 'support',
      },
      detail: 'Public channel',
    },
    {
      // No channels:read/groups:read grant: fall back to the ID.
      source: {
        kind: 'slack-channel',
        team: 'T01ABCDE',
        id: 'G7654321',
        name: 'G7654321',
      },
      detail: 'Slack channel',
    },
  ]);
  assert.deepEqual(
    calls.map((c) => [c.name, c.args.channel]),
    [
      ['channel_info', 'C1234567'],
      ['channel_info', 'G7654321'],
    ],
  );
  const reply2 = await ipc(t).call('source-options', { kind: 'slack-channel' });
  assert.equal(reply2.ok, false);
  assert.doesNotMatch(JSON.stringify(reply), /slack-token/);
});
