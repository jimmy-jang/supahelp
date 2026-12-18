import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatWorkAgent } from '../../../src/main/features/chat/chat-work.ts';
import { ChatService } from '../../../src/main/features/chat/service.ts';
import { readOnlyChats } from '../../../src/main/features/connections/actions.ts';

const parse = (result) => JSON.parse(result.content[0].text);

function agent(extra = {}) {
  let work = {};
  const tools = chatWorkAgent({
    current: () => work,
    save: (update) => {
      work = { ...work, ...update };
    },
    receipts: async () => [],
    ...extra,
  });
  return { tools, work: () => work };
}

test('start_investigation seeds refund steps', async () => {
  const { tools, work } = agent();
  const result = await tools.call('start_investigation', {
    requestType: 'billing',
    goal: 'charged twice',
  });
  assert.notEqual(result.isError, true);
  const body = parse(result);
  assert.equal(body.steps.length, 7);
  assert.ok(body.steps.every((step) => step.status === 'pending'));
  assert.ok(body.steps.every((step) => step.text.length <= 120));
  assert.match(body.guide, /list_disputes/);
  assert.equal(
    body.playbooks,
    "Call search_saved_work with the problem summary. A matching published Playbook's steps take priority over this checklist.",
  );
  assert.deepEqual(work().investigation, {
    requestType: 'billing',
    goal: 'charged twice',
    steps: body.steps,
  });
});

test('start_investigation without a guide has no steps', async () => {
  const { tools, work } = agent();
  const body = parse(
    await tools.call('start_investigation', {
      requestType: 'question',
      goal: 'how do I reset',
    }),
  );
  assert.equal(body.guide, null);
  assert.deepEqual(body.steps, []);
  assert.deepEqual(work().investigation.steps, []);
  for (const args of [
    { requestType: 'nope', goal: 'x' },
    { requestType: 'billing', goal: ' ' },
    { requestType: 'billing', goal: 'x'.repeat(201) },
  ])
    assert.equal(
      (await tools.call('start_investigation', args)).isError,
      true,
      JSON.stringify(args),
    );
});

test('get_chat_work restates the plan, reads and decision', async () => {
  const read = {
    id: 'ev_0a1b2c3d',
    connector: 'stripe',
    tool: 'list_charges',
    record: 'cus_1',
    summary: 'raw summary text',
    checkedAt: '2026-12-06T00:00:00.000Z',
  };
  const decision = { id: 'd', conclusion: 'Charged twice.', options: [] };
  const investigation = { requestType: 'billing', goal: 'refund', steps: [] };
  const { tools } = agent({ labelOf: (r) => `Read: Stripe ${r.tool}` });
  const { tools: seeded } = agent({
    labelOf: (r) => `Read: Stripe ${r.tool}`,
    current: () => ({ reads: [read], decision, investigation }),
  });
  const body = parse(await seeded.call('get_chat_work', {}));
  assert.deepEqual(body.reads, [
    { id: 'ev_0a1b2c3d', label: 'Read: Stripe list_charges' },
  ]);
  assert.deepEqual(body.decision, decision);
  assert.deepEqual(body.investigation, investigation);
  assert.ok(!JSON.stringify(body).includes('raw summary'));
  assert.deepEqual(parse(await tools.call('get_chat_work', {})).reads, []);
});

test('update_plan before start is an error', async () => {
  const { tools, work } = agent();
  const result = await tools.call('update_plan', {
    steps: [{ text: 'Check charges', status: 'active' }],
  });
  assert.equal(result.isError, true);
  assert.equal(parse(result).error, 'Call start_investigation first.');
  assert.equal(work().investigation, undefined);
});

test('update_plan rejects two active steps', async () => {
  const { tools, work } = agent();
  await tools.call('start_investigation', {
    requestType: 'billing',
    goal: 'charged twice',
  });
  const before = work().investigation;
  const result = await tools.call('update_plan', {
    steps: [
      { text: 'One', status: 'active' },
      { text: 'Two', status: 'active' },
    ],
  });
  assert.equal(result.isError, true);
  assert.equal(work().investigation, before);
});

