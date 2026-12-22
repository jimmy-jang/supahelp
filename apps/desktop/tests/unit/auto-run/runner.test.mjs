import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { checkedDecision } from '@supahelp/contracts/auto-run';
import { RunQueue } from '../../../src/main/features/auto-run/queue.ts';
import {
  CHECK_EVERY,
  RUN_LIMIT,
  Runner,
  isUsageLimit,
  runPrompt,
} from '../../../src/main/features/auto-run/runner.ts';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import {
  ChatService,
  publicChatError,
} from '../../../src/main/features/chat/service.ts';
import {
  ConnectionActions,
  readOnlyChats,
} from '../../../src/main/features/connections/actions.ts';
import {
  caseEnvironment,
  caseOperation,
} from '../../support/case-environment.mjs';

const HANDOFF = {
  found: ['Two charges on the same day'],
  notDone: ['Did not refund'],
  next: 'Refund one charge',
  draftReply: 'Hi, we are refunding one charge.',
};
const FOREVER = '2999-01-01T00:00:00.000Z';
const DECISION = {
  id: '0b6f3a52-6f7e-4c1a-9d1e-2f3a4b5c6d7e',
  requestType: 'billing',
  conclusion: 'The customer was charged twice for one order',
  confidence: 'high',
  evidence: ['Two charges of $149 on the same day'],
  notChecked: [],
  options: [
    {
      id: 'refund',
      label: 'Refund one charge',
      reason: 'The second charge is a duplicate',
      recommended: true,
    },
    { id: 'wait', label: 'Ask the customer', reason: 'Confirm first' },
  ],
};

async function until(check, what = 'condition') {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error(`timed out waiting for ${what}`);
}

