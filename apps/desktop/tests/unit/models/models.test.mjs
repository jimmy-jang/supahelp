import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatModels } from '../../../src/main/features/chat/models.ts';
import {
  isModelSelection,
  isProvider,
} from '../../../src/main/platform/model-settings.ts';
import { ChatService } from '../../../src/main/features/chat/service.ts';

test('validates provider and model selections at the IPC boundary', () => {
  for (const input of [
    null,
    'claude',
    {},
    { provider: 'other', model: 'default' },
    { provider: 'claude', model: '../unknown' },
    { provider: 'chatgpt', model: 'a\nb' },
    { provider: 'chatgpt', model: 'x'.repeat(121) },
  ])
    assert.equal(isModelSelection(input), false);
  assert.equal(isProvider('__proto__'), false);
  assert.equal(
    isModelSelection({ provider: 'chatgpt', model: 'gpt-test' }),
    true,
  );
});

test('migrates and saves independent provider defaults while existing chats keep their model', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'supahelp-models-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const opened = [];
  let claudeReady = true;
  const session = (provider, model) => ({
    provider,
    async *reply() {
      yield { type: 'model', model };
      yield { type: 'text', text: 'hello' };
    },
    close() {},
  });
  const claude = {
    async status() {
      return {
        state: claudeReady ? 'ready' : 'disconnected',
        model: 'default',
      };
    },
    open(model) {
      opened.push(['claude', model]);
      return session('claude', model);
    },
    async models() {
      return ['sonnet', 'opus', 'haiku'].map((value) => ({
        value,
        displayName: value,
        supportedEffortLevels: ['low', 'medium', 'high'],
      }));
    },
    async configure() {},
  };
  const codex = {
    async status() {
      return { id: 'chatgpt', state: 'ready', message: 'Connected' };
    },
    async models() {
      return [
        { model: 'gpt-other', displayName: 'GPT Other' },
        { model: 'gpt-test', displayName: 'GPT Test', isDefault: true },
        { model: 'gpt-luna', displayName: 'GPT Luna' },
      ];
    },
    open(model) {
      opened.push(['chatgpt', model]);
      return session('chatgpt', model);
    },
    close() {},
    useExecutable() {},
  };
  const file = join(home, 'models.json');
  const oldDefault = { provider: 'chatgpt', model: 'gpt-luna' };
  await writeFile(file, JSON.stringify({ selected: oldDefault }));
  const models = new ChatModels(file, claude, codex);
  assert.deepEqual((await models.settings()).defaults, {
    claude: { provider: 'claude', model: 'sonnet' },
    chatgpt: oldDefault,
  });
  const chat = models.open();
  for await (const _ of chat.reply('hello', new AbortController().signal)) {
  }
  const defaults = {
    claude: { provider: 'claude', model: 'opus' },
    chatgpt: { provider: 'chatgpt', model: 'gpt-other' },
  };
  await Promise.all(
    Object.values(defaults).map((model) => models.select(model)),
  );
  for await (const _ of chat.reply('follow up', new AbortController().signal)) {
  }
  const reloaded = new ChatModels(file, claude, codex);
  assert.deepEqual((await reloaded.settings()).defaults, defaults);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { defaults });
  assert.deepEqual((await reloaded.settings()).selected, defaults.claude);
  claudeReady = false;
  const next = reloaded.open();
  for await (const _ of next.reply('new', new AbortController().signal)) {
  }
  assert.deepEqual(opened, [
    ['claude', 'sonnet'],
    ['chatgpt', 'gpt-other'],
  ]);
  claudeReady = true;
  assert.deepEqual((await reloaded.settings()).selected, defaults.claude);
  assert.deepEqual(
    (await new ChatModels(join(home, 'new.json'), claude, codex).settings())
      .defaults.chatgpt,
    { provider: 'chatgpt', model: 'gpt-test' },
  );
  await assert.rejects(
    () => models.select({ provider: 'chatgpt', model: 'not-in-catalog' }),
    /invalid-model/,
  );
  chat.close();
  await assert.rejects(async () => {
    for await (const _ of chat.reply('closed', new AbortController().signal)) {
    }
  }, /chat-closed/);
});

