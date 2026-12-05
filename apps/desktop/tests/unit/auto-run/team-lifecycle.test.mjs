import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMAIL_SHAPED } from '@supahelp/contracts/auto-run';
import {
  RunQueue,
  SIGN_OUT_WAIT,
} from '../../../src/main/features/auto-run/queue.ts';
import {
  Runner,
  USAGE_LIMIT_DETAIL,
} from '../../../src/main/features/auto-run/runner.ts';
import { AccountService } from '../../../src/main/features/accounts/service.ts';
import { caseAgent } from '../../../src/main/features/cases/agent.ts';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import {
  autoRunScope,
  NotificationDelivery,
} from '../../../src/main/features/notifications/service.ts';
import { TeamDocuments } from '../../../src/main/features/sync/documents.ts';
import { SyncService } from '../../../src/main/features/sync/service.ts';
import { TeamStore } from '../../../src/main/platform/team-store.ts';
import { encryption } from '../../support/case-environment.mjs';

// The run lifecycle of team cases: a real SyncService, outbox and projection
// on an encrypted cache in a temp folder, against a fake server that mirrors
// services/api sync/service.ts for run, dismiss, run-status and case-status.
const day = 86_400_000;
const ORG = '22222222-2222-2222-2222-222222222222';
const WORKSPACE = '33333333-3333-3333-3333-333333333333';
const OTHER = '55555555-5555-5555-5555-555555555555';
const VIEW = { kind: 'zendesk-view', site: 'acme', id: 7, name: 'Billing' };
const model = { provider: 'claude', model: 'opus' };
const apiError = (status, code) => Object.assign(Error(code), { status, code });
const tick = () => new Promise((resolve) => setImmediate(resolve));
const caseId = (n) => `0000000${n}-0000-0000-0000-000000000000`;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const RUN_STEPS = {
  queued: ['running', 'handoff', 'resume'],
  running: ['handoff', 'resume', 'queued'],
  resume: ['queued'],
};
const OWNER_CHANGED = {
  found: [],
  notDone: [],
  next: 'Continue the investigation in the case chat.',
  stoppedReason: 'stopped',
  stoppedDetail: 'The owner changed',
};

async function until(check, what = 'condition') {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await tick();
  }
  throw Error(`timed out waiting for ${what}`);
}

// Syncs until the outbox is empty (a pass may have started while offline).
const drained = (m) =>
  until(async () => {
    await m.sync.sync();
    return !m.outbox().length;
  }, 'an empty outbox');