// A controlled provider: each reply waits until the test ends it.
function setup(t, store = new CaseStore(':memory:')) {
  const { environment, switchContext } = caseEnvironment();
  const s = {
    replies: [],
    notes: [],
    timers: [],
    signedOut: false,
    model: async () => ({ provider: 'claude', model: 'sonnet' }),
    efforts: async () => undefined,
    clock: Date.parse('2026-11-28T10:00:00Z'),
    zd: { state: 'connected', site: 'https://acme.zendesk.com' },
    ticket: 'open',
    commented: false,
    slack: { state: 'connected' },
    thread: { messages: [{ ts: '1764324000.000100', user: 'UCUSTOMER1' }] },
    sources: [
      { kind: 'zendesk-view', site: 'acme', id: 7, name: 'Billing' },
      { kind: 'slack-channel', team: 'T0TEAM1', id: 'C0CHAN1', name: 'help' },
    ],
    switchContext,
  };
  s.cases = new CaseService(store, () => {}, environment);
  s.op = () => caseOperation(environment.context());
  s.setTimer = (run, ms) => {
    const timer = { run, ms, live: true };
    s.timers.push(timer);
    return () => (timer.live = false);
  };
  // Runs the live timers set for `ms`.
  s.fire = (ms) => {
    const due = s.timers.filter((timer) => timer.live && timer.ms === ms);
    for (const timer of due) timer.live = false;
    for (const timer of due) timer.run();
  };
  s.chats = new ChatService(
    {
      open(options, chatId, run) {
        return {
          provider: options.selection?.provider ?? 'claude',
          close() {},
          async *reply(text, signal) {
            const reply = { chatId, run, text, signal, options };
            s.replies.push(reply);
            const outcome = await new Promise((resolve) => {
              reply.end = resolve;
              if (!s.ignoreAbort)
                signal.addEventListener('abort', () => resolve({}), {
                  once: true,
                });
            });
            if (signal.aborted) return;
            for (const [server, tool] of outcome.steps ?? [])
              yield { type: 'step', server, tool };
            if (outcome.handoff)
              await run.handOff(outcome.handoff, outcome.title);
            if (outcome.second) await run.handOff(outcome.second);
            if (outcome.error) throw Error(outcome.error);
            yield { type: 'text', text: 'Done.' };
          },
        };
      },
      linkCase: (chatId, caseId) => s.cases.linkChat(caseId, chatId, s.op()),
      caseForChat: (chatId) => s.cases.caseForChat(chatId),
    },
    () => {},
  );
  s.runner = new Runner({
    cases: s.cases,
    chats: s.chats,
    zendesk: {
      snapshot: () => ({ ...s.zd }),
      ticketState: async () => (s.ticketState ? s.ticketState() : s.ticket),
      customerCommentedSince: async () => {
        if (s.commented === 'fail') throw Error('fetch failed');
        if (typeof s.commented === 'function') return s.commented();
        return s.commented;
      },
    },
    connections: {
      snapshot: () => ({
        connections: [{ id: 'slack', state: s.slack.state }],
      }),
      slackSource: () =>
        s.slack.state === 'connected'
          ? { team: 'T0TEAM1', user: 'U0SELF1', channels: ['C0CHAN1'] }
          : undefined,
      readForIntake: async (id, name, args) => {
        assert.equal(id, 'slack');
        assert.equal(name, 'read_thread');
        if (s.thread === 'gone') throw Error('Slack message not found.');
        s.threadArgs = args;
        return {
          content: [{ type: 'text', text: JSON.stringify(s.thread) }],
        };
      },
    },
    settings: {
      get: () => ({
        model: { provider: 'claude', model: 'sonnet' },
        sources: s.sources,
        version: 1,
      }),
    },
    available: () => s.available !== false,
    model: () => {
      s.modelCalls = (s.modelCalls ?? 0) + 1;
      return s.model();
    },
    signedOut: async () => s.signedOut,
    efforts: (selection) => s.efforts(selection),
    decision: (chatId) => s.chats.decision(chatId),
    op: () => s.queue.operation(),
    now: () => s.clock,
    device: 'Test Mac',
    setTimer: s.setTimer,
  });
  // The queue's 5 s re-check of waiting cases, once it is set.
  s.retry = async () => {
    await until(
      () => s.timers.some((timer) => timer.live && timer.ms === 5_000),
      'the re-check timer',
    );
    s.fire(5_000);
  };
  // The run's own model lookup (the case is running by then) waits for
  // `release`; the queue's start check before it does not.
  s.holdModel = () => {
    const held = [];
    s.model = () =>
      s.cases.store.cases().some((c) => c.status === 'running')
        ? new Promise((resolve) => held.push(resolve))
        : Promise.resolve({ provider: 'claude', model: 'sonnet' });
    return () =>
      held
        .splice(0)
        .forEach((resolve) => resolve({ provider: 'claude', model: 'sonnet' }));
  };
  s.newQueue = () =>
    new RunQueue({
      cases: s.cases,
      runOne: (caseId, signal) => s.runner.runOne(caseId, signal),
      missing: (caseId, op) => s.runner.missing(caseId, op),
      context: () => environment.context(),
      // The run's context; its account is what the notes compare.
      notify: (caseId, text, context) =>
        s.notes.push({ caseId, text, accountId: context.accountId }),
      setTimer: s.setTimer,
    });
  s.queue = s.newQueue();
  // As bootstrap wires it.
  s.cases.runLive = (caseId) => s.queue.holds(caseId);
  let number = 48200;
  s.add = async (requestKey = `zd:acme:${++number}`) =>
    (
      await s.cases.intake(
        {
          requestKey,
          title: `Charged twice ${number}`,
          ticket: `ZD #${number}`,
          text: 'I was charged twice for pat@example.com.',
          receivedAt: '2026-11-27T09:00:00Z',
        },
        s.op(),
      )
    ).caseId;
  // A person clicks Run.
  s.run = (caseId) => {
    s.cases.run(caseId, s.op());
    s.queue.enqueue(caseId);
  };
  s.read = (caseId) => s.cases.read(caseId, s.op());
  s.status = (caseId) => s.read(caseId).status;
  s.replyFor = (caseId) =>
    s.replies.find((reply) => s.cases.caseForChat(reply.chatId) === caseId);
  s.kinds = () => s.cases.store.events('', FOREVER).map((e) => e.kind);
  t.after(async () => {
    // A run stuck in a model lookup ends at close()'s 5 s bound.
    const closing = s.queue.close();
    s.fire(5_000);
    await closing;
    await s.chats.close();
    s.cases.close();
  });
  return s;
}
const started = (s, n) => until(() => s.replies.length === n, `${n} runs`);

