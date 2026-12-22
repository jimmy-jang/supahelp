// Controlled inference transport for the refund replay: a fixed script played
// through the app's real MCP bridges. No network except those local bridges;
// Stripe is a fetch fake. The harness also runs real adapters (the opt-in eval).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { RunQueue } from '../../src/main/features/auto-run/queue.ts';
import { Runner } from '../../src/main/features/auto-run/runner.ts';
import { CaseService } from '../../src/main/features/cases/service.ts';
import { CaseStore } from '../../src/main/features/cases/store.ts';
import { registerChatIpc } from '../../src/main/features/chat/ipc.ts';
import { ChatModels } from '../../src/main/features/chat/models.ts';
import { ChatService } from '../../src/main/features/chat/service.ts';
import { actionReceipt } from '../../src/main/features/connections/actions.ts';
import { Connections } from '../../src/main/features/connections/service.ts';
import { ApiConnection } from '../../src/main/integrations/connection-api.ts';
import { OAuthBroker } from '../../src/main/integrations/oauth-broker.ts';
import { caseEnvironment, caseOperation } from './case-environment.mjs';

export const REFUND = {
  email: 'pat@example.com',
  customer: 'cus_Aaaa1111',
  first: 'ch_Aaaa1111',
  second: 'ch_Bbbb2222',
  refund: 're_Cccc3333',
  amount: 14900,
  currency: 'usd',
};
const CREATED = 1764583200; // 2025-12-01T10:00:00Z

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// The Stripe API: one customer, two $149 charges 41 s apart, no disputes.
// Records every request in `requests`.
export function stripeApi(requests) {
  const charge = (id, created) => ({
    id,
    object: 'charge',
    customer: REFUND.customer,
    amount: REFUND.amount,
    amount_refunded:
      id === REFUND.second && requests.some((r) => r.method === 'POST')
        ? REFUND.amount
        : 0,
    currency: REFUND.currency,
    paid: true,
    status: 'succeeded',
    livemode: false,
    created,
  });
  const refund = {
    id: REFUND.refund,
    object: 'refund',
    charge: REFUND.second,
    amount: REFUND.amount,
    currency: REFUND.currency,
    livemode: false,
    status: 'succeeded',
  };
  return (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    requests.push({ url: url.href, method, headers: init.headers ?? {} });
    const path = url.pathname.replace(/^\/v1/, '');
    if (path === '/account') return json({ id: 'acct_fixture' });
    if (path === '/customers')
      return json({
        object: 'list',
        data: [{ id: REFUND.customer, email: REFUND.email, livemode: false }],
      });
    if (path === '/charges')
      return json({
        object: 'list',
        data: [
          charge(REFUND.second, CREATED + 41),
          charge(REFUND.first, CREATED),
        ],
      });
    if (path === `/charges/${REFUND.second}`)
      return json(charge(REFUND.second, CREATED + 41));
    if (path === '/disputes') return json({ object: 'list', data: [] });
    if (method === 'POST' && path === '/refunds') return json(refund);
    if (path === `/refunds/${REFUND.refund}`) return json(refund);
    return json({ error: { message: 'Not found' } }, 404);
  };
}

const evidenceOf = (result) =>
  JSON.parse(result.content.at(-1).text).evidenceId;

// The refund run, in the brief's order. `call(server, tool, args)` calls one
// MCP tool and returns its result.
export async function refundScript(call) {
  await call('supahelp-chat', 'start_investigation', {
    requestType: 'billing',
    goal: 'Find out whether the customer was charged twice and refund the duplicate',
  });
  await call('supahelp-chat', 'update_plan', {
    steps: [
      { text: 'Match the requester to a Stripe customer', status: 'active' },
      { text: 'Read the charges', status: 'pending' },
      { text: 'Check refunds and disputes', status: 'pending' },
      { text: 'Prepare the refund', status: 'pending' },
    ],
  });
  const customer = evidenceOf(
    await call('stripe', 'find_customer', { email: REFUND.email }),
  );
  const charges = evidenceOf(
    await call('stripe', 'list_charges', { customer_id: REFUND.customer }),
  );
  const disputes = evidenceOf(await call('stripe', 'list_disputes', {}));
  await call('supahelp-case', 'add_entry', {
    section: 'findings',
    kind: 'item',
    text: 'Two $149 charges 41 s apart on the same card',
    pill: 'Confirmed',
    detail: charges,
  });
  await call('supahelp-case', 'add_entry', {
    section: 'findings',
    kind: 'item',
    text: 'The second charge is the duplicate',
    pill: 'Confirmed',
    detail: 'Stripe ch_fake',
  });
  await call('supahelp-chat', 'save_connector_draft', {
    connection: 'stripe',
    operation: 'refund_charge',
    parameters: {
      charge_id: REFUND.second,
      customer_id: REFUND.customer,
      amount: REFUND.amount,
      currency: REFUND.currency,
    },
    version: 0,
  });
  await call('supahelp-chat', 'update_plan', {
    steps: [
      { text: 'Check charges and disputes', status: 'done' },
      { text: 'Check retry logs', status: 'skipped', note: 'Logs unavailable' },
      { text: 'Prepare refund', status: 'done' },
    ],
  });
  await call('supahelp-chat', 'finish_investigation', {
    outcome: 'ready-for-approval',
    finding: 'Two identical charges 41 seconds apart',
    alternative: 'No refund or dispute found',
    remaining: 'Retry cause not verified',
    evidence: [customer, charges, disputes],
  });
  await call('supahelp-chat', 'propose_decision', {
    requestType: 'billing',
    conclusion: 'The customer was charged $149 twice, 41 seconds apart.',
    rootCause: 'The cause of the second charge is unconfirmed.',
    confidence: 'high',
    evidence: [customer, charges, disputes],
    notChecked: ['Error logs around the charge times'],
    options: [
      {
        id: 'refund',
        label: 'Refund the duplicate charge',
        reason: 'Two identical charges 41 s apart, no refund or dispute yet.',
        recommended: true,
        action: {
          connection: 'stripe',
          operation: 'refund_charge',
          draftVersion: 1,
        },
      },
      {
        id: 'ask',
        label: 'Ask the customer first',
        reason: 'Confirm which charge they want refunded.',
      },
    ],
  });
  await call('supahelp-case', 'hand_off', {
    found: ['Two $149 charges 41 s apart'],
    notDone: ['Did not refund: it needs approval'],
    next: 'Confirm the refund of the second charge.',
  });
}

