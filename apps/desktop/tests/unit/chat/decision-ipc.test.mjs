import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerChatIpc } from '../../../src/main/features/chat/ipc.ts';
import {
  ChatService,
  publicChatError,
} from '../../../src/main/features/chat/service.ts';
import {
  readOnlyChats,
  verifiedWrites,
} from '../../../src/main/features/connections/actions.ts';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import {
  caseEnvironment,
  caseOperation,
} from '../../support/case-environment.mjs';

const DRAFT = {
  connection: 'stripe',
  destination: 'Stripe',
  binding: 'b',
  operation: 'refund_charge',
  parameters: {
    charge_id: 'ch_Bbbb2222',
    amount: 14900,
    currency: 'usd',
    description: 'Duplicate charge',
  },
  version: 1,
};
const DECISION = {
  id: '7d0f8c1e-3b2a-4c5d-9e6f-0a1b2c3d4e5f',
  requestType: 'billing',
  conclusion: 'The customer was charged twice for the same plan.',
  confidence: 'high',
  evidence: ['Read: Stripe list_charges cus_Aaaa1111'],
  notChecked: ['Disputes'],
  options: [
    {
      id: 'refund',
      label: 'Refund the duplicate charge',
      reason: 'Two identical charges on one day.',
      recommended: true,
      action: {
        connection: 'stripe',
        operation: 'refund_charge',
        draftVersion: 1,
      },
    },
    { id: 'ask', label: 'Ask the customer first', reason: 'Confirm first.' },
  ],
};
const changed = publicChatError(Error('decision-changed'));

async function until(check) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error('timed out');
}

// An in-memory ChatStore: it outlives the ChatService, as the file does.
function memoryStore() {
  const records = new Map();
  return {
    list: (prefix) =>
      [...records]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, value]) => structuredClone(value)),
    put: (key, value) => records.set(key, structuredClone(value)),
    remove: (key) => records.delete(key),
  };
}

function setup(t, { store, cases } = {}) {
  const s = { reviews: [], sent: [], decided: [] };
  s.provider = {
    open: (_options, chatId) => ({
      provider: 'claude',
      close() {},
      async *reply() {
        await s.gate;
        // The model's work this turn, as its tools would save it.
        if (s.work) s.chats.chatWork(chatId, s.work);
        s.work = undefined;
        yield { type: 'text', text: 'Done.' };
      },
    }),
    linkCase() {},
  };
  s.chats = new ChatService(s.provider, () => {}, store);
  s.models = {
    async reviewConnectorDraft(chatId, read, guard, opened) {
      // As the real one does: it reads the draft before opening the approval.
      const draft = read();
      guard();
      s.reviews.push({ chatId, version: draft.version });
      // A refusal before the approval opens (account, binding, receipt).
      if (s.refuse) throw Error(s.refuse);
      opened?.();
      await s.approval;
      if (s.denied) throw Error('connector-draft-reviewed');
      // As ConnectionActions does once a write is verified.
      if (s.receipt?.status === 'verified')
        verifiedWrites.listener?.(chatId, s.receipt);
      return s.receipt;
    },
  };
  const handlers = new Map(),
    frame = {},
    webContents = { mainFrame: frame, getURL: () => 'file:///app/index.html' };
  registerChatIpc({
    ipcMain: { handle: (name, run) => handlers.set(name, run) },
    getWindow: () => ({ webContents }),
    location: 'file:///app/index.html',
    chats: s.chats,
    models: s.models,
    resources: { resolve: () => [], consume() {} },
    sent: (chatId) => s.sent.push(chatId),
    decided: async (chatId, decision) => {
      s.decided.push(structuredClone(decision));
      await cases?.(chatId, decision);
    },
  });
  s.call = (name, input) =>
    handlers.get(name)({ sender: webContents, senderFrame: frame }, input);
  s.confirm = (chatId, optionId, decisionId = DECISION.id) =>
    s.call('chat:decision-confirm', { chatId, decisionId, optionId });
  s.chat = (id) => s.chats.snapshot().chats.find((c) => c.id === id);
  s.prepared = () => ({
    decision: structuredClone(DECISION),
    connectorDraft: structuredClone(DRAFT),
  });
  // An Autopilot that ends with a decision and draft v1.
  s.run = async () => {
    s.work = s.prepared();
    const run = s.chats.startBackground({
      text: 'Investigate',
      options: {},
      caseId: 'case-1',
      handOff: async () => {},
    });
    await run.done;
    assert.ok(readOnlyChats.has(run.id));
    return run.id;
  };
  t.after(async () => {
    await s.chats.close();
    for (const chat of s.chats.snapshot().chats) readOnlyChats.delete(chat.id);
  });
  return s;
}