test('a 4th run waits until a slot frees', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const ids = [await s.add(), await s.add(), await s.add(), await s.add()];
  ids.forEach(s.run);
  await started(s, 3);
  assert.deepEqual(ids.map(s.status), [
    'running',
    'running',
    'running',
    'queued',
  ]);
  s.replyFor(ids[0]).end({ handoff: HANDOFF });
  await until(() => s.status(ids[0]) === 'handoff');
  await started(s, 4);
  assert.equal(s.status(ids[3]), 'running');
  assert.deepEqual(s.read(ids[0]).handoff, HANDOFF);
  assert.deepEqual(s.notes, [
    {
      caseId: ids[0],
      text: `${s.read(ids[0]).title} is handed off`,
      accountId: null,
    },
  ]);
});

test('a hand-off renames the source case and preserves a title edited mid-run', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const ids = [await s.add(), await s.add()];
  ids.forEach(s.run);
  await started(s, 2);
  const original = s.read(ids[0]);
  await s.cases.rename(ids[1], 'My case title', s.read(ids[1]).title, s.op());
  for (const id of ids)
    s.replyFor(id).end({
      handoff: HANDOFF,
      title: 'Duplicate charge for customer@example.com',
    });
  await until(() => ids.every((id) => s.status(id) === 'handoff'));
  assert.equal(
    s.read(ids[0]).title,
    'Duplicate charge for customer@example.com',
  );
  assert.equal(s.read(ids[0]).ticket, original.ticket);
  assert.equal(s.read(ids[0]).requestKey, original.requestKey);
  assert.equal(s.read(ids[1]).title, 'My case title');
});

test('a write tool is denied and never runs', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  const reply = s.replies[0];
  assert.ok(readOnlyChats.has(reply.chatId));
  const actions = new ConnectionActions(
    'Fixture',
    () => [],
    async () => {},
    () => {},
  );
  let executed = false;
  const result = await actions.run(
    reply.chatId,
    { name: 'reply_to_ticket', inputSchema: { type: 'object' } },
    {},
    () => {},
    async () => {
      executed = true;
      return { content: [] };
    },
  );
  assert.equal(result.isError, true);
  assert.equal(executed, false);
  // Only the selection reaches the provider: no project, no confirmation.
  assert.deepEqual(reply.options, {
    selection: { provider: 'claude', model: 'sonnet' },
  });
  reply.end({ handoff: HANDOFF });
  await until(() => s.status(id) === 'handoff');
});

test('the time limit hands off with time-limit', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  await s.cases.edit(
    id,
    undefined,
    {
      section: 'findings',
      kind: 'item',
      text: 'Charged on 2 cards',
      pill: 'Guess',
    },
    s.op(),
  );
  s.fire(RUN_LIMIT);
  await until(() => s.status(id) === 'handoff');
  const { handoff } = s.read(id);
  assert.equal(handoff.stoppedReason, 'time-limit');
  assert.deepEqual(handoff.found, ['Charged on 2 cards']);
  assert.equal(s.replies[0].signal.aborted, true);
});

test('a turn without hand_off still hands off', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  await s.cases.edit(
    id,
    undefined,
    {
      section: 'findings',
      kind: 'item',
      text: 'Refund failed once',
      pill: 'Guess',
    },
    s.op(),
  );
  s.replies[0].end({ steps: [['zendesk', 'get_ticket']] });
  await until(() => s.status(id) === 'handoff');
  const c = s.read(id);
  assert.equal(c.handoff.stoppedReason, 'no-detail');
  assert.deepEqual(c.handoff.found, ['Refund failed once']);
  assert.deepEqual(c.runLog, [
    { tool: 'zendesk/get_ticket', at: c.runLog[0].at, device: 'Test Mac' },
  ]);
  assert.deepEqual(s.kinds(), ['received', 'run', 'handed_off']);
});

test('a time limit hands off even if the provider ignores cancellation', async (t) => {
  const s = setup(t);
  s.ignoreAbort = true;
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  const reply = s.replies[0];
  try {
    s.fire(RUN_LIMIT);
    await until(() => s.status(id) === 'handoff');
    assert.equal(s.read(id).handoff.stoppedReason, 'time-limit');
    assert.equal(reply.signal.aborted, true);
    assert.equal(s.chats.snapshot().chats[0].status, 'idle');
  } finally {
    reply.end({});
  }
});