async function verifyRefund(call) {
  await call('supahelp-chat', 'start_investigation', {
    requestType: 'other',
    goal: 'Verify the second charge was refunded',
  });
  const charge = await call('stripe', 'get_charge', { id: REFUND.second });
  await call('supahelp-chat', 'finish_investigation', {
    outcome: 'resolved',
    finding: 'The duplicate charge was fully refunded.',
    alternative: 'Checked for a partial refund.',
    remaining: '',
    evidence: [evidenceOf(charge)],
  });
}

// Script both the investigation and the separate post-approval read-back.
export function controlledProvider(script) {
  return {
    status: async () => ({ state: 'ready', model: 'fixture-model' }),
    models: async () => [{ value: 'fixture-model', displayName: 'Fixture' }],
    open(_model, _options, connections = [], purpose) {
      return {
        provider: 'claude',
        close() {},
        async *reply(prompt) {
          yield { type: 'model', model: 'fixture-model' };
          if (purpose === 'investigation-review') {
            const supported =
              connections.length === 0 &&
              JSON.parse(prompt).observations.some(
                (r) =>
                  (r.tool === 'get_charge' &&
                    r.summary.includes('"amount_refunded":' + REFUND.amount)) ||
                  (r.tool === 'runLogSearch' && r.summary.includes('403')),
              );
            yield { type: 'text', text: supported ? 'SUPPORTED' : 'CHALLENGE' };
            return;
          }
          const verifying = prompt.includes('Approved refund_charge verified');
          if (
            !script &&
            !verifying &&
            !prompt.includes('This is an Autopilot')
          ) {
            yield { type: 'text', text: 'Noted.' };
            return;
          }
          const clients = new Map();
          try {
            await (script ?? (verifying ? verifyRefund : refundScript))(
              async (server, name, args) => {
                let client = clients.get(server);
                if (!client) {
                  const bridge = connections.find((c) => c.name === server);
                  if (!bridge) throw Error(`No ${server} tools`);
                  client = new Client({
                    name: 'controlled-refund',
                    version: '1',
                  });
                  await client.connect(
                    new StreamableHTTPClientTransport(new URL(bridge.url), {
                      requestInit: {
                        headers: { Authorization: `Bearer ${bridge.token}` },
                      },
                    }),
                  );
                  clients.set(server, client);
                }
                const result = await client.callTool({ name, arguments: args });
                if (result.isError)
                  throw Error(`${name}: ${result.content[0].text}`);
                return result;
              },
            );
          } finally {
            await Promise.all([...clients.values()].map((c) => c.close()));
          }
          yield {
            type: 'text',
            text: script ? 'Storage denied writes (403)' : 'Handed off.',
          };
        },
      };
    },
  };
}

const offline = {
  status: async () => ({ id: 'chatgpt', state: 'missing' }),
  close() {},
};

/**
 * The main-process pieces a personal Autopilot uses, as bootstrap wires them,
 * with Stripe connected to `stripeApi`. `claude` and `codex` are the model
 * adapters. Call `close()` when done.
 */