test('confirm opens one approval for the prepared draft', async (t) => {
  const s = setup(t);
  const id = await s.run();
  const result = await s.confirm(id, 'refund');
  assert.deepEqual(result, { ok: true, value: undefined });
  assert.deepEqual(s.reviews, [{ chatId: id, version: 1 }]);
  const { outcome } = s.chat(id).decision;
  assert.equal(outcome.kind, 'accepted');
  assert.equal(outcome.optionId, 'refund');
  assert.ok(!Number.isNaN(Date.parse(outcome.at)));
  // An approval is not a chat turn.
  assert.equal(s.chat(id).messages.length, 2);
  // The case is told the same outcome.
  assert.deepEqual(
    s.decided.map((d) => d.outcome),
    [outcome],
  );
});

test('double confirm opens one approval', async (t) => {
  const s = setup(t);
  const id = await s.run();
  let approve;
  s.approval = new Promise((resolve) => (approve = resolve));
  const first = s.confirm(id, 'refund');
  const second = await s.confirm(id, 'refund');
  assert.deepEqual(second, { ok: false, error: changed });
  approve();
  assert.equal((await first).ok, true);
  assert.equal(s.reviews.length, 1);
});

test('confirm after draft edit is refused', async (t) => {
  const s = setup(t);
  // An ordinary chat: a person may edit its draft.
  s.work = s.prepared();
  const chatId = s.chats.send({ text: 'Refund them?' });
  await until(() => s.chat(chatId).status === 'idle');
  const edit = (changes) =>
    s.call('chat:edit-connector-draft', { chatId, version: 1, changes });
  assert.equal(
    (await edit({ description: 'Revised', charge_id: 'other' })).ok,
    false,
  );
  assert.deepEqual(s.chat(chatId).connectorDraft.parameters, DRAFT.parameters);
  assert.equal(
    (await edit({ description: 'Refund for the second charge' })).ok,
    true,
  );
  assert.equal((await edit({ description: 'Stale wording' })).ok, false);
  const edited = s.chat(chatId).connectorDraft;
  assert.equal(edited.version, 2);
  const result = await s.confirm(chatId, 'refund');
  assert.deepEqual(result, {
    ok: false,
    error: publicChatError(Error('reply-draft-changed')),
  });
  assert.equal(s.chat(chatId).decision.outcome, undefined);
  assert.deepEqual(s.chat(chatId).connectorDraft, edited);
  assert.deepEqual(s.reviews, []);
  assert.deepEqual(s.decided, []);
});

test('decision and draft survive restart', async (t) => {
  const store = memoryStore();
  const before = setup(t, { store });
  const id = await before.run();
  await before.chats.close();
  const after = setup(t, { store });
  // A new process starts with no read-only chats.
  readOnlyChats.delete(id);
  assert.deepEqual(after.chat(id).decision, DECISION);
  assert.deepEqual(after.chat(id).connectorDraft, { ...DRAFT, replyIndex: 1 });
  assert.equal((await after.confirm(id, 'refund')).ok, true);
  assert.deepEqual(after.reviews, [{ chatId: id, version: 1 }]);
  assert.equal(after.chat(id).decision.outcome.kind, 'accepted');
});

const CARRY_OUT_ASK = [
  'Carry out the option the person chose on the decision card.',
  'Chosen: Ask the customer first (Confirm first.)',
  'Decision: The customer was charged twice for the same plan.',
  'Do every read and draft this option needs now. Save each outgoing write (a message to a team, an internal note, a change in another system) with save_connector_draft, and update the customer reply with save_zendesk_reply. A person approves each on its card: do not send anything. If the connected tools cannot carry out this option, say exactly what is missing and what you can do instead. Never reply with only an acknowledgement.',
].join('\n');

test('choosing another option sends one turn', async (t) => {
  const s = setup(t);
  const id = await s.run();
  assert.equal((await s.confirm(id, 'ask')).ok, true);
  await until(() => s.chat(id).status === 'idle');
  const users = s.chat(id).messages.filter((m) => m.role === 'user');
  assert.equal(users.length, 2);
  assert.deepEqual(users.at(-1), {
    role: 'user',
    auto: 'decision',
    text: CARRY_OUT_ASK,
  });
  assert.equal(s.chat(id).decision.outcome.kind, 'other');
  assert.equal(s.chat(id).decision.outcome.optionId, 'ask');
  assert.deepEqual(s.reviews, []);
  assert.deepEqual(s.sent, [id]);
});