function server() {
  const s = { records: new Map(), versions: new Map(), sequence: 0, calls: [] };
  s.bump = (id) => {
    s.versions.set(id, (s.versions.get(id) ?? 0) + 1);
    s.sequence++;
  };
  s.add = (id, over = {}) => {
    s.records.set(id, {
      id,
      workspaceId: WORKSPACE,
      number: s.records.size + 1,
      title: `Case ${id.slice(7, 8)}`,
      status: 'new',
      fromSource: true,
      ownerId: null,
      ownerRevision: 0,
      requestKey: 'zd:acme:5',
      ticket: '',
      customer: { name: '', confirmed: false },
      entries: [],
      changes: [],
      chatIds: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...over,
    });
    s.bump(id);
  };
  // Another person takes the case over (T3): a run in flight stops.
  s.reassign = (id, accountId, ownerName = 'Cy Other') => {
    const r = s.records.get(id);
    Object.assign(r, {
      ownerId: accountId,
      ownerName,
      ownerRevision: r.ownerRevision + 1,
      status: 'handoff',
      handoff: OWNER_CHANGED,
    });
    delete r.runDevice;
    s.bump(id);
  };
  s.apply = (mac, op) => {
    const r = s.records.get(op.documentId);
    if (!r) throw apiError(404, 'sync-deleted');
    const me = mac.lease.accountId;
    if (op.type === 'run' || op.type === 'dismiss') {
      if (
        !r.fromSource ||
        r.status !== 'new' ||
        r.ownerId !== null ||
        r.ownerRevision !== op.ownerRevision
      )
        throw apiError(409, 'case-taken');
      Object.assign(r, {
        ownerId: me,
        ownerName: mac.name,
        ownerRevision: r.ownerRevision + 1,
        status: op.type === 'run' ? 'queued' : 'dismissed',
      });
      if (op.type === 'run') r.runDevice = op.device;
    } else if (op.type === 'run-status') {
      if (!op.device?.id) throw apiError(400, 'invalid-input');
      if (
        op.handoff &&
        [...op.handoff.found, op.handoff.next, op.handoff.stoppedDetail].some(
          (text) => text && EMAIL.test(text),
        )
      )
        throw apiError(400, 'invalid-input');
      const moving = r.status === 'resume' && op.status === 'queued';
      if (
        r.ownerId !== me ||
        r.status !== op.expectedStatus ||
        r.ownerRevision !== op.ownerRevision ||
        !RUN_STEPS[r.status]?.includes(op.status) ||
        (!moving && r.runDevice?.id !== op.device.id)
      )
        throw apiError(409, 'case-changed');
      r.status = op.status;
      if (moving) r.runDevice = op.device;
      if (op.status === 'running') {
        r.runStartedAt = new Date().toISOString();
        delete r.handoff;
        delete r.runLog;
      }
      if (op.handoff) {
        r.handoff = op.handoff;
        if (op.runLog) r.runLog = op.runLog;
      }
    } else if (op.type === 'title') {
      if (op.base !== s.versions.get(op.documentId))
        throw apiError(409, 'case-changed');
      r.title = op.title;
    } else if (op.type === 'case-status') {
      if (r.ownerId !== me) throw apiError(403, 'case-status-owner');
      if (
        ['done', 'running', 'dismissed'].includes(r.status) ||
        r.status !== op.expectedStatus ||
        r.ownerRevision !== op.ownerRevision
      )
        throw apiError(409, 'case-changed');
      if (RUN_STEPS[r.status] || r.status === 'handoff') delete r.runDevice;
      r.status = op.status;
    } else if (op.type === 'create-case') {
      s.add(op.documentId, {
        title: op.title,
        fromSource: false,
        ownerId: me,
        ownerName: mac.name,
        ticket: op.ticket ?? '',
        ...(op.requestKey ? { requestKey: op.requestKey } : {}),
      });
      return { id: op.id, version: 1, sequence: s.sequence };
    } else if (op.type === 'entry') {
      // T20: a run's note carries the owner revision the run started with.
      if (
        op.ownerRevision !== undefined &&
        op.ownerRevision !== r.ownerRevision
      )
        throw apiError(409, 'case-changed');
      r.entries = r.entries.filter((e) => e.id !== op.entryId);
      if (op.value)
        r.entries.push({
          ...op.value,
          id: op.entryId,
          position: r.entries.length,
          version: op.base + 1,
          authorId: me,
          updatedAt: new Date().toISOString(),
        });
    } else throw apiError(400, 'invalid-input');
    s.bump(op.documentId);
    return {
      id: op.id,
      version: s.versions.get(op.documentId),
      sequence: s.sequence,
    };
  };
  s.transport = (mac) => ({
    authorize: async () => {
      if (mac.offline) throw new TypeError('fetch failed');
      return mac.lease;
    },
    page: async (workspace, after) => {
      if (mac.offline) throw new TypeError('fetch failed');
      await mac.pageGate();
      return {
        lease: mac.lease,
        sequence: s.sequence,
        after,
        done: true,
        documents: [...s.records.values()]
          .filter((r) => r.workspaceId === workspace)
          .map((record) => ({
            id: record.id,
            kind: 'case',
            generation: 1,
            version: s.versions.get(record.id),
            record: structuredClone(record),
          })),
        deleted: [],
        quarantined: [],
      };
    },
    operation: async (workspace, op) => {
      if (mac.offline) throw new TypeError('fetch failed');
      s.calls.push({ mac: mac.name, op: structuredClone(op) });
      await mac.operationGate(op);
      const refused = mac.refuse(op);
      if (refused) throw refused;
      const receipt = s.apply(mac, op);
      await mac.replyGate(op);
      if (mac.lose(op)) throw new TypeError('fetch failed');
      return receipt;
    },
  });
  s.ops = (type, status) =>
    s.calls
      .map(({ op }) => op)
      .filter((op) => op.type === type && (!status || op.status === status));
  return s;
}