test('a usage limit hands off active runs and pauses waiting cases', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const ids = [];
  for (let i = 0; i < 8; i++) ids.push(await s.add());
  ids.forEach(s.run);
  await started(s, 3);
  s.replyFor(ids[1]).end({ error: 'claude-limit' });
  await until(() =>
    ids.every((id, i) => s.status(id) === (i < 3 ? 'handoff' : 'resume')),
  );
  assert.equal(s.replies.length, 3);
  for (const id of ids.slice(0, 3))
    assert.match(s.read(id).handoff.stoppedDetail, /usage limit/);
  for (const id of ids.slice(3)) assert.equal(s.read(id).handoff, undefined);
  assert.deepEqual(s.notes, [
    {
      caseId: ids[1],
      text: "Autopilot paused at the provider's usage limit",
      accountId: null,
    },
  ]);
  assert.equal(s.kinds().filter((kind) => kind === 'handed_off').length, 3);
  // Nothing retries on its own.
  s.fire(5_000);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.replies.length, 3);
});

test('resume queues again', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.cases.run(id, s.op());
  await s.cases.setRunStatus(id, 'resume', s.op());
  await assert.rejects(s.queue.resume(await s.add(), s.op()), /case-changed/);
  await s.queue.resume(id, s.op());
  await started(s, 1);
  assert.equal(s.status(id), 'running');
  await assert.rejects(s.queue.resume(id, s.op()), /case-changed/);
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(id) === 'handoff');
});

test('quit during a run hands the case off', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  await s.queue.close();
  assert.equal(s.status(id), 'handoff');
  assert.equal(s.replies[0].signal.aborted, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.status(id), 'handoff');
  assert.match(s.read(id).handoff.stoppedDetail, /Supahelp closed/);
  assert.deepEqual(s.notes, []);
});

test('restart hands off interrupted runs and starts waiting cases', async (t) => {
  const s = setup(t);
  const [first, second] = [await s.add(), await s.add()];
  // Run is clicked on the newer case first.
  s.cases.run(second, s.op());
  s.cases.run(first, s.op());
  // As left by a crash: running with no live run.
  await s.cases.setRunStatus(second, 'running', s.op());
  s.signedOut = true;
  // Run order, not status order.
  assert.deepEqual(await s.cases.runCases(s.op()), [second, first]);
  await s.queue.recover();
  assert.equal(s.status(second), 'handoff');
  assert.equal(s.status(first), 'queued');
  assert.equal(s.replies.length, 0);
  // Only the waiting case starts once the sign-in is back.
  s.signedOut = false;
  await s.retry();
  await started(s, 1);
  assert.equal(s.status(first), 'running');
  assert.equal(s.status(second), 'handoff');
});

// A database file as a crash leaves it: one case Investigating with nothing
// running it, one queued behind it. Nothing has prepared the store that opens it.
async function crashed(t, currentFile = 'cases.db') {
  const dir = mkdtempSync(join(tmpdir(), 'auto-run-restart-'));
  const file = join(dir, 'cases.db');
  const { environment } = caseEnvironment();
  const cases = new CaseService(new CaseStore(file), () => {}, environment);
  const op = caseOperation(environment.context());
  const add = async (n) =>
    (
      await cases.intake(
        {
          requestKey: `zd:acme:${n}`,
          title: `Charged twice ${n}`,
          ticket: `ZD #${n}`,
          text: 'I was charged twice.',
          receivedAt: '2026-11-27T09:00:00Z',
        },
        op,
      )
    ).caseId;
  try {
    const [running, queued] = [await add(1), await add(2)];
    cases.run(running, op);
    cases.run(queued, op);
    await cases.setRunStatus(running, 'running', op);
    cases.close();
    const fixture = setup(t, new CaseStore(join(dir, currentFile)));
    return { fixture, file, running, queued };
  } finally {
    cases.close();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
  }
}
const ranInOrder = (s, ids) =>
  assert.deepEqual(
    s.replies.map((reply) => s.cases.caseForChat(reply.chatId)),
    ids,
  );

test('launch recovers an unprepared database without rerunning the interrupted case', async (t) => {
  const { fixture: s, running, queued } = await crashed(t);
  assert.equal(s.cases.store.ready, false);
  await s.queue.recover();
  await started(s, 1);
  ranInOrder(s, [queued]);
  assert.equal(s.status(running), 'handoff');
  assert.equal(s.status(queued), 'running');
});