test('decline needs a reason and starts one hidden re-plan turn', async (t) => {
  const s = setup(t);
  const id = await s.run();
  const decline = (input) =>
    s.call('chat:decision-decline', {
      chatId: id,
      decisionId: DECISION.id,
      ...input,
    });
  for (const reason of [undefined, '', '   ', 'x'.repeat(501), 7])
    assert.equal((await decline({ reason })).ok, false);
  assert.equal(s.chat(id).decision.outcome, undefined);
  assert.equal(
    (await decline({ reason: 'Already refunded by phone' })).ok,
    true,
  );
  const { outcome } = s.chat(id).decision;
  assert.equal(outcome.kind, 'declined');
  assert.equal(outcome.reason, 'Already refunded by phone');
  assert.equal(outcome.optionId, undefined);
  await until(() => s.chat(id).status === 'idle');
  const last = s
    .chat(id)
    .messages.filter((m) => m.role === 'user')
    .at(-1);
  assert.deepEqual(last, {
    role: 'user',
    auto: 'decision',
    text: [
      'The person declined the proposed decision.',
      'Reason: Already refunded by phone',
      'Decision: The customer was charged twice for the same plan.',
      'Take the reason into account and work out what to do instead: read what you need, then call propose_decision with new options, or ask one question if only the person can answer. Do not send anything.',
    ].join('\n'),
  });
  assert.deepEqual(s.reviews, []);
  assert.deepEqual(s.sent, [id]);
  // A second answer is stale.
  assert.deepEqual(await s.confirm(id, 'refund'), {
    ok: false,
    error: changed,
  });
});

test('confirm takes the chat out of read-only', async (t) => {
  const s = setup(t);
  const id = await s.run();
  assert.equal((await s.confirm(id, 'refund')).ok, true);
  assert.equal(readOnlyChats.has(id), false);
});

test('a stale or unknown decision is refused', async (t) => {
  const s = setup(t);
  const id = await s.run();
  const other = '00000000-0000-4000-8000-000000000000';
  assert.deepEqual(await s.confirm(id, 'refund', other), {
    ok: false,
    error: changed,
  });
  assert.deepEqual(await s.confirm(id, 'missing'), {
    ok: false,
    error: changed,
  });
  // Dig needs an outcome first.
  assert.deepEqual(
    await s.call('chat:decision-dig', { chatId: id, decisionId: DECISION.id }),
    { ok: false, error: changed },
  );
  // Extra keys are refused.
  assert.equal(
    (
      await s.call('chat:decision-confirm', {
        chatId: id,
        decisionId: DECISION.id,
        optionId: 'refund',
        kind: 'accepted',
      })
    ).ok,
    false,
  );
  assert.equal(readOnlyChats.has(id), true);
  assert.deepEqual(s.reviews, []);
});

test('outcome reaches the case hand-off', async (t) => {
  const { environment } = caseEnvironment();
  const cases = new CaseService(
    new CaseStore(':memory:'),
    () => {},
    environment,
  );
  t.after(() => cases.close());
  const op = () => caseOperation(environment.context());
  await cases.prepare(op());
  const { caseId } = await cases.intake(
    {
      requestKey: 'zd:acme:48201',
      title: 'Charged twice',
      ticket: 'ZD #48201',
      text: 'I was charged twice.',
      receivedAt: '2026-11-27T09:00:00Z',
    },
    op(),
  );
  // As bootstrap wires it.
  const s = setup(t, {
    cases: async (chatId, decision) => {
      const linked = cases.caseForChat(chatId);
      if (linked)
        await cases.setDecisionOutcome(
          linked,
          decision.id,
          decision.outcome,
          op(),
        );
    },
  });
  const id = await s.run();
  cases.linkChat(caseId, id, op());
  cases.run(caseId, op());
  const handoff = {
    found: ['Two charges'],
    notDone: [],
    next: 'Refund',
    decision: DECISION,
  };
  assert.equal(
    await cases.setRunStatus(caseId, 'handoff', op(), { handoff }),
    true,
  );
  const decline = await s.call('chat:decision-decline', {
    chatId: id,
    decisionId: DECISION.id,
    reason: 'pat@example.com was refunded by phone',
  });
  assert.equal(decline.ok, true);
  const stored = () => cases.read(caseId, op()).handoff;
  let outcome = stored().decision.outcome;
  assert.equal(outcome.kind, 'declined');
  assert.equal(outcome.reason, 'pat@example.com was refunded by phone');
  assert.equal(
    (
      await s.call('chat:decision-dig', {
        chatId: id,
        decisionId: DECISION.id,
      })
    ).ok,
    true,
  );
  outcome = stored().decision.outcome;
  assert.equal(outcome.hadToDig, true);
  assert.equal(outcome.kind, 'declined');
  assert.equal(s.chat(id).decision.outcome.hadToDig, true);
  // The rest of the hand-off is unchanged.
  const { decision, ...rest } = stored();
  assert.deepEqual(rest, {
    found: ['Two charges'],
    notDone: [],
    next: 'Refund',
  });
  assert.deepEqual(
    { ...decision, outcome: undefined },
    {
      ...DECISION,
      outcome: undefined,
    },
  );
  // A different decision on the case is left alone.
  assert.equal(
    await cases.setDecisionOutcome(
      caseId,
      '00000000-0000-4000-8000-000000000000',
      { kind: 'accepted', optionId: 'refund', at: new Date().toISOString() },
      op(),
    ),
    false,
  );
  assert.equal(stored().decision.outcome.kind, 'declined');
});

