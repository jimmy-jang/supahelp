import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ConnectionActions,
  modelCall,
  receiptForResult,
} from '../../../src/main/features/connections/actions.ts';

const schema = { type: 'object', properties: {}, additionalProperties: true };
const tool = { name: 'reply_to_ticket', inputSchema: schema };
const ok = { content: [{ type: 'text', text: 'ok' }] };

function setup() {
  const receipts = [];
  const actions = new ConnectionActions(
    'Fixture',
    () => receipts,
    async () => {},
    () => {},
  );
  let runs = 0;
  const execute = async () => {
    runs++;
    return ok;
  };
  return { actions, receipts, execute, runs: () => runs };
}
const settled = () => new Promise((resolve) => setImmediate(resolve));

test('a model approval returns at once and survives the end of its turn', async () => {
  const { actions, receipts, execute, runs } = setup();
  const turn = new AbortController();
  // Chats check isCancelled in `active`, like the real connectors.
  const active = () => {
    if (actions.isCancelled('chat')) throw Error('cancelled');
  };
  const result = await actions.run(
    'chat',
    tool,
    { ticket_id: 9 },
    active,
    execute,
    modelCall(turn.signal),
  );
  assert.match(result.content[0].text, /Approval requested/);
  assert.equal(receiptForResult(result).status, 'pending');
  // Codex ends the call early, then the turn ends.
  turn.abort();
  actions.cancelChat('chat');
  await settled();
  assert.equal(receipts[0].status, 'pending');
  assert.equal(runs(), 0);
  await actions.decide(receipts[0].id, 'approve');
  await settled();
  assert.equal(runs(), 1);
  assert.equal(receipts[0].status, 'returned');
});

test('a model approval the person denies never runs', async () => {
  const { actions, receipts, execute, runs } = setup();
  await actions.run(
    'chat',
    tool,
    {},
    () => {},
    execute,
    modelCall(new AbortController().signal),
  );
  await actions.decide(receipts[0].id, 'deny');
  await settled();
  assert.equal(runs(), 0);
  assert.equal(receipts[0].status, 'cancelled');
});

test('disconnecting still cancels a pending model approval', async () => {
  const { actions, receipts, execute, runs } = setup();
  await actions.run(
    'chat',
    tool,
    {},
    () => {},
    execute,
    modelCall(new AbortController().signal),
  );
  actions.cancelAll();
  await settled();
  assert.equal(receipts[0].status, 'cancelled');
  assert.equal(runs(), 0);
});

test('a person-driven approval still waits for the decision', async () => {
  const { actions, receipts, execute, runs } = setup();
  const call = actions.run('chat', tool, {}, () => {}, execute);
  await settled();
  assert.equal(receipts[0].status, 'pending');
  await actions.decide(receipts[0].id, 'approve');
  assert.deepEqual(await call, ok);
  assert.equal(runs(), 1);
});

test('an approval whose draft changed meanwhile is cancelled, not sent', async () => {
  const { actions, receipts, execute, runs } = setup();
  let version = 2;
  const active = () => {
    if (version !== 2) throw Error('reply-draft-changed');
  };
  await actions.run(
    'chat',
    tool,
    {},
    active,
    execute,
    modelCall(new AbortController().signal),
  );
  version = 3;
  await actions.decide(receipts[0].id, 'approve');
  await settled();
  assert.equal(runs(), 0);
  assert.equal(receipts[0].status, 'cancelled');
});