test('an account switch recovers the next unprepared database', async (t) => {
  const { fixture: s, file, running, queued } = await crashed(t, 'other.db');
  await s.queue.recover();
  // As bootstrap's invalidate: close the queue, switch, activate, recover.
  await s.queue.close();
  s.switchContext();
  await s.cases.activate(file);
  assert.equal(s.cases.store.ready, false);
  await s.queue.recover();
  await started(s, 1);
  ranInOrder(s, [queued]);
  assert.equal(s.status(running), 'handoff');
});

test('without Autopilot, recovery starts nothing and leaves the cases to a person', async (t) => {
  const { fixture: s, running, queued } = await crashed(t);
  s.available = false;
  await s.queue.recover();
  assert.equal(s.status(running), 'handoff');
  assert.equal(s.status(queued), 'queued');
  await s.retry();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.replies.length, 0);
  for (const id of [running, queued])
    assert.deepEqual(s.cases.setStatus(id, 'inv', s.op()), {
      status: 'inv',
      pendingSync: false,
    });
});

test('recovery does not migrate a database from before Autopilot', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-run-restart-'));
  const file = join(dir, 'cases.db');
  const s = setup(t, new CaseStore(file));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await s.queue.recover();
  assert.equal(s.cases.store.ready, true);
  assert.deepEqual(await s.cases.runCases(s.op()), []);
  const db = new DatabaseSync(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
  db.close();
});

test('recovering again keeps the live runs', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  // Launch recovers after a sign-in switch and again after the first refresh.
  await s.queue.recover();
  assert.equal(s.status(id), 'running');
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(id) === 'handoff');
  assert.equal(s.notes.length, 1);
  assert.equal(s.replies.length, 1);
});

test('closed zendesk ticket hands off without running the model', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  s.ticket = 'closed';
  const id = await s.add();
  s.run(id);
  await until(() => s.status(id) === 'handoff');
  const { handoff } = s.read(id);
  assert.equal(handoff.stoppedReason, 'closed');
  assert.equal(handoff.stoppedDetail, 'Closed in Zendesk');
  assert.equal(s.replies.length, 0);
  assert.equal(s.read(id).chatIds.length, 0);
});

test('deleted slack message hands off with "Message deleted in Slack"', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  s.thread = 'gone';
  const id = await s.add('sl:T0TEAM1:C0CHAN1:1764324000.000100');
  s.run(id);
  await until(() => s.status(id) === 'handoff');
  const { handoff } = s.read(id);
  assert.equal(handoff.stoppedReason, 'closed');
  assert.equal(handoff.stoppedDetail, 'Message deleted in Slack');
  assert.equal(s.replies.length, 0);
});

test('connection removed mid-run hands off with stopped; queued cases stay queued', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const ids = [await s.add(), await s.add(), await s.add(), await s.add()];
  ids.forEach(s.run);
  await started(s, 3);
  s.zd.state = 'disconnected';
  s.fire(CHECK_EVERY);
  await until(
    () => ids.slice(0, 3).every((id) => s.status(id) === 'handoff'),
    'hand-offs',
  );
  for (const id of ids.slice(0, 3)) {
    const { handoff } = s.read(id);
    assert.equal(handoff.stoppedReason, 'stopped');
    assert.equal(handoff.stoppedDetail, 'Zendesk connection removed');
  }
  await s.retry();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.status(ids[3]), 'queued');
  assert.equal(s.replies.length, 3);
  // Back again: the queued case starts.
  s.zd.state = 'connected';
  await s.retry();
  await started(s, 4);
  assert.equal(s.status(ids[3]), 'running');
});

test('an unrelated change does not stop a run', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  // Reconnecting, another source removed, chat tools refreshed.
  s.zd.state = 'connecting';
  s.sources = s.sources.filter((source) => source.kind === 'zendesk-view');
  s.chats.refreshTools();
  s.fire(CHECK_EVERY);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.status(id), 'running');
  assert.equal(s.replies[0].signal.aborted, false);
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(id) === 'handoff');
});

test('a model sign-out mid-run hands off naming it', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  s.signedOut = true;
  s.fire(CHECK_EVERY);
  await until(() => s.status(id) === 'handoff');
  assert.equal(s.read(id).handoff.stoppedDetail, 'Claude sign-in removed');
});