// One Mac (one install) signed in to the team workspace.
async function mac(
  t,
  api,
  {
    id = '1',
    person = id,
    name = `Person ${id}`,
    device = `device-${id}`,
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'team-run-'));
  const now = Date.now();
  const accountId = `${person.repeat(8)}-1111-1111-1111-111111111111`;
  const m = {
    name,
    dir,
    device: { id: device, name: `Mac ${id}` },
    offline: false,
    pageGate: async () => {},
    operationGate: async () => {},
    replyGate: async () => {},
    refuse: () => undefined,
    lose: () => false,
    timers: [],
    turns: [],
    notes: [],
    chatLinks: new Map(),
  };
  m.lease = {
    accountId,
    organizationId: ORG,
    workspaceId: WORKSPACE,
    role: 'member',
    owner: false,
    enrollment: id.repeat(64),
    epoch: '44444444-4444-4444-4444-444444444444',
    serverTime: now,
    expiresAt: now + 10 * day,
    graceEnd: now + 40 * day,
  };
  m.context = {
    generation: 1,
    accountId,
    context: { kind: 'team', organizationId: ORG, workspaceId: WORKSPACE },
  };
  m.sync = new SyncService({
    directory: dir,
    encryption,
    transport: api.transport(m),
    changed: () => m.queue?.synced(),
  });
  const environment = {
    encryption,
    context: () => structuredClone(m.context),
    assertContext(stamp) {
      if (JSON.stringify(stamp) !== JSON.stringify(m.context))
        throw Error('case-context');
    },
    zendeskSubdomain: () => 'acme',
  };
  m.cases = new CaseService({}, () => {}, environment);
  m.cases.team = new TeamDocuments(m.sync, m.cases);
  m.cases.teamChats = {
    get: (chatId) => m.chatLinks.get(chatId),
    link: (chatId, caseId) => m.chatLinks.set(chatId, caseId),
    chats: (caseId) =>
      [...m.chatLinks].filter(([, c]) => c === caseId).map(([chat]) => chat),
  };
  m.cases.device = m.device;
  m.op = () => ({
    context: structuredClone(m.context),
    signal: m.cases.operationSignal(),
  });
  m.setTimer = (run, ms) => {
    const timer = { run, ms };
    m.timers.push(timer);
    return () => {
      m.timers = m.timers.filter((other) => other !== timer);
    };
  };
  // A run chat: `finish` calls a tool, hands off and ends the turn.
  const chats = {
    startBackground: ({ caseId, handOff, step, ownerRevision }) => {
      const chatId = `chat-${m.turns.length + 1}`;
      m.cases.linkChat(caseId, chatId, m.op());
      // The case tools a run chat really gets (models.open passes `run`).
      const agent = caseAgent(m.cases, chatId, m.op(), undefined, {
        handOff,
        ownerRevision,
      });
      let end, fail;
      const done = new Promise((resolve, reject) => {
        end = resolve;
        fail = reject;
      });
      const turn = {
        caseId,
        chatId,
        stopped: false,
        finish: async (handoff, title) => {
          step('zendesk', 'get_ticket');
          await handOff(handoff, title);
          end();
        },
        fail: (code) => fail(Error(code)),
        tools: agent.tools.map((tool) => tool.name),
        // The run writes a finding to its case, as the model would.
        note: async (text) => {
          const result = await agent.call('add_entry', {
            section: 'findings',
            kind: 'item',
            text,
            pill: 'Guess',
          });
          return { error: !!result.isError, text: result.content[0].text };
        },
      };
      turn.stop = () => {
        turn.stopped = true;
        fail(Error('reply-stopped'));
      };
      m.turns.push(turn);
      return { id: chatId, done };
    },
    stop: (chatId) => m.turns.find((turn) => turn.chatId === chatId)?.stop(),
  };
  m.runner = new Runner({
    cases: m.cases,
    chats,
    zendesk: {
      snapshot: () => ({
        state: 'connected',
        site: 'https://acme.zendesk.com',
      }),
      ticketState: async () => 'open',
      customerCommentedSince: async () => false,
    },
    connections: {
      snapshot: () => ({ connections: [] }),
      slackSource: () => undefined,
      readForIntake: async () => ({ content: [] }),
    },
    settings: { get: () => ({ model, sources: [VIEW], version: 1 }) },
    available: () => true,
    model: async () => model,
    efforts: async () => undefined,
    decision: () => undefined,
    signedOut: async () => false,
    op: () => m.queue.operation(),
    now: Date.now,
    device: m.device.name,
    setTimer: m.setTimer,
  });
  m.queue = new RunQueue({
    cases: m.cases,
    runOne: (id, signal) => m.runner.runOne(id, signal),
    missing: (id, op) => m.runner.missing(id, op),
    context: () => m.context,
    notify: (id, text, context) => m.notes.push([id, text, context]),
    setTimer: m.setTimer,
  });
  m.cases.runLive = (id) => m.queue.holds(id);
  m.open = async () => {
    await m.sync.activate(m.context);
    await m.queue.recover();
  };
  m.record = (id) => m.cases.read(id, m.op());
  m.outbox = () => m.sync.outbox(undefined);
  t.after(async () => {
    await m.queue.close().catch(() => {});
    await m.sync.deactivate();
    await rm(dir, { recursive: true, force: true });
  });
  return m;
}

const done = {
  found: ['The refund ran twice.'],
  notDone: [],
  next: 'Reply to the customer.',
};

// Run as the auto-run IPC does: the claim, then the queue.
async function run(m, id) {
  const result = await m.cases.run(id, m.op());
  if (result && 'status' in result) m.queue.enqueue(id);
  return result;
}

test('a claimed case runs once and reaches handoff on both Macs', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1', name: 'Ana Lee' });
  const b = await mac(t, api, { id: '2', name: 'Ben Ode' });
  await a.open();
  await b.open();
  assert.deepEqual(await run(a, caseId(1)), { status: 'queued' });
  await until(() => a.turns.length === 1, 'the run chat');
  assert.equal(api.records.get(caseId(1)).status, 'running');
  await a.turns[0].finish(done, 'Duplicate charge');
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the hand-off',
  );
  const record = api.records.get(caseId(1));
  assert.deepEqual(record.handoff.found, done.found);
  assert.equal(record.runLog[0].tool, 'zendesk/get_ticket');
  assert.equal(record.runLog[0].device, 'Mac 1');
  await drained(a);
  assert.equal(a.record(caseId(1)).status, 'handoff');
  await b.sync.sync();
  assert.equal(b.record(caseId(1)).status, 'handoff');
  assert.equal(b.record(caseId(1)).title, 'Duplicate charge');
  assert.deepEqual(b.record(caseId(1)).handoff.found, done.found);
  // Once: one `running`, one hand-off, one chat; nothing ran on the other Mac.
  assert.equal(api.ops('run-status', 'running').length, 1);
  assert.equal(api.ops('run-status', 'handoff').length, 1);
  assert.equal(a.turns.length, 1);
  assert.equal(b.turns.length, 0);
  // The notification belongs to that team workspace.
  assert.equal(a.notes.length, 1);
  assert.equal(a.notes[0][1], 'Duplicate charge is handed off');
  assert.equal(
    autoRunScope(a.notes[0][2]),
    `${a.lease.accountId}/team/${WORKSPACE}`,
  );
});

test('owner change during a run aborts it and drops unsynced output', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  api.reassign(caseId(1), '99999999-1111-1111-1111-111111111111');
  await a.sync.sync();
  await until(() => !a.queue.active(), 'the run to stop');
  assert.equal(a.turns[0].stopped, true);
  // A late hand-off from the stopped chat goes nowhere.
  await a.turns[0].finish(done).catch(() => {});
  await a.sync.sync();
  assert.equal(api.ops('run-status', 'handoff').length, 0);
  assert.deepEqual(a.outbox(), []);
  assert.deepEqual(api.records.get(caseId(1)).handoff, OWNER_CHANGED);
  assert.equal(a.notes.length, 0);
});