test('skipped needs a note', async () => {
  const { tools, work } = agent();
  await tools.call('start_investigation', {
    requestType: 'billing',
    goal: 'charged twice',
  });
  assert.equal(
    (
      await tools.call('update_plan', {
        steps: [{ text: 'Logs', status: 'skipped' }],
      })
    ).isError,
    true,
  );
  for (const steps of [
    [],
    Array.from({ length: 13 }, () => ({ text: 'x', status: 'done' })),
    [{ text: 'x'.repeat(121), status: 'done' }],
    [{ text: 'x', status: 'done', note: 'y'.repeat(201) }],
    [{ text: 'x', status: 'later' }],
  ])
    assert.equal(
      (await tools.call('update_plan', { steps })).isError,
      true,
      JSON.stringify(steps).slice(0, 80),
    );
  const ok = await tools.call('update_plan', {
    steps: [
      { text: 'Logs', status: 'skipped', note: "couldn't check: no Sentry" },
      { text: 'Charges', status: 'active' },
      { text: 'Refund', status: 'pending' },
    ],
  });
  assert.notEqual(ok.isError, true);
  assert.deepEqual(work().investigation, {
    requestType: 'billing',
    goal: 'charged twice',
    steps: [
      { text: 'Logs', status: 'skipped', note: "couldn't check: no Sentry" },
      { text: 'Charges', status: 'active' },
      { text: 'Refund', status: 'pending' },
    ],
  });
});

test('run tool list is limited', async () => {
  const destinations = new Map([
    [
      'stripe',
      {
        binding: 'b',
        destination: 'Stripe',
        tools: [
          {
            name: 'refund_charge',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    ],
  ]);
  const zendesk = {
    site: 'acme.zendesk.com',
    agent: {
      tools: [],
      call: async () => {
        throw Error('no send in a run');
      },
    },
  };
  const { tools, work } = agent({ run: true, destinations, zendesk });
  assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), [
    'finish_investigation',
    'get_chat_work',
    'propose_decision',
    'save_connector_draft',
    'start_investigation',
    'update_plan',
  ]);
  // connectorAgent forwards any name, so the call must refuse it too.
  for (const name of [
    'ask_chat_question',
    'ask_chat_choice',
    'save_zendesk_reply',
    'propose_zendesk_reply',
  ]) {
    const result = await tools.call(name, {
      question: 'Which charge?',
      options: ['A', 'B'],
      ticket_id: 1,
      body: 'Hi',
      version: 0,
    });
    assert.equal(result.isError, true, name);
  }
  assert.deepEqual(work(), {});

  const chat = agent({ destinations, zendesk }).tools.tools.map(
    (tool) => tool.name,
  );
  for (const name of [
    'ask_chat_question',
    'start_investigation',
    'update_plan',
    'propose_decision',
    'save_zendesk_reply',
  ])
    assert.ok(chat.includes(name), name);
});

function background() {
  const releases = [];
  const chats = new ChatService(
    {
      open: () => ({
        provider: 'claude',
        close() {},
        async *reply(_text, signal) {
          await new Promise((resolve) => {
            releases.push(resolve);
            signal.addEventListener('abort', resolve, { once: true });
          });
          yield { type: 'text', text: 'done' };
        },
      }),
      linkCase() {},
    },
    () => {},
  );
  const run = chats.startBackground({
    text: 'Investigate',
    options: {},
    caseId: 'case-1',
    handOff: async () => {},
  });
  return {
    chats,
    run,
    release: () => releases.splice(0).forEach((resolve) => resolve()),
  };
}

const investigation = {
  requestType: 'billing',
  goal: 'charged twice',
  steps: [{ text: 'Charges', status: 'active' }],
};

test('read-only chat stores investigation', async (t) => {
  const { chats, run, release } = background();
  t.after(() => chats.close());
  assert.ok(readOnlyChats.has(run.id));
  const anchoredPlan = { ...investigation, replyIndex: 1 };
  assert.deepEqual(
    chats.chatWork(run.id, { investigation }).investigation,
    anchoredPlan,
  );
  assert.deepEqual(chats.chatWork(run.id).investigation, anchoredPlan);
  release();
  await run.done;
});

test('read-only chat refuses customerReply', async (t) => {
  const { chats, run, release } = background();
  t.after(() => chats.close());
  const reply = {
    customerReply: { site: 's', ticketId: 1, body: 'Hi', version: 1 },
  };
  assert.throws(() => chats.chatWork(run.id, reply), /chat-closed/);
  assert.throws(
    () => chats.chatWork(run.id, { investigation, ...reply }),
    /chat-closed/,
  );
  assert.equal(chats.chatWork(run.id).investigation, undefined);
  release();
  await run.done;
});