test('only the first hand_off counts and a customer reply is named', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  s.commented = true;
  s.replies[0].end({ handoff: HANDOFF, second: { ...HANDOFF, next: 'x' } });
  await until(() => s.status(id) === 'handoff');
  const { handoff } = s.read(id);
  assert.equal(handoff.next, HANDOFF.next);
  assert.deepEqual(handoff.found, [
    'The customer commented in Zendesk during the run. Read it before replying.',
    ...HANDOFF.found,
  ]);
});

test('a failed re-read keeps the hand-off; slack replies by the customer are named', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  s.commented = 'fail';
  const zd = await s.add();
  s.run(zd);
  await started(s, 1);
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(zd) === 'handoff');
  assert.deepEqual(s.read(zd).handoff, HANDOFF);

  const sl = await s.add('sl:T0TEAM1:C0CHAN1:1764324000.000100');
  s.run(sl);
  await started(s, 2);
  s.thread.messages.push(
    { ts: '1764324000.000200', user: 'U0SELF1' },
    { ts: (s.clock / 1000 + 60).toFixed(6), user: 'UCUSTOMER1' },
  );
  s.replies[1].end({ handoff: HANDOFF });
  await until(() => s.status(sl) === 'handoff');
  assert.match(s.read(sl).handoff.found[0], /replied in Slack/);
  assert.match(
    s.replies[1].text,
    /Slack message 1764324000\.000100 in channel C0CHAN1/,
  );
});

test('a provider failure hands off with provider-error', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  s.replies[0].end({ error: 'codex-failure' });
  await until(() => s.status(id) === 'handoff');
  assert.equal(s.read(id).handoff.stoppedReason, 'provider-error');
});

test('a stalled reply check cannot hold up a completed handoff', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  let checking = false;
  s.commented = () => {
    checking = true;
    return new Promise(() => {});
  };
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => checking);
  s.fire(15_000);
  await until(() => s.status(id) === 'handoff');
  assert.deepEqual(s.read(id).handoff, HANDOFF);
});

test('switching workspaces during a source read hands off the starting case', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  let reading = false;
  s.ticketState = () => {
    reading = true;
    return new Promise(() => {});
  };
  const id = await s.add();
  s.run(id);
  await until(() => reading);
  assert.equal(s.status(id), 'queued');
  s.switchContext();
  await s.queue.close('Workspace switched during the run');
  const record = s.cases.store.case(id);
  assert.equal(record.status, 'handoff');
  assert.equal(
    record.handoff.stoppedDetail,
    'Workspace switched during the run',
  );
  assert.equal(record.runStartedAt, undefined);
  assert.equal(s.replies.length, 0);
});

test('stopping the chat directly hands the case off as stopped', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  s.chats.stop(s.replies[0].chatId);
  await until(() => s.status(id) === 'handoff');
  assert.equal(s.read(id).handoff.stoppedReason, 'stopped');
});

test('signing out hands the running case off; queued cases stay queued', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push(await s.add());
  ids.forEach(s.run);
  await started(s, 3);
  // The account context changes before the database does.
  s.switchContext();
  await s.queue.close('Supahelp sign-in removed');
  assert.equal(s.cases.store.case(ids[0]).status, 'handoff');
  assert.equal(
    s.cases.store.case(ids[0]).handoff.stoppedDetail,
    'Supahelp sign-in removed',
  );
  assert.equal(s.cases.store.case(ids[3]).status, 'queued');
});

test('the prompt uses the stored case, within 12000 characters', async (t) => {
  const s = setup(t);
  const id = await s.add();
  await s.cases.edit(
    id,
    undefined,
    { section: 'summary', kind: 'text', text: 'y'.repeat(3900) },
    s.op(),
  );
  for (let i = 0; i < 4; i++)
    await s.cases.edit(
      id,
      undefined,
      {
        section: 'findings',
        kind: 'item',
        text: 'z'.repeat(3900),
        pill: 'Guess',
      },
      s.op(),
    );
  const prompt = runPrompt(s.read(id), {
    kind: 'zendesk',
    subdomain: 'acme',
    ticketId: 48201,
  });
  assert.equal(prompt.length, 12000);
  assert.match(prompt, /^Charged twice 48201\n/);
  assert.match(
    prompt,
    /Follow the investigation method: call start_investigation first.*propose_decision.*hand_off once\..*caseTitle\.$/s,
  );
  assert.match(prompt, /pat@example\.com/);
});