const receipt = (status) => ({
  id: 'act_9f2c',
  chatId: 'x',
  tool: 'refund_charge',
  operation: 'refund_charge',
  arguments: DRAFT.parameters,
  status,
});
const GENERIC_FOLLOW_UP =
  'Approved refund_charge verified (receipt act_9f2c). Continue: record the result on the case, draft the customer reply with the real result, and propose Ready to confirm.';
const FOLLOW_UP =
  'Approved refund_charge verified (receipt act_9f2c). Decision: The customer was charged twice for the same plan. Chosen: Refund the duplicate charge (Two identical charges on one day.). Continue: record the result on the case, draft the customer reply with the real result, and propose Ready to confirm.';

test('verified refund continues once', async (t) => {
  const s = setup(t);
  const id = await s.run();
  s.receipt = receipt('verified');
  assert.equal((await s.confirm(id, 'refund')).ok, true);
  await until(() => s.chat(id).status === 'idle');
  const auto = s.chat(id).messages.filter((m) => m.auto);
  assert.deepEqual(auto, [{ role: 'user', auto: true, text: FOLLOW_UP }]);
  assert.match(auto[0].text, /act_9f2c/);
  assert.deepEqual(s.sent, [id]);
  // The decision is answered: a second confirm starts nothing.
  assert.equal((await s.confirm(id, 'refund')).ok, false);
  assert.equal(s.chat(id).messages.filter((m) => m.auto).length, 1);
});

test('a running reply skips the follow-up', async (t) => {
  const s = setup(t);
  const id = await s.run();
  s.receipt = receipt('verified');
  const send = s.chats.send.bind(s.chats);
  s.chats.send = (input, files, auto) => {
    if (auto) throw Error('reply-running');
    return send(input, files, auto);
  };
  assert.deepEqual(await s.confirm(id, 'refund'), {
    ok: true,
    value: undefined,
  });
  assert.equal(s.chat(id).messages.filter((m) => m.auto).length, 0);
  assert.equal(s.chat(id).messages.length, 2);
  assert.equal(s.reviews.length, 1);
  assert.deepEqual(s.sent, []);
});

test('unknown outcome does not continue', async (t) => {
  const s = setup(t);
  const id = await s.run();
  s.receipt = receipt('unknown');
  assert.equal((await s.confirm(id, 'refund')).ok, true);
  assert.equal(s.chat(id).messages.length, 2);
  assert.deepEqual(s.sent, []);
});

test('cancelled approval does not continue', async (t) => {
  const s = setup(t);
  const id = await s.run();
  s.denied = true;
  assert.equal((await s.confirm(id, 'refund')).ok, false);
  assert.equal(s.chat(id).messages.length, 2);
  assert.deepEqual(s.sent, []);
  // The approval opened: the person answered, so the outcome stays.
  assert.equal(s.chat(id).decision.outcome.kind, 'accepted');
  assert.equal(s.decided.length, 1);
});