export async function refundHarness({
  claude = controlledProvider(),
  codex = offline,
  selection = { provider: 'claude', model: 'fixture-model' },
  credentials,
} = {}) {
  const home = await mkdtemp(join(tmpdir(), 'supahelp-refund-replay-'));
  const { environment } = caseEnvironment();
  const op = () => caseOperation(environment.context());
  const requests = [];
  const stripe = stripeApi(requests);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    new URL(String(input)).hostname === 'api.stripe.com'
      ? Promise.resolve(stripe(input, init))
      : realFetch(input, init);
  const cases = new CaseService(
    new CaseStore(':memory:'),
    () => {},
    environment,
  );
  const stores = new Map();
  const connections = new Connections(
    (id) => ({
      load: async () => stores.get(id),
      save: async (value) => void stores.set(id, structuredClone(value)),
    }),
    async () => {},
    () => {},
    // A saved restricted test key, as tests/connections.test.mjs does.
    (provider, record, save, open) => {
      record.values.key = 'rk_test_fixturesecret';
      return new ApiConnection(provider, record, save, open);
    },
    undefined,
    new OAuthBroker('https://accounts.test', async () => 'fixture-session'),
  );
  await connections.connect({
    id: 'stripe',
    access: 'write',
    values: { environment: 'Test' },
  });
  let chats;
  const models = new ChatModels(
    join(home, 'models.json'),
    claude,
    codex,
    undefined,
    undefined,
    connections,
    {
      generation: () => environment.context().generation,
      canUse: async () => true,
      canUseInBackground: async () => true,
    },
    cases,
    (id, update) => chats.caseUpdated(id, update),
    credentials,
  );
  chats = new ChatService(models, () => {});
  const actions = () =>
    connections.snapshot().connections.find((c) => c.id === 'stripe')
      ?.actions ?? [];
  models.configureChatWork(chats, async (chatId) =>
    actions()
      .filter((action) => action.chatId === chatId)
      .slice(0, 10)
      .map((action) => ({
        connector: 'catalog:stripe',
        ...actionReceipt(action),
      })),
  );
  const zendesk = {
    snapshot: () => ({ state: 'connected', site: 'https://acme.zendesk.com' }),
    ticketState: async () => 'open',
    customerCommentedSince: async () => false,
  };
  let queue;
  const runner = new Runner({
    cases,
    chats,
    zendesk,
    connections,
    settings: {
      get: () => ({
        model: selection,
        sources: [
          { kind: 'zendesk-view', site: 'acme', id: 7, name: 'Billing' },
        ],
        version: 1,
      }),
    },
    available: () => true,
    model: async () => selection,
    // As bootstrap: high effort when the model offers it.
    efforts: async ({ provider, model }) =>
      (await models.settings(true)).models.find(
        (entry) => entry.provider === provider && entry.model === model,
      )?.efforts,
    decision: (chatId) => chats.decision(chatId),
    signedOut: async () => false,
    op: () => queue.operation(),
    now: Date.now,
    device: 'Test Mac',
    // The run limit and re-checks never fire here.
    setTimer: () => () => {},
  });
  queue = new RunQueue({
    cases,
    runOne: (caseId, signal) => runner.runOne(caseId, signal),
    missing: (caseId, o) => runner.missing(caseId, o),
    context: () => environment.context(),
    notify: () => {},
    setTimer: () => () => {},
  });
  cases.runLive = (caseId) => queue.holds(caseId);
  await queue.recover();
  const handlers = new Map(),
    frame = {},
    webContents = { mainFrame: frame, getURL: () => 'file:///app/index.html' };
  registerChatIpc({
    ipcMain: { handle: (name, run) => handlers.set(name, run) },
    getWindow: () => ({ webContents }),
    location: 'file:///app/index.html',
    chats,
    models,
    resources: { resolve: () => [], consume() {} },
    sent: (chatId) => cases.chatSent(chatId),
    // As bootstrap wires it.
    decided: async (chatId, decision) => {
      const caseId = cases.caseForChat(chatId);
      if (caseId && decision.outcome)
        await cases.setDecisionOutcome(
          caseId,
          decision.id,
          decision.outcome,
          op(),
        );
    },
  });
  const { caseId } = await cases.intake(
    {
      requestKey: 'zd:acme:48231',
      title: 'Charged twice for the Pro plan',
      ticket: 'ZD #48231',
      text: `I was charged $149 twice today. My email is ${REFUND.email}. Please refund one.`,
      receivedAt: new Date().toISOString(),
    },
    op(),
  );
  return {
    cases,
    chats,
    connections,
    caseId,
    requests,
    op,
    actions,
    read: () => cases.read(caseId, op()),
    chatId: chatFor,
    call: (name, input) =>
      handlers.get(name)({ sender: webContents, senderFrame: frame }, input),
    // A person clicks Run; resolves once the case is handed off.
    async run(limit = 60_000) {
      cases.run(caseId, op());
      queue.enqueue(caseId);
      const end = Date.now() + limit;
      while (cases.read(caseId, op()).status !== 'handoff') {
        if (Date.now() > end) throw Error('The run did not hand off.');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    async close() {
      await queue.close();
      models.close();
      await chats.close();
      connections.close();
      cases.close();
      globalThis.fetch = realFetch;
      await rm(home, { recursive: true, force: true });
    },
  };
  function chatFor() {
    return chats
      .snapshot()
      .chats.find((chat) => cases.caseForChat(chat.id) === caseId)?.id;
  }
}