test("this Mac's own claim syncing late does not abort its run", async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  // The pull after the won claim fails: the case still shows New here.
  let pulls = 0;
  a.pageGate = async () => {
    if (pulls++ === 0) throw new TypeError('fetch failed');
  };
  assert.deepEqual(await run(a, caseId(1)), { status: 'queued' });
  assert.equal(a.record(caseId(1)).status, 'new');
  assert.equal(a.queue.active(), false);
  // The claim arrives with the next pull and the run starts from it.
  await a.sync.sync();
  await until(() => a.turns.length === 1, 'the run chat');
  // More pages of the same claim (and of its own `running`) change nothing.
  await a.sync.sync();
  await a.sync.sync();
  assert.equal(a.turns[0].stopped, false);
  await a.turns[0].finish(done);
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the hand-off',
  );
  assert.equal(api.ops('run-status', 'running').length, 1);
});

test('an offline hand-off is queued encrypted and sent later', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  a.offline = true;
  await a.turns[0].finish(done);
  await until(() => a.outbox().length === 1, 'the queued hand-off');
  const [queued] = a.outbox();
  assert.equal(queued.type, 'run-status');
  assert.equal(queued.expectedStatus, 'running');
  assert.deepEqual(queued.device, a.device);
  // Shown here at once; the server still has it running.
  assert.equal(a.record(caseId(1)).status, 'handoff');
  assert.equal(api.records.get(caseId(1)).status, 'running');
  // Kept in the encrypted team cache.
  assert.ok(a.sync.store instanceof TeamStore);
  a.offline = false;
  await a.sync.sync();
  await drained(a);
  assert.equal(api.records.get(caseId(1)).status, 'handoff');
  assert.deepEqual(api.records.get(caseId(1)).handoff.found, done.found);
});

test('a rejected hand-off is dropped silently and sync continues', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  api.add(caseId(2), {
    fromSource: false,
    ownerId: a.lease.accountId,
    status: 'inv',
  });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  a.offline = true;
  await a.turns[0].finish(done);
  await until(() => a.outbox().length === 1, 'the queued hand-off');
  // Meanwhile a person handed the case to someone else; and later work waits.
  api.reassign(caseId(1), '99999999-1111-1111-1111-111111111111');
  a.cases.setStatus(caseId(2), 'wcust', a.op());
  a.offline = false;
  await a.sync.sync();
  await drained(a);
  assert.equal(api.records.get(caseId(2)).status, 'wcust');
  assert.deepEqual(api.records.get(caseId(1)).handoff, OWNER_CHANGED);
  const status = a.sync.snapshot();
  assert.deepEqual(status.review, []);
  assert.equal(status.warning, undefined);
  assert.equal(status.state, 'synced');
});

test('a refused case-status needs review but never stalls the outbox', async (t) => {
  const api = server();
  const a = await mac(t, api, { id: '1' });
  api.add(caseId(1), {
    fromSource: false,
    ownerId: a.lease.accountId,
    status: 'inv',
  });
  api.add(caseId(2), {
    fromSource: false,
    ownerId: a.lease.accountId,
    status: 'inv',
  });
  await a.open();
  for (const [code, status, to] of [
    ['forbidden', 403, 'wcust'],
    ['case-taken', 409, 'weng'],
  ]) {
    a.refuse = (op) =>
      op.documentId === caseId(1) ? apiError(status, code) : undefined;
    a.offline = true;
    a.cases.setStatus(caseId(1), to, a.op());
    a.cases.setStatus(caseId(2), to, a.op());
    a.offline = false;
    await a.sync.sync();
    await drained(a);
    assert.equal(api.records.get(caseId(2)).status, to);
    assert.equal(api.records.get(caseId(1)).status, 'inv');
  }
  assert.equal(a.sync.snapshot().review.length, 2);
});

test('restart hands off an interrupted running case and starts waiting ones', async (t) => {
  const api = server();
  const a = await mac(t, api, { id: '1' });
  const mine = {
    ownerId: a.lease.accountId,
    ownerName: 'Person 1',
    ownerRevision: 1,
  };
  api.add(caseId(1), { ...mine, status: 'running', runDevice: a.device });
  api.add(caseId(2), {
    ...mine,
    status: 'queued',
    runDevice: a.device,
    requestKey: 'zd:acme:6',
  });
  // Queued on another install of this person, and another person's run.
  api.add(caseId(3), {
    ...mine,
    status: 'queued',
    runDevice: { id: 'device-9', name: 'Old Mac' },
    requestKey: 'zd:acme:7',
  });
  api.add(caseId(4), {
    ownerId: '99999999-1111-1111-1111-111111111111',
    ownerRevision: 1,
    status: 'running',
    runDevice: a.device,
    requestKey: 'zd:acme:8',
  });
  await a.open();
  await until(() => a.turns.length === 1, 'the waiting case to start');
  assert.equal(a.turns[0].caseId, caseId(2));
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the interrupted hand-off',
  );
  assert.equal(
    api.records.get(caseId(1)).handoff.stoppedDetail,
    'Auto run ended before Supahelp could finish the investigation.',
  );
  assert.equal(api.records.get(caseId(3)).status, 'queued');
  assert.equal(api.records.get(caseId(4)).status, 'running');
  // A second open (or sync) never hands off or starts anything again.
  await a.queue.recover();
  await a.sync.sync();
  assert.equal(a.turns.length, 1);
  assert.equal(api.ops('run-status', 'handoff').length, 1);
});