test('disconnecting stops only the chosen provider and preserves every transcript', async () => {
  const closed = [];
  let current = 'claude';
  const chats = new ChatService(
    {
      open() {
        const provider = current;
        return {
          provider,
          async *reply() {
            yield { type: 'text', text: 'kept' };
          },
          close() {
            closed.push(provider);
          },
        };
      },
    },
    () => {},
  );
  const first = chats.send({ text: 'Claude history' });
  current = 'chatgpt';
  chats.send({ text: 'ChatGPT history' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  chats.disconnect('claude');
  assert.deepEqual(closed, ['claude']);
  assert.equal(chats.snapshot().chats.length, 2);
  assert.equal(
    chats.snapshot().chats.find((chat) => chat.id === first).messages[1].text,
    'kept',
  );
  await chats.close();
});

test('a per-chat GPT selection overrides the saved Claude default', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'supahelp-selection-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const opened = [];
  const models = new ChatModels(
    join(home, 'models.json'),
    {
      async status() {
        return { state: 'ready', model: 'sonnet' };
      },
      async models() {
        return [{ value: 'sonnet', displayName: 'Sonnet' }];
      },
      open() {
        throw Error('Claude must not be opened for a GPT selection');
      },
    },
    {
      async status() {
        return { id: 'chatgpt', state: 'ready' };
      },
      async models() {
        return [
          {
            model: 'gpt-6.1-terra',
            displayName: 'GPT-6.1 Terra',
            supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
          },
        ];
      },
      open(model, options) {
        opened.push({ model, options });
        return {
          provider: 'chatgpt',
          async *reply() {
            yield { type: 'text', text: 'GPT response' };
          },
          close() {},
        };
      },
    },
  );
  await models.select({ provider: 'claude', model: 'sonnet' });
  const options = {
    selection: { provider: 'chatgpt', model: 'gpt-6.1-terra' },
    effort: 'high',
  };
  const session = models.open(options);
  for await (const _ of session.reply('hello', new AbortController().signal)) {
  }
  assert.equal(session.provider, 'chatgpt');
  assert.deepEqual(opened, [{ model: 'gpt-6.1-terra', options }]);
  session.close();
});

test('account generation invalidates an established model session before its next reply', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'model-account-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  let generation = 1,
    replies = 0,
    allowed = true;
  const provider = {
    status: async () => ({
      state: 'ready',
      model: 'sonnet',
      message: 'Controlled',
    }),
    models: async () => [],
    open: () => ({
      async *reply() {
        replies++;
        yield { type: 'text', text: 'ok' };
      },
      close() {},
    }),
  };
  const models = new ChatModels(
    join(home, 'models.json'),
    provider,
    { status: async () => ({ state: 'missing', id: 'chatgpt' }) },
    undefined,
    undefined,
    undefined,
    { generation: () => generation, canUse: async () => allowed },
  );
  const session = models.open();
  for await (const _ of session.reply('one', new AbortController().signal)) {
  }
  generation++;
  await assert.rejects(async () => {
    for await (const _ of session.reply('two', new AbortController().signal)) {
    }
  }, /chat-closed/);
  allowed = false;
  await assert.rejects(async () => {
    for await (const _ of models
      .open()
      .reply('three', new AbortController().signal)) {
    }
  }, /account-access/);
  assert.equal(replies, 1);
  session.close();
});

test('falls back to a model the current account may use', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'supahelp-models-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, 'models.json');
  const claude = {
    status: async () => ({ state: 'ready', message: 'Connected', model: 'x' }),
    models: async () => [{ value: 'sonnet', displayName: 'Sonnet' }],
    configure: async () => {},
  };
  const codex = {
    status: async () => ({ id: 'chatgpt', state: 'ready' }),
    models: async () => [{ model: 'gpt-test', displayName: 'GPT Test' }],
    useExecutable() {},
  };
  await new ChatModels(file, claude, codex).select({
    provider: 'claude',
    model: 'sonnet',
  });
  const scoped = (allowed) =>
    new ChatModels(file, claude, codex, undefined, undefined, undefined, {
      generation: () => 1,
      canUse: async (capability) => allowed.includes(capability),
    }).settings();
  // The saved Claude choice belongs to another account: drafting must not use it.
  assert.deepEqual((await scoped(['model:chatgpt'])).selected, {
    provider: 'chatgpt',
    model: 'gpt-test',
  });
  assert.deepEqual((await scoped(['model:claude', 'model:chatgpt'])).selected, {
    provider: 'claude',
    model: 'sonnet',
  });
});