for (const cause of [
  'account-access',
  'connector-draft-changed',
  'connector-draft-reviewed',
])
  test(`a review refused before the approval (${cause}) keeps no outcome`, async (t) => {
    const { environment } = caseEnvironment();
    const cases = new CaseService(
      new CaseStore(':memory:'),
      () => {},
      environment,
    );
    t.after(() => cases.close());
    const op = () => caseOperation(environment.context());
    await cases.prepare(op());
    const { caseId } = await cases.intake(
      {
        requestKey: 'zd:acme:48202',
        title: 'Charged twice',
        ticket: 'ZD #48202',
        text: 'I was charged twice.',
        receivedAt: '2026-11-27T09:00:00Z',
      },
      op(),
    );
    const s = setup(t, {
      cases: async (chatId, decision) => {
        const linked = cases.caseForChat(chatId);
        if (linked)
          await cases.setDecisionOutcome(
            linked,
            decision.id,
            decision.outcome,
            op(),
          );
      },
    });
    const id = await s.run();
    cases.linkChat(caseId, id, op());
    cases.run(caseId, op());
    await cases.setRunStatus(caseId, 'handoff', op(), {
      handoff: {
        found: ['Two charges'],
        notDone: [],
        next: 'Refund',
        decision: DECISION,
      },
    });
    s.refuse = cause;
    assert.deepEqual(await s.confirm(id, 'refund'), {
      ok: false,
      error: publicChatError(Error(cause)),
    });
    assert.equal(s.chat(id).decision.outcome, undefined);
    assert.deepEqual(s.decided, []);
    assert.equal(cases.read(caseId, op()).handoff.decision.outcome, undefined);
    // Confirm works again once the cause is fixed.
    s.refuse = undefined;
    assert.equal((await s.confirm(id, 'refund')).ok, true);
    assert.equal(s.reviews.length, 2);
    assert.equal(s.chat(id).decision.outcome.kind, 'accepted');
    assert.equal(
      cases.read(caseId, op()).handoff.decision.outcome.kind,
      'accepted',
    );
  });

test('confirm while a reply runs is refused as reply-running', async (t) => {
  const s = setup(t);
  // An ordinary chat whose next turn waits.
  s.work = s.prepared();
  const chatId = s.chats.send({ text: 'Refund them?' });
  await until(() => s.chat(chatId).status === 'idle');
  let release;
  s.gate = new Promise((resolve) => (release = resolve));
  s.chats.send({ chatId, text: 'And?' });
  await until(() => s.chat(chatId).status === 'running');
  assert.deepEqual(await s.confirm(chatId, 'refund'), {
    ok: false,
    error: publicChatError(Error('reply-running')),
  });
  assert.deepEqual(s.reviews, []);
  assert.deepEqual(s.decided, []);
  assert.equal(s.chat(chatId).decision.outcome, undefined);
  release();
  await until(() => s.chat(chatId).status === 'idle');
});

test('the draft card review continues once', async (t) => {
  const s = setup(t);
  s.work = s.prepared();
  const chatId = s.chats.send({ text: 'Refund them?' });
  await until(() => s.chat(chatId).status === 'idle');
  s.receipt = receipt('verified');
  const result = await s.call('chat:review-connector-draft', {
    chatId,
    version: 1,
  });
  assert.deepEqual(result, { ok: true, value: undefined });
  await until(() => s.chat(chatId).status === 'idle');
  const follow = s.chat(chatId).messages.filter((m) => m.auto === true);
  assert.deepEqual(follow, [
    { role: 'user', auto: true, text: GENERIC_FOLLOW_UP },
  ]);
});

test('a renderer send cannot mark a turn automatic', async (t) => {
  const s = setup(t);
  const chatId = await s.call('chat:send', { text: 'Hi', auto: true });
  await until(() => s.chat(chatId.value).status === 'idle');
  assert.equal(s.chat(chatId.value).messages[0].auto, undefined);
});

const NOTHING_PREPARED =
  'Nothing was prepared for this option. Ask Supa what is blocking it.';

test('carryOut sends a hidden decision turn', async (t) => {
  const s = setup(t);
  const id = s.chats.send({ text: 'Hi' });
  await until(() => s.chat(id).status === 'idle');
  s.work = { connectorDraft: structuredClone(DRAFT) };
  s.chats.carryOut(id, 'Carry out X');
  await until(() => s.chat(id).status === 'idle');
  const last = s
    .chat(id)
    .messages.filter((m) => m.role === 'user')
    .at(-1);
  assert.deepEqual(last, {
    role: 'user',
    auto: 'decision',
    text: 'Carry out X',
  });
  assert.equal(s.chat(id).notice, undefined);
});