test('run prompt asks for a decision', async (t) => {
  const s = setup(t);
  const prompt = runPrompt(s.read(await s.add()), undefined);
  for (const word of ['start_investigation', 'propose_decision', 'hand_off'])
    assert.ok(prompt.includes(word), word);
  assert.ok(prompt.length <= 12000);
  assert.match(
    prompt,
    /\n\nThis is an Autopilot: nobody will answer questions\. /,
  );
});

test('usage limits are read from codes, never from public text', () => {
  assert.equal(isUsageLimit(Error('claude-limit')), true);
  assert.equal(isUsageLimit(Error('codex-limit')), true);
  assert.equal(isUsageLimit(Error('HTTP 429 Too Many Requests')), true);
  assert.equal(isUsageLimit(Error('usage_limit_reached')), true);
  assert.equal(isUsageLimit(Error('codex-failure')), false);
  assert.equal(isUsageLimit(Error('reply-stopped')), false);
  for (const code of ['codex-failure', 'claude-limit', 'codex-limit'])
    assert.equal(isUsageLimit(Error(publicChatError(Error(code)))), false);
});

test('a person can change a queued case that no run holds', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  s.signedOut = true;
  const id = await s.add();
  s.run(id);
  await until(
    () => s.timers.some((timer) => timer.live && timer.ms === 5_000),
    'the re-check timer',
  );
  assert.deepEqual(s.cases.setStatus(id, 'inv', s.op()), {
    status: 'inv',
    pendingSync: false,
  });
  // The queue drops it: it never runs once the sign-in is back.
  s.signedOut = false;
  await s.retry();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.status(id), 'inv');
  assert.equal(s.replies.length, 0);
});

test('status changes are refused while a run holds the case', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const release = s.holdModel();
  const id = await s.add();
  s.run(id);
  await until(() => s.status(id) === 'running');
  assert.throws(() => s.cases.setStatus(id, 'inv', s.op()), /case-changed/);
  release();
  await started(s, 1);
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(id) === 'handoff');
  // Queued and being started (its ticket is read first): still refused.
  let read;
  s.ticketState = () => new Promise((resolve) => (read = resolve));
  const next = await s.add();
  s.run(next);
  await until(() => read, 'the ticket read');
  assert.equal(s.status(next), 'queued');
  assert.throws(() => s.cases.setStatus(next, 'inv', s.op()), /case-changed/);
  s.model = async () => ({ provider: 'claude', model: 'sonnet' });
  read('open');
  await started(s, 2);
});

test('a closed-before-run hand-off keeps no earlier run log', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.cases.run(id, s.op());
  // As an earlier run leaves it: a start time and a log.
  await s.cases.setRunStatus(id, 'running', s.op(), {
    log: [{ tool: 'zendesk/get_ticket', at: new Date().toISOString() }],
  });
  await s.cases.setRunStatus(id, 'resume', s.op());
  assert.ok(s.read(id).runStartedAt);
  assert.ok(s.read(id).runLog);
  s.ticket = 'closed';
  await s.queue.resume(id, s.op());
  await until(() => s.status(id) === 'handoff');
  const c = s.read(id);
  assert.equal(c.handoff.stoppedDetail, 'Closed in Zendesk');
  assert.equal(c.runLog, undefined);
  assert.equal(c.runStartedAt, undefined);
});

test('a limit notifies only when a case was moved', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  // The account context changed before the database: no write applies.
  s.switchContext();
  s.replies[0].end({ error: 'claude-limit' });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(s.notes, []);
});

test('close hands off a run during model lookup', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  s.holdModel();
  const id = await s.add();
  s.run(id);
  await until(() => s.status(id) === 'running');
  await new Promise((resolve) => setTimeout(resolve, 10));
  const closing = s.queue.close();
  await s.retry();
  await closing;
  assert.equal(s.status(id), 'handoff');
  await s.queue.recover();
  assert.equal(s.status(id), 'handoff');
});

test('the 20 minute limit counts from running, not from the model lookup', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const release = s.holdModel();
  const id = await s.add();
  s.run(id);
  await until(() => s.status(id) === 'running');
  await new Promise((resolve) => setTimeout(resolve, 10));
  s.fire(RUN_LIMIT);
  release();
  await until(() => s.status(id) === 'handoff');
  assert.equal(s.read(id).handoff.stoppedReason, 'time-limit');
  assert.equal(s.replies.length, 0);
});

test('RUN_LIMIT is 20 minutes', () => {
  assert.equal(RUN_LIMIT, 1_200_000);
});