test('a quit hand-off still in the outbox is not handed off again at restart', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  a.offline = true;
  assert.equal(await a.queue.close(), true);
  await a.sync.deactivate();
  // Restart, still offline: the queued hand-off is what the case shows.
  await a.sync.activate(a.context);
  await a.queue.recover();
  assert.equal(a.record(caseId(1)).status, 'handoff');
  assert.equal(a.outbox().length, 1);
  a.offline = false;
  await a.sync.sync();
  await drained(a);
  assert.equal(
    api.records.get(caseId(1)).handoff.stoppedDetail,
    'Supahelp closed before Auto run finished.',
  );
  assert.equal(api.ops('run-status', 'handoff').length, 1);
  assert.equal(a.turns.length, 1);
});

test("a workspace switch hands off into the old workspace's outbox", async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  a.offline = true;
  // As invalidate runs it: the account context is already the next workspace.
  const old = structuredClone(a.context);
  a.context = {
    generation: old.generation + 1,
    accountId: old.accountId,
    context: { kind: 'team', organizationId: ORG, workspaceId: OTHER },
  };
  assert.equal(await a.queue.close('Workspace switched during the run'), true);
  await a.sync.activate(a.context).catch(() => {});
  await a.sync.deactivate();
  // The old workspace's encrypted cache holds the hand-off.
  const store = await TeamStore.open(
    join(a.dir, old.accountId, WORKSPACE),
    `${old.accountId}/${WORKSPACE}`,
    encryption,
  );
  const [op] = store.list('q/');
  store.close();
  assert.equal(op.type, 'run-status');
  assert.equal(op.status, 'handoff');
  assert.equal(op.handoff.stoppedDetail, 'Workspace switched during the run');
  // Back in that workspace, online: sent once.
  a.offline = false;
  a.context = { ...old, generation: old.generation + 2 };
  await a.open();
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the hand-off',
  );
  assert.equal(api.ops('run-status', 'handoff').length, 1);
  assert.equal(a.turns.length, 1);
});

test('a second Mac of the same owner never runs it', async (t) => {
  const api = server();
  api.add(caseId(1));
  const one = await mac(t, api, { id: '1', person: '1', name: 'Ana Lee' });
  const two = await mac(t, api, { id: '2', person: '1', name: 'Ana Lee' });
  await one.open();
  await two.open();
  await run(one, caseId(1));
  await until(() => one.turns.length === 1, 'the run chat');
  await two.sync.sync();
  await two.queue.recover();
  // Even an explicit enqueue does not start it there.
  two.queue.enqueue(caseId(1));
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(two.turns.length, 0);
  assert.equal(api.ops('run-status', 'running').length, 1);
  assert.equal(two.queue.active(), false);
});

test('a lost claim reply is picked up after the next sync, and runs once', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1', name: 'Ana Lee' });
  await a.open();
  let lost = false;
  a.lose = (op) => op.type === 'run' && !lost && (lost = true);
  await assert.rejects(run(a, caseId(1)), /claim-unconfirmed/);
  assert.equal(a.queue.active(), false);
  // A Dismiss click then names this person as the winner and changes nothing.
  assert.deepEqual(await a.cases.dismiss(caseId(1), a.op()), {
    takenBy: 'Ana Lee',
  });
  // Its sync showed the case queued here: the run starts.
  await until(() => a.turns.length === 1, 'the run chat');
  await a.sync.sync();
  await a.turns[0].finish(done);
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the hand-off',
  );
  assert.equal(a.turns.length, 1);
  assert.equal(api.ops('run-status', 'running').length, 1);
});

test('a running write with no answer leaves the case queued and is retried', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  // The first `running` lands on the server; its reply is lost.
  let lost = false;
  a.lose = (op) => op.status === 'running' && !lost && (lost = true);
  await run(a, caseId(1));
  await until(() => !a.queue.active() && lost, 'the unconfirmed start');
  assert.equal(a.turns.length, 0);
  assert.equal(a.record(caseId(1)).status, 'queued');
  assert.equal(api.records.get(caseId(1)).status, 'running');
  // The retry finds its own `running` on the server and carries on once.
  const retry = a.timers.filter((timer) => timer.ms === 5_000).at(-1);
  retry.run();
  await until(() => a.turns.length === 1, 'the run chat');
  assert.equal(api.ops('run-status', 'running').length, 2);
  await a.turns[0].finish(done);
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the hand-off',
  );
});

test('the usage limit hands off running cases and pauses waiting ones', async (t) => {
  const api = server();
  for (let n = 1; n <= 4; n++)
    api.add(caseId(n), { requestKey: `zd:acme:${n}` });
  const a = await mac(t, api, { id: '1' });
  await a.open();
  for (let n = 1; n <= 4; n++) await run(a, caseId(n));
  await until(() => a.turns.length === 3, 'three runs');
  a.turns[0].fail('claude-limit');
  await until(
    () =>
      [1, 2, 3].every((n) => api.records.get(caseId(n)).status === 'handoff') &&
      api.records.get(caseId(4)).status === 'resume',
    'the pause',
  );
  for (const n of [1, 2, 3])
    assert.equal(
      api.records.get(caseId(n)).handoff.stoppedDetail,
      USAGE_LIMIT_DETAIL,
    );
  assert.equal(a.turns.length, 3);
  assert.equal(
    a.notes.at(-1)[1],
    "Auto run paused at the provider's usage limit",
  );
});

