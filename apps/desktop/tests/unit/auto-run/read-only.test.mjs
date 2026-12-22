import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ConnectionActions,
  readOnlyChats,
} from '../../../src/main/features/connections/actions.ts';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import { caseAgent } from '../../../src/main/features/cases/agent.ts';
import {
  caseEnvironment,
  caseOperation,
} from '../../support/case-environment.mjs';

const schema = { type: 'object', properties: {}, additionalProperties: true };
function setup(t) {
  const receipts = [];
  const actions = new ConnectionActions(
    'Fixture',
    () => receipts,
    async () => {},
    () => {},
  );
  readOnlyChats.add('run-chat');
  t.after(() => readOnlyChats.delete('run-chat'));
  return { actions, receipts };
}
const ok = { content: [{ type: 'text', text: 'ok' }] };
const refused = {
  isError: true,
  content: [
    {
      type: 'text',
      text: 'Autopilot can only read. Note this for the person in the hand-off.',
    },
  ],
};

test('write tool in a read-only chat is refused and creates no receipt', async (t) => {
  const { actions, receipts } = setup(t);
  let executed = false;
  assert.deepEqual(
    await actions.run(
      'run-chat',
      { name: 'update_ticket', inputSchema: schema },
      {},
      () => {},
      async () => {
        executed = true;
        return ok;
      },
    ),
    refused,
  );
  assert.equal(executed, false);
  assert.deepEqual(receipts, []);
});

test('read tool in a read-only chat runs', async (t) => {
  const { actions, receipts } = setup(t);
  const result = await actions.run(
    'run-chat',
    {
      name: 'get_ticket',
      inputSchema: schema,
      annotations: { readOnlyHint: true },
    },
    {},
    () => {},
    async () => ok,
  );
  assert.equal(result, ok);
  assert.deepEqual(receipts, []);
});

test('money tool with readOnlyHint is refused', async (t) => {
  const { actions, receipts } = setup(t);
  let executed = false;
  assert.deepEqual(
    await actions.run(
      'run-chat',
      {
        name: 'create_refund',
        inputSchema: schema,
        annotations: { readOnlyHint: true },
      },
      {},
      () => {},
      async () => {
        executed = true;
        return ok;
      },
    ),
    refused,
  );
  assert.equal(executed, false);
  assert.deepEqual(receipts, []);
});

test('a write tool in another chat still waits for approval', async (t) => {
  const { actions, receipts } = setup(t);
  const call = actions.run(
    'person-chat',
    { name: 'update_ticket', inputSchema: schema },
    {},
    () => {},
    async () => ok,
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(receipts[0]?.status, 'pending');
  await actions.decide(receipts[0].id, 'deny');
  await assert.rejects(call, /cancelled/);
});

async function caseSetup(t) {
  const home = await mkdtemp(join(tmpdir(), 'supahelp-read-only-')),
    state = caseEnvironment();
  const cases = new CaseService(
    new CaseStore(join(home, 'cases.db')),
    () => {},
    state.environment,
  );
  const op = () => caseOperation(state.environment.context());
  const caseId = await cases.create(
    { id: 'run-chat', title: 'Run', messages: [] },
    op(),
  );
  t.after(async () => {
    cases.close();
    await rm(home, { recursive: true, force: true });
  });
  return { cases, op, caseId };
}

test('auto-run agent has hand_off and no set_case_status', async (t) => {
  const { cases, op } = await caseSetup(t);
  const handOffs = [];
  const resolution = {
    resolve: { canResolve: () => false },
    offer() {
      throw Error('no resolution offer in a run');
    },
  };
  const agent = caseAgent(cases, 'run-chat', op(), resolution, {
    handOff: async (h) => {
      handOffs.push(h);
    },
  });
  const names = agent.tools.map((tool) => tool.name);
  assert.ok(names.includes('hand_off'));
  for (const name of [
    'create_case',
    'set_case_status',
    'assign_person',
    'rename_case',
    'set_case_customer',
    'find_case_customers',
    'undo_case_change',
    'reopen_case',
    'save_resolution_draft',
    'review_resolution_draft',
  ]) {
    assert.ok(!names.includes(name), name);
    // connectorAgent forwards any name, so the call must refuse it too.
    const result = await agent.call(
      name,
      name === 'set_case_status' ? { status: 'done' } : {},
    );
    assert.equal(result.isError, true, name);
  }
  assert.equal(cases.read(cases.caseForChat('run-chat'), op()).status, 'new');
  for (const name of ['read_case', 'add_entry', 'search_references'])
    assert.ok(names.includes(name), name);

  const tool = agent.tools.find((item) => item.name === 'hand_off');
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(tool.inputSchema.required, ['found', 'notDone', 'next']);

  const bad = await agent.call('hand_off', { found: [], next: 'x' });
  assert.equal(bad.isError, true);
  assert.equal(handOffs.length, 0);
  const good = await agent.call('hand_off', {
    found: ['Two invoices'],
    notDone: ['Refund'],
    next: 'Refund the second invoice.',
    stoppedReason: 'missing-tool',
  });
  assert.notEqual(good.isError, true);
  assert.deepEqual(handOffs, [
    {
      found: ['Two invoices'],
      notDone: ['Refund'],
      next: 'Refund the second invoice.',
      stoppedReason: 'missing-tool',
    },
  ]);
  // A decision belongs in propose_decision: one passed here, even a
  // malformed one, is dropped and the hand-off is kept.
  const withDecision = await agent.call('hand_off', {
    found: ['Two invoices'],
    notDone: [],
    next: 'Refund.',
    decision: { conclusion: 7, options: 'nope' },
  });
  assert.notEqual(withDecision.isError, true);
  assert.deepEqual(handOffs.at(-1), {
    found: ['Two invoices'],
    notDone: [],
    next: 'Refund.',
  });
});

test('a normal case agent has no hand_off', async (t) => {
  const { cases, op } = await caseSetup(t);
  const agent = caseAgent(cases, 'run-chat', op());
  const names = agent.tools.map((tool) => tool.name);
  assert.ok(!names.includes('hand_off'));
  assert.ok(names.includes('set_case_status'));
  assert.equal((await agent.call('hand_off', {})).isError, true);
});