test('runs use high effort', async (t) => {
  const s = setup(t);
  const asked = [];
  s.efforts = async (selection) => {
    asked.push(selection);
    return ['low', 'medium', 'high'];
  };
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  assert.equal(s.replies[0].options.effort, 'high');
  assert.deepEqual(asked, [{ provider: 'claude', model: 'sonnet' }]);
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(id) === 'handoff');
});

test('no effort when the model has none', async (t) => {
  const s = setup(t);
  s.efforts = async () => undefined;
  await s.queue.recover();
  const ids = [await s.add(), await s.add()];
  s.run(ids[0]);
  await started(s, 1);
  assert.equal('effort' in s.replies[0].options, false);
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(ids[0]) === 'handoff');
  // A failed lookup runs without an effort too.
  s.efforts = async () => {
    throw Error('settings failed');
  };
  s.run(ids[1]);
  await started(s, 2);
  assert.equal('effort' in s.replies[1].options, false);
  s.replies[1].end({ handoff: HANDOFF });
  await until(() => s.status(ids[1]) === 'handoff');
});

test('hand-off carries the proposed decision', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  s.chats.chatWork(s.replies[0].chatId, { decision: DECISION });
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(id) === 'handoff');
  // The local case keeps the decision.
  assert.deepEqual(s.read(id).handoff, { ...HANDOFF, decision: DECISION });
});

test('time limit keeps the proposed decision', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  s.chats.chatWork(s.replies[0].chatId, { decision: DECISION });
  s.fire(RUN_LIMIT);
  await until(() => s.status(id) === 'handoff');
  const { handoff } = s.read(id);
  assert.equal(handoff.stoppedReason, 'time-limit');
  assert.equal(handoff.decision.id, DECISION.id);
});

test('no decision keeps the legacy hand-off', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(id) === 'handoff');
  assert.deepEqual(s.read(id).handoff, HANDOFF);
  assert.equal('decision' in s.read(id).handoff, false);
});

test('a decision passed to hand_off is ignored', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  s.replies[0].end({ handoff: { ...HANDOFF, decision: DECISION } });
  await until(() => s.status(id) === 'handoff');
  assert.deepEqual(s.read(id).handoff, HANDOFF);
});

test('the stored decision preserves customer details and validates', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  const card = '4242 4242 4242 4242';
  const decision = {
    ...DECISION,
    conclusion: `pat@example.com paid twice with ${card}`,
    options: [
      { ...DECISION.options[0], reason: `Refund ${card} for pat@example.com` },
      DECISION.options[1],
    ],
  };
  s.chats.chatWork(s.replies[0].chatId, { decision });
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(id) === 'handoff');
  const stored = s.read(id).handoff.decision;
  assert.equal(stored.conclusion, decision.conclusion);
  assert.equal(stored.options[0].reason, decision.options[0].reason);
  assert.deepEqual(checkedDecision(stored), stored);
  assert.equal(stored.id, DECISION.id);
  assert.deepEqual(stored.options[1], DECISION.options[1]);
});

test('stop and provider-error hand-offs keep the proposed decision', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const ids = [await s.add(), await s.add()];
  ids.forEach(s.run);
  await started(s, 2);
  for (const reply of s.replies)
    s.chats.chatWork(reply.chatId, { decision: DECISION });
  s.chats.stop(s.replyFor(ids[0]).chatId);
  s.replyFor(ids[1]).end({ error: 'codex-failure' });
  await until(() => ids.every((id) => s.status(id) === 'handoff'));
  assert.equal(s.read(ids[0]).handoff.stoppedReason, 'stopped');
  assert.equal(s.read(ids[1]).handoff.stoppedReason, 'provider-error');
  for (const id of ids) assert.deepEqual(s.read(id).handoff.decision, DECISION);
});

test('a decision that fails its check is dropped, not the hand-off', async (t) => {
  const s = setup(t);
  await s.queue.recover();
  const id = await s.add();
  s.run(id);
  await started(s, 1);
  s.chats.chatWork(s.replies[0].chatId, {
    decision: { ...DECISION, options: [DECISION.options[0]] },
  });
  s.replies[0].end({ handoff: HANDOFF });
  await until(() => s.status(id) === 'handoff');
  assert.deepEqual(s.read(id).handoff, HANDOFF);
});