test('an owner message in a handed-off team case moves it to In progress', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  const b = await mac(t, api, { id: '2' });
  await a.open();
  await b.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  await a.turns[0].finish(done);
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the hand-off',
  );
  await a.sync.sync();
  await b.sync.sync();
  // A teammate's own chat on the case does not move it.
  b.chatLinks.set('b-chat', caseId(1));
  b.cases.chatSent('b-chat');
  await b.sync.sync();
  assert.equal(api.records.get(caseId(1)).status, 'handoff');
  assert.deepEqual(b.outbox(), []);
  // The owner writing in the run chat does.
  a.cases.chatSent(a.turns[0].chatId);
  await until(() => api.records.get(caseId(1)).status === 'inv', 'In progress');
});

// The masker leaves this one: its domain has an underscore.
const REFUSED = 'svc@build_host.internal.io';

test('a team run sends nothing the server refuses as an email address', async (t) => {
  const api = server();
  api.add(caseId(1));
  api.add(caseId(2), { requestKey: 'zd:acme:6' });
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  assert.equal((await a.turns[0].note(`Seen on ${REFUSED}`)).error, false);
  const line = `Ask ${REFUSED}`;
  await a.cases.setRunStatus(caseId(1), 'handoff', a.queue.operation(), {
    handoff: {
      found: [line],
      notDone: [line],
      next: line,
      draftReply: line,
      stoppedReason: 'stopped',
      stoppedDetail: line,
    },
    log: [{ tool: line, at: new Date().toISOString(), device: line }],
  });
  await drained(a);
  assert.equal(api.records.get(caseId(1)).handoff.next, 'Ask [EMAIL]');
  assert.equal(api.records.get(caseId(1)).runLog[0].tool, 'Ask [EMAIL]');
  // The release path: a switch, sign-out or quit.
  await run(a, caseId(2));
  await until(() => a.turns.length === 2, 'the second run chat');
  await a.queue.close(line);
  await drained(a);
  assert.equal(api.records.get(caseId(2)).handoff.stoppedDetail, 'Ask [EMAIL]');
  // A case made by hand from a chat.
  await a.cases.create(
    { id: 'chat-x', title: `Mail from ${REFUSED}`, messages: [] },
    a.op(),
  );
  for (const { op } of api.calls)
    assert.doesNotMatch(JSON.stringify(op), EMAIL_SHAPED);
});

test('a manual team case linked to a ticket sends its request key', async (t) => {
  const api = server();
  const a = await mac(t, api, { id: '1' });
  await a.open();
  const id = await a.cases.create(
    {
      id: 'chat-x',
      title: 'Refund question',
      messages: [
        { role: 'user', text: 'Zendesk ticket 123 was charged twice' },
      ],
    },
    a.op(),
  );
  const [create] = api.ops('create-case');
  assert.equal(create.documentId, id);
  assert.equal(create.ticket, 'ZD #123');
  assert.equal(create.requestKey, 'zd:acme:123');
  assert.equal(create.requestText, undefined);
});

test('a team banner shows from its own workspace feed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'notes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const shown = [];
  const delivery = new NotificationDelivery(
    join(dir, 'n.enc'),
    encryption,
    (e) => shown.push(e),
  );
  await delivery.settings({ enabled: true, hideDetails: false });
  const context = {
    generation: 1,
    accountId: 'acc',
    context: { kind: 'team', organizationId: ORG, workspaceId: WORKSPACE },
  };
  const scope = autoRunScope(context);
  assert.equal(scope, `acc/team/${WORKSPACE}`);
  assert.equal(
    autoRunScope({
      generation: 1,
      accountId: null,
      context: { kind: 'personal' },
    }),
    'anonymous/personal',
  );
  await delivery.notify(scope, caseId(1), 'Case 1 is handed off');
  assert.equal(shown.length, 1);
  assert.deepEqual(
    (await delivery.local(scope)).events.map((e) => e.category),
    ['auto-run'],
  );
});

// T19: sign-out hands off a team run online, before the sign-in is removed.
function accountService(order, beforeSignOut) {
  const service = new AccountService({
    auth: {
      token: async () => 'token',
      begin: async () => {},
      finish: async () => {},
      cancel() {},
      signOut: async () => {
        order.push('token removed');
      },
      close: async () => {},
    },
    api: {
      view: async () => ({
        account: { id: 'x' },
        organizations: [],
        workspaces: [],
      }),
    },
    access: { allows: async () => false },
    changed() {},
    invalidate: async () => {
      order.push('invalidate');
    },
  });
  service.beforeSignOut = beforeSignOut;
  return service;
}

test('sign-out sends the team hand-off before the sign-in is removed', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  const order = [];
  const accounts = accountService(order, () =>
    a.queue.signOut(async () => {
      await a.sync.sync();
      await a.sync.sync();
      order.push(`sent: ${api.records.get(caseId(1)).handoff?.stoppedDetail}`);
    }),
  );
  await accounts.signOut();
  assert.deepEqual(order.slice(0, 2), [
    'sent: Supahelp sign-in removed',
    'token removed',
  ]);
  assert.equal(api.records.get(caseId(1)).status, 'handoff');
  assert.equal(a.queue.active(), false);
});