test('catalog draft reviews bind to the saved destination and use its existing action path', async () => {
  let binding = 'connected-account';
  let checked;
  const reviewed = [];
  const draft = {
    connection: 'outlook',
    destination: 'Outlook',
    binding,
    operation: 'send_mail',
    version: 1,
    parameters: { to: ['customer@example.test'], body: 'Checking this now.' },
  };
  const tools = [{ name: 'send_mail', annotations: { readOnlyHint: false } }];
  const connections = {
    resumeChat: () => {},
    agents: async (chatId, guard) => {
      checked = guard;
      assert.equal(chatId, 'chat');
      return [
        {
          id: 'outlook',
          binding,
          agent: {
            tools,
            call: async (operation, parameters) => {
              checked();
              reviewed.push({ operation, parameters });
              return { content: [] };
            },
          },
        },
      ];
    },
    snapshot: () => ({
      connections: [
        {
          id: 'outlook',
          actions: reviewed.map((item) => ({
            chatId: 'chat',
            tool: item.operation,
            arguments: item.parameters,
            status: 'returned',
          })),
        },
      ],
    }),
  };
  const models = new ChatModels(
    '/dev/null',
    {},
    {},
    undefined,
    undefined,
    connections,
  );
  binding = 'different-account';
  await assert.rejects(
    models.reviewConnectorDraft(
      'chat',
      () => draft,
      () => {},
    ),
    /connector-draft-changed/,
  );
  assert.deepEqual(reviewed, []);
  binding = draft.binding;
  await models.reviewConnectorDraft(
    'chat',
    () => draft,
    () => {},
  );
  assert.deepEqual(reviewed, [
    { operation: draft.operation, parameters: draft.parameters },
  ]);
  await assert.rejects(
    models.reviewConnectorDraft(
      'chat',
      () => draft,
      () => {},
    ),
    /connector-draft-reviewed/,
  );
  assert.equal(reviewed.length, 1);
});

test('a draft review returns its newest receipt', async () => {
  const draft = {
    connection: 'stripe',
    destination: 'Stripe',
    binding: 'b',
    operation: 'refund_charge',
    version: 1,
    parameters: { charge_id: 'ch_1', amount: 14900 },
  };
  const action = (id, status, extra = {}) => ({
    id,
    chatId: 'chat',
    tool: 'refund_charge',
    arguments: draft.parameters,
    status,
    ...extra,
  });
  // Newest first, as ConnectionActions keeps them.
  const actions = [
    action('other-chat', 'verified', { chatId: 'other' }),
    action('other-amount', 'verified', {
      arguments: { ...draft.parameters, amount: 1 },
    }),
    action('old', 'cancelled'),
  ];
  const connections = {
    resumeChat: () => {},
    agents: async () => [
      {
        id: 'stripe',
        binding: 'b',
        agent: {
          tools: [{ name: 'refund_charge' }],
          call: async () => {
            actions.unshift(action('new', 'verified'));
            return { content: [] };
          },
        },
      },
    ],
    snapshot: () => ({
      connections: [{ id: 'stripe', actions: [...actions] }],
    }),
  };
  const models = new ChatModels(
    '/dev/null',
    {},
    {},
    undefined,
    undefined,
    connections,
  );
  const receipt = await models.reviewConnectorDraft(
    'chat',
    () => draft,
    () => {},
  );
  assert.equal(receipt.id, 'new');
  assert.equal(receipt.status, 'verified');
});

test('a review refused before the approval never reports it opened', async () => {
  const draft = {
    connection: 'stripe',
    destination: 'Stripe',
    binding: 'b',
    operation: 'refund_charge',
    version: 1,
    parameters: { charge_id: 'ch_1', amount: 14900 },
  };
  const events = [];
  let tools = [{ name: 'refund_charge' }];
  const actions = [];
  const connections = {
    resumeChat: () => {},
    agents: async () => [
      {
        id: 'stripe',
        binding: 'b',
        agent: {
          tools,
          call: async () => {
            events.push('call');
            actions.unshift({
              id: 'new',
              chatId: 'chat',
              tool: 'refund_charge',
              arguments: draft.parameters,
              status: 'verified',
            });
            return { content: [] };
          },
        },
      },
    ],
    snapshot: () => ({ connections: [{ id: 'stripe', actions }] }),
  };
  const models = new ChatModels(
    '/dev/null',
    {},
    {},
    undefined,
    undefined,
    connections,
  );
  const review = () =>
    models.reviewConnectorDraft(
      'chat',
      () => draft,
      () => {},
      () => events.push('opened'),
    );
  const canUse = models.canUse;
  models.canUse = async () => false;
  await assert.rejects(review(), /account-access/);
  models.canUse = canUse;
  tools = [];
  await assert.rejects(review(), /connector-draft-changed/);
  tools = [{ name: 'refund_charge' }];
  assert.deepEqual(events, []);
  await review();
  assert.deepEqual(events, ['opened', 'call']);
  // A receipt already exists: refused before a second approval opens.
  await assert.rejects(review(), /connector-draft-reviewed/);
  assert.deepEqual(events, ['opened', 'call']);
});