test('carryOut that prepares nothing leaves a notice', async (t) => {
  const s = setup(t);
  const id = s.chats.send({ text: 'Hi' });
  await until(() => s.chat(id).status === 'idle');
  s.chats.carryOut(id, 'Carry out X');
  await until(() => s.chat(id).notice);
  assert.equal(s.chat(id).notice, NOTHING_PREPARED);
});

test('a stopped carryOut sets no prepared notice', async (t) => {
  const s = setup(t);
  const id = s.chats.send({ text: 'Hi' });
  await until(() => s.chat(id).status === 'idle');
  let release;
  s.gate = new Promise((resolve) => (release = resolve));
  s.chats.carryOut(id, 'Carry out X');
  s.chats.stop(id);
  release();
  await until(() => s.chat(id).status === 'idle');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.chat(id).notice, 'Reply stopped.');
});

test('the draft card continues once after a chosen option', async (t) => {
  const s = setup(t);
  const id = await s.run();
  // The carry-out turn saves its own draft.
  s.work = { connectorDraft: { ...structuredClone(DRAFT), version: 0 } };
  assert.equal((await s.confirm(id, 'ask')).ok, true);
  await until(() => s.chat(id).status === 'idle');
  s.receipt = receipt('verified');
  const review = () =>
    s.call('chat:review-connector-draft', {
      chatId: id,
      version: s.chat(id).connectorDraft.version,
    });
  assert.equal((await review()).ok, true);
  await until(() => s.chat(id).status === 'idle');
  assert.equal((await review()).ok, true);
  await until(() => s.chat(id).status === 'idle');
  const follow = s.chat(id).messages.filter((m) => m.auto === true);
  assert.equal(follow.length, 1);
  assert.match(
    follow[0].text,
    /^Approved refund_charge verified \(receipt act_9f2c\)/,
  );
  assert.doesNotMatch(follow[0].text, /Chosen:/);
});

test('an unverified draft card keeps the follow-up pending', async (t) => {
  const s = setup(t);
  const id = await s.run();
  // The carry-out turn saves its own draft.
  s.work = { connectorDraft: { ...structuredClone(DRAFT), version: 0 } };
  assert.equal((await s.confirm(id, 'ask')).ok, true);
  await until(() => s.chat(id).status === 'idle');
  const review = () =>
    s.call('chat:review-connector-draft', {
      chatId: id,
      version: s.chat(id).connectorDraft.version,
    });
  s.receipt = receipt('unknown');
  await review();
  assert.equal(s.chat(id).messages.filter((m) => m.auto === true).length, 0);
  s.receipt = receipt('verified');
  await review();
  await until(() => s.chat(id).status === 'idle');
  assert.equal(s.chat(id).messages.filter((m) => m.auto === true).length, 1);
});

test('a draft from before the click does not claim the chosen option', async (t) => {
  const s = setup(t);
  const id = await s.run();
  assert.equal((await s.confirm(id, 'ask')).ok, true);
  await until(() => s.chat(id).status === 'idle');
  s.receipt = receipt('verified');
  await s.call('chat:review-connector-draft', { chatId: id, version: 1 });
  await until(() => s.chat(id).status === 'idle');
  const follow = s.chat(id).messages.filter((m) => m.auto === true);
  assert.deepEqual(follow, [
    { role: 'user', auto: true, text: GENERIC_FOLLOW_UP },
  ]);
});

test('carryOut that proposes a new decision leaves no notice', async (t) => {
  const s = setup(t);
  const id = s.chats.send({ text: 'Hi' });
  await until(() => s.chat(id).status === 'idle');
  s.work = {
    decision: {
      ...structuredClone(DECISION),
      id: '1d0f8c1e-3b2a-4c5d-9e6f-0a1b2c3d4e5f',
    },
  };
  s.chats.carryOut(id, 'Carry out X');
  await until(() => s.chat(id).status === 'idle');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.chat(id).notice, undefined);
});

test('a sent customer reply continues to the case', async (t) => {
  const s = setup(t);
  const id = s.chats.send({ text: 'Hi' });
  await until(() => s.chat(id).status === 'idle');
  verifiedWrites.listener(id, {
    id: 'act_r1',
    operation: 'reply_to_ticket',
    status: 'verified',
  });
  await until(() => s.chat(id).status === 'idle');
  const follow = s.chat(id).messages.filter((m) => m.auto === true);
  assert.deepEqual(follow, [
    {
      role: 'user',
      auto: true,
      text: 'Approved reply_to_ticket verified (receipt act_r1). Continue: record on the case that the customer reply was sent, then propose Ready to confirm or say what is still open.',
    },
  ]);
});