test('a sign-out hand-off that hangs never holds sign-out past the bound', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  const order = [];
  const accounts = accountService(order, () =>
    a.queue.signOut(() => new Promise(() => {})),
  );
  const signingOut = accounts.signOut();
  await until(
    () => a.timers.some((timer) => timer.ms === SIGN_OUT_WAIT),
    'the sign-out bound',
  );
  assert.deepEqual(order, []);
  // The last 5 s timer is the sign-out bound (close() sets its own first).
  a.timers
    .filter((timer) => timer.ms === SIGN_OUT_WAIT)
    .at(-1)
    .run();
  await signingOut;
  assert.equal(order[0], 'token removed');
  assert.equal(accounts.snapshot().status, 'signed-out');
});

test('sign-out with no live team run does not wait', async (t) => {
  const api = server();
  const a = await mac(t, api, { id: '1' });
  await a.open();
  let flushed = 0;
  const order = [];
  const accounts = accountService(order, () =>
    a.queue.signOut(async () => {
      flushed++;
    }),
  );
  await accounts.signOut();
  assert.equal(flushed, 0);
  assert.equal(
    a.timers.filter((timer) => timer.ms === SIGN_OUT_WAIT).length,
    0,
  );
  assert.equal(order[0], 'token removed');
  // Personal: the queue is not a team queue, so nothing waits either.
  const personal = new RunQueue({
    cases: {},
    runOne: async () => {},
    missing: async () => undefined,
    context: () => ({
      generation: 1,
      accountId: null,
      context: { kind: 'personal' },
    }),
    notify() {},
    setTimer: () => {
      throw Error('no timer in Personal');
    },
  });
  await personal.signOut(async () => {
    flushed++;
  });
  assert.equal(flushed, 0);
});

test('a sign-in started during the sign-out wait is not undone', async () => {
  const order = [];
  let release;
  const accounts = accountService(
    order,
    () => new Promise((resolve) => (release = resolve)),
  );
  const signingOut = accounts.signOut();
  await tick();
  // A later request (a sign-in, or another sign-out) takes over.
  accounts.refreshRequest++;
  release();
  await signingOut;
  assert.equal(order.includes('token removed'), false);
});

test('sign-out completes after a workspace switch during its wait', async () => {
  const order = [];
  let release;
  const accounts = accountService(
    order,
    () => new Promise((resolve) => (release = resolve)),
  );
  const signingOut = accounts.signOut();
  await tick();
  await accounts.select({ kind: 'personal' });
  release();
  await signingOut;
  assert.equal(order.includes('token removed'), true);
  assert.equal(accounts.snapshot().status, 'signed-out');
  assert.equal(accounts.snapshot().context.accountId, null);
});

test('a refresh cannot undo the second of two sign-out clicks', async () => {
  const order = [];
  let release;
  const wait = new Promise((resolve) => (release = resolve));
  let cleared;
  const accounts = accountService(order, () => wait);
  // The first click gives way; the second is still clearing the account.
  accounts.cache = { clear: () => new Promise((r) => (cleared = r)) };
  const first = accounts.signOut();
  const second = accounts.signOut();
  await tick();
  release();
  await first;
  for (let i = 0; i < 5; i++) await tick();
  await accounts.refresh();
  cleared();
  await second;
  assert.equal(accounts.snapshot().status, 'signed-out');
  assert.equal(accounts.snapshot().view, null);
});

test('a second sign-out click waits for the same team hand-off', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  const order = [];
  let send;
  const accounts = accountService(order, () =>
    a.queue.signOut(async () => {
      await new Promise((resolve) => (send = resolve));
      await a.sync.sync();
      await a.sync.sync();
      order.push('sent');
    }),
  );
  const first = accounts.signOut();
  await until(() => send, 'the hand-off send');
  const second = accounts.signOut();
  for (let i = 0; i < 10; i++) await tick();
  assert.deepEqual(order, []);
  send();
  await Promise.all([first, second]);
  assert.deepEqual(order.slice(0, 2), ['sent', 'token removed']);
  assert.equal(order.filter((x) => x === 'token removed').length, 1);
  assert.equal(
    api.records.get(caseId(1)).handoff.stoppedDetail,
    'Supahelp sign-in removed',
  );
});

// Fix round 1.
test('a running that landed with a lost reply is handed off at the next sync', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  let lost = false;
  a.lose = (op) => op.status === 'running' && !lost && (lost = true);
  await run(a, caseId(1));
  await until(() => !a.queue.active() && lost, 'the unconfirmed start');
  // A sync before the retry shows it running here, with no run live.
  await a.sync.sync();
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the stranded hand-off',
  );
  assert.equal(
    api.records.get(caseId(1)).handoff.stoppedDetail,
    'Auto run ended before Supahelp could finish the investigation.',
  );
  a.timers
    .filter((timer) => timer.ms === 5_000)
    .at(-1)
    .run();
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(a.turns.length, 0);
  assert.equal(api.ops('run-status', 'handoff').length, 1);
});

test('a run still starting is never handed off by a sync', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  // `running` is stored on the server; its reply waits.
  let answer;
  a.replyGate = (op) =>
    op.status === 'running'
      ? new Promise((resolve) => (answer = resolve))
      : undefined;
  await run(a, caseId(1));
  await until(() => answer, 'the running send');
  await a.sync.sync();
  await a.sync.sync();
  assert.equal(api.records.get(caseId(1)).status, 'running');
  assert.equal(api.ops('run-status', 'handoff').length, 0);
  answer();
  await until(() => a.turns.length === 1, 'the run chat');
  await a.turns[0].finish(done);
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the hand-off',
  );
  assert.deepEqual(api.records.get(caseId(1)).handoff.found, done.found);
});

test("a run's notes stop at an owner change and are dropped silently", async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  const [turn] = a.turns;
  // The only case writes a run chat has are entry edits.
  assert.deepEqual(
    turn.tools.filter((name) =>
      ['create_case', 'set_case_status', 'assign_person'].includes(name),
    ),
    [],
  );
  assert.equal((await turn.note('Refund ran twice')).error, false);
  await drained(a);
  const sent = api.ops('entry');
  assert.equal(sent[0].ownerRevision, 1);
  // Offline, a second note waits in the outbox; then the owner changes.
  a.offline = true;
  assert.equal((await turn.note('Second note')).error, false);
  api.reassign(caseId(1), '99999999-1111-1111-1111-111111111111');
  a.offline = false;
  await drained(a);
  const texts = api.records.get(caseId(1)).entries.map((e) => e.text);
  assert.deepEqual(texts, ['Refund ran twice']);
  const status = a.sync.snapshot();
  assert.deepEqual(status.review, []);
  assert.equal(status.warning, undefined);
  // Once this Mac has seen the change, the run writes nothing more.
  assert.equal(a.queue.active(), false);
  // A person's own edit carries no owner revision.
  const b = await mac(t, api, { id: '9', person: '9' });
  await b.open();
  await b.cases.edit(
    caseId(1),
    undefined,
    { section: 'findings', kind: 'item', text: 'By hand', pill: 'Guess' },
    b.op(),
  );
  await drained(b);
  assert.equal(api.ops('entry').at(-1).ownerRevision, undefined);
});

test('a refused run-status keeps other refusals on their own paths', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  a.refuse = (op) =>
    op.type === 'run-status' && op.status === 'handoff'
      ? apiError(403, 'sync-read-only')
      : undefined;
  await a.turns[0].finish(done);
  await until(() => a.outbox().length === 1, 'the queued hand-off');
  await a.sync.sync();
  await a.sync.sync();
  // Not forgotten: read-only keeps it for later.
  assert.equal(a.outbox().length, 1);
  assert.equal(a.sync.snapshot().state, 'read-only');
  a.refuse = () => undefined;
  a.sync.status.state = 'synced';
  await drained(a);
  assert.equal(api.records.get(caseId(1)).status, 'handoff');
});

test('sign-out sends a hand-off already waiting in the outbox', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  await run(a, caseId(1));
  await until(() => a.turns.length === 1, 'the run chat');
  a.offline = true;
  await a.turns[0].finish(done);
  await until(() => !a.queue.active() && a.outbox().length === 1, 'queued');
  a.offline = false;
  const order = [];
  const accounts = accountService(order, () =>
    a.queue.signOut(async () => {
      await a.sync.sync();
      await a.sync.sync();
      order.push(`sent: ${api.records.get(caseId(1)).status}`);
    }),
  );
  await accounts.signOut();
  assert.deepEqual(order.slice(0, 2), ['sent: handoff', 'token removed']);
});

test('a stranded run whose hand-off is refused is released once', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  let lost = false;
  a.lose = (op) => op.status === 'running' && !lost && (lost = true);
  await run(a, caseId(1));
  await until(() => !a.queue.active() && lost, 'the unconfirmed start');
  // Every hand-off is refused with a code the outbox drops silently.
  a.refuse = (op) =>
    op.type === 'run-status' && op.status === 'handoff'
      ? apiError(400, 'invalid-input')
      : undefined;
  await a.sync.sync();
  for (let i = 0; i < 200; i++) await tick();
  await a.sync.sync();
  for (let i = 0; i < 50; i++) await tick();
  assert.equal(api.ops('run-status', 'handoff').length, 1);
  assert.equal(api.records.get(caseId(1)).status, 'running');
  // The next open tries again, once.
  a.refuse = () => undefined;
  await a.queue.recover();
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the hand-off',
  );
  assert.equal(api.ops('run-status', 'handoff').length, 2);
});

test('a stranded run that could not be queued while read-only is retried', async (t) => {
  const api = server();
  api.add(caseId(1));
  const a = await mac(t, api, { id: '1' });
  await a.open();
  let lost = false;
  a.lose = (op) => op.status === 'running' && !lost && (lost = true);
  await run(a, caseId(1));
  await until(() => !a.queue.active() && lost, 'the unconfirmed start');
  // Pull the stranded `running` without letting this sync release it.
  const synced = a.queue.synced;
  a.queue.synced = () => {};
  await a.sync.sync();
  a.queue.synced = synced;
  assert.equal(a.record(caseId(1)).status, 'running');
  // Read-only: nothing can be queued.
  a.sync.status.state = 'read-only';
  a.queue.synced();
  for (let i = 0; i < 50; i++) await tick();
  assert.deepEqual(a.outbox(), []);
  // Writable again: the next sync releases it.
  a.sync.status.state = 'synced';
  await a.sync.sync();
  await until(
    () => api.records.get(caseId(1)).status === 'handoff',
    'the hand-off',
  );
  assert.equal(api.ops('run-status', 'handoff').length, 1);
});
