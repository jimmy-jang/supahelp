import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMAIL_SHAPED } from '@supahelp/contracts/auto-run';
import {
  deviceName,
  installDevice,
} from '../../../src/main/features/auto-run/device.ts';
import { Intake } from '../../../src/main/features/auto-run/intake.ts';
import { registerAutoRunIpc } from '../../../src/main/features/auto-run/ipc.ts';
import { RunQueue } from '../../../src/main/features/auto-run/queue.ts';
import {
  AutoRunSettingsStore,
  AutoRunState,
} from '../../../src/main/features/auto-run/settings.ts';
import { caseAgent } from '../../../src/main/features/cases/agent.ts';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import { TeamDocuments } from '../../../src/main/features/sync/documents.ts';
import { SyncService } from '../../../src/main/features/sync/service.ts';
import { encryption } from '../../support/case-environment.mjs';

// Team Auto run against a fake server that two simulated Macs share.
const day = 86_400_000;
const ORG = '22222222-2222-2222-2222-222222222222';
const WORKSPACE = '33333333-3333-3333-3333-333333333333';
const OTHER = '55555555-5555-5555-5555-555555555555';
const VIEW = { kind: 'zendesk-view', site: 'acme', id: 7, name: 'Billing' };
const CHANNEL = {
  kind: 'slack-channel',
  team: 'T01ABCDE',
  id: 'C1234567',
  name: 'support',
};
const ZD = 'zd:acme:view:7';
const SL = 'sl:T01ABCDE:C1234567';
const model = { provider: 'claude', model: 'opus' };
const apiError = (status, code) => Object.assign(Error(code), { status, code });
const tick = () => new Promise((resolve) => setImmediate(resolve));

function server() {
  const s = {
    on: true,
    settings: { model, sources: [VIEW, CHANNEL], version: 1 },
    keys: new Set(),
    cases: [],
    cursors: new Map(),
    seen: new Map(),
    // Every request, as [workspace, what, body].
    calls: [],
    // Return an error to refuse one create.
    refuse: () => undefined,
    sequence: 0,
    // Shared case records by id, as the server stores them.
    records: new Map(),
    // Return true to apply one operation and then lose its reply.
    lose: () => false,
  };
  // An unowned source case, waiting for Run.
  s.add = (id, over = {}) =>
    s.records.set(id, {
      id,
      title: `Case ${id}`,
      status: 'new',
      fromSource: true,
      ownerId: null,
      ownerRevision: 0,
      requestKey: 'zd:acme:5',
      entries: [],
      changes: [],
      chatIds: [],
      ...over,
    });
  // run, dismiss and run-status as services/api sync/service.ts applies them.
  s.claim = (mac, op) => {
    const r = s.records.get(op.documentId);
    if (!r) throw apiError(404, 'sync-deleted');
    if (op.type === 'run-status') {
      const moving = r.status === 'resume' && op.status === 'queued';
      if (
        r.ownerId !== mac.lease.accountId ||
        r.status !== op.expectedStatus ||
        r.ownerRevision !== op.ownerRevision ||
        (!moving && r.runDevice?.id !== op.device.id)
      )
        throw apiError(409, 'case-changed');
      r.status = op.status;
      if (moving) r.runDevice = op.device;
    } else {
      if (
        !r.fromSource ||
        r.status !== 'new' ||
        r.ownerId !== null ||
        r.ownerRevision !== op.ownerRevision
      )
        throw apiError(409, 'case-taken');
      r.ownerId = mac.lease.accountId;
      r.ownerName = mac.name;
      r.ownerRevision++;
      if (op.type === 'run') {
        r.status = 'queued';
        r.runDevice = op.device;
      } else r.status = 'dismissed';
    }
    s.sequence++;
    if (s.lose(op)) throw new TypeError('fetch failed');
    return { id: op.id, version: 2, sequence: s.sequence };
  };
  s.transport = (mac) => ({
    authorize: async () => mac.lease,
    page: async () => ({
      lease: mac.lease,
      sequence: s.sequence,
      after: 0,
      done: true,
      documents: [],
      deleted: [],
      quarantined: [],
    }),
    operation: async (w, op) => {
      s.calls.push([w, 'operation', op]);
      const refused = s.refuse(op);
      if (refused) throw refused;
      if (['run', 'dismiss', 'run-status'].includes(op.type))
        return s.claim(mac, op);
      if (op.type !== 'create-case') throw apiError(400, 'invalid-input');
      // A taken key is a plain success that changes nothing (T8).
      if (s.keys.has(op.requestKey))
        return { id: op.id, version: 0, sequence: s.sequence };
      s.keys.add(op.requestKey);
      s.cases.push(op);
      return { id: op.id, version: 1, sequence: ++s.sequence };
    },
    autoRun: async (w) => {
      s.calls.push([w, 'auto-run']);
      if (!s.on) throw apiError(404, 'not-found');
      return {
        settings: s.settings,
        canEdit: mac.lease.role === 'admin',
        ownerName: 'Ana Owner',
      };
    },
    saveAutoRun: async (w, value) => {
      s.calls.push([w, 'save-auto-run', value]);
      if (mac.lease.role !== 'admin') throw apiError(403, 'forbidden');
      if (value.version !== s.settings.version)
        throw apiError(409, 'settings-changed');
      s.settings = { ...value, version: value.version + 1 };
      return { settings: s.settings, canEdit: true, ownerName: 'Ana Owner' };
    },
    progress: async (w, source) => {
      s.calls.push([w, 'progress', source]);
      return {
        source,
        cursor: s.cursors.get(source) ?? null,
        seen: [...(s.seen.get(source) ?? [])],
      };
    },
    saveProgress: async (w, value) => {
      s.calls.push([w, 'save-progress', value]);
      const seen = s.seen.get(value.source) ?? new Set();
      for (const id of value.seen ?? []) seen.add(id);
      s.seen.set(value.source, seen);
      // A view's cursor is the server's own time.
      if (value.cursor !== undefined)
        s.cursors.set(
          value.source,
          value.source.startsWith('zd:')
            ? new Date().toISOString()
            : value.cursor,
        );
      return { source: value.source, cursor: s.cursors.get(value.source) };
    },
  });
  s.creates = () => s.calls.filter(([, what]) => what === 'operation');
  return s;
}

// One Mac signed in to the team workspace.
test('a Team viewer resolves the requester locally through their own connection', async (t) => {
  const api = server();
  api.add('request');
  let reads = 0;
  const viewer = mac(t, api, {
    role: 'viewer',
    lookupRequester(ref) {
      assert.deepEqual(ref, {
        kind: 'zendesk',
        subdomain: 'acme',
        ticketId: 5,
      });
      reads++;
      return { name: 'Local requester', zendeskUserId: 12 };
    },
  });
  await viewer.sync.sync();
  assert.deepEqual(await viewer.cases.requester('request', viewer.op()), {
    source: 'zendesk',
    name: 'Local requester',
    profileAvailable: true,
  });
  assert.equal(
    await viewer.cases.requesterProfile('request', viewer.op()),
    'https://acme.zendesk.com/agent/users/12',
  );
  assert.equal(reads, 2);
  assert.deepEqual(api.calls, []);
  await assert.rejects(
    viewer.cases.requester('unknown', viewer.op()),
    /unknown-case/,
  );
  assert.equal(reads, 2);
});

test('a Team requester read is discarded if the workspace changes before the connection replies', async (t) => {
  const api = server();
  api.add('request');
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const viewer = mac(t, api, {
    role: 'viewer',
    lookupRequester() {
      started.resolve();
      return reply.promise;
    },
  });
  await viewer.sync.sync();
  const pending = viewer.cases.requester('request', viewer.op());
  await started.promise;
  viewer.switch();
  reply.resolve({ name: 'Local requester' });
  await assert.rejects(pending, /case-context/);
});

function mac(
  t,
  api,
  {
    role = 'member',
    slack = true,
    id = '1',
    person = id,
    name = `Person ${id}`,
    lookupRequester,
  } = {},
) {
  const now = Date.now();
  const accountId = `${person.repeat(8)}-1111-1111-1111-111111111111`;
  const m = {
    name,
    device: { id: `device-${id}`, name: `Mac ${id}` },
    tickets: [],
    messages: [],
    timers: [],
    gate: async () => {},
  };
  m.lease = {
    accountId,
    organizationId: ORG,
    workspaceId: WORKSPACE,
    role,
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
    directory: 'unused',
    encryption,
    changed() {},
    transport: api.transport(m),
  });
  m.rows = new Map([
    ['clock', { lease: m.lease, local: now, observed: now }],
    [
      'cursor',
      { after: 0, epoch: m.lease.epoch, enrollment: m.lease.enrollment },
    ],
  ]);
  m.sync.store = {
    get: (k) => structuredClone(m.rows.get(k)),
    put: (k, v) => m.rows.set(k, v),
    remove: (k) => m.rows.delete(k),
    removePrefix() {},
    list: () => [],
    keys: () => [],
    transaction: (run) => run(),
    close() {},
  };
  m.sync.context = m.context;
  m.sync.status = { state: 'synced', pending: 0 };
  // The page pull is not under test; this fake store cannot run a full pass.
  // A pull copies the server's records; until then this Mac sees the old ones.
  m.pulls = 0;
  m.pulled = new Map();
  m.sync.sync = async () => {
    m.pulls++;
    m.pulled = structuredClone(api.records);
  };
  m.sync.caseRecord = (id) => structuredClone(m.pulled.get(id));
  m.sync.cases = () => structuredClone([...m.pulled.values()]);
  // Another workspace of the same account.
  m.switch = () => {
    m.context = {
      generation: m.context.generation + 1,
      accountId,
      context: { kind: 'team', organizationId: ORG, workspaceId: OTHER },
    };
    m.lease = { ...m.lease, workspaceId: OTHER };
    m.sync.context = m.context;
    // The next workspace's cache, authorized as well.
    m.rows.set('clock', { ...m.rows.get('clock'), lease: m.lease });
  };
  const environment = {
    encryption,
    lookupRequester,
    context: () => structuredClone(m.context),
    assertContext(stamp) {
      if (JSON.stringify(stamp) !== JSON.stringify(m.context))
        throw Error('case-context');
    },
  };
  m.cases = new CaseService({}, () => {}, environment);
  m.cases.team = new TeamDocuments(m.sync, m.cases);
  m.cases.device = m.device;
  m.op = () => ({
    context: structuredClone(m.context),
    signal: m.cases.operationSignal(),
  });
  m.changed = 0;
  m.state = new AutoRunState({
    snapshot: () => ({ context: m.context, view: {} }),
    read: (context) => m.sync.onlineFor(context, (t, w, s) => t.autoRun(w, s)),
    write: (context, settings) =>
      m.sync.onlineFor(context, (t, w, s) => t.saveAutoRun(w, settings, s)),
    changed: () => m.changed++,
  });
  m.settings = new AutoRunSettingsStore(() => {
    throw Error('a team never reads the personal store');
  }, m.state);
  m.slack = slack
    ? { team: 'T01ABCDE', user: 'U0CONNECTED', channels: ['C1234567'] }
    : undefined;
  m.now = Date.now;
  m.mailbox = 'a'.repeat(64);
  m.mail = [];
  m.intake = new Intake({
    cases: m.cases,
    settings: m.settings,
    zendesk: {
      status: async () => {},
      snapshot: () => ({
        state: 'connected',
        site: 'https://acme.zendesk.com',
      }),
      viewTickets: async (_id, signal) => {
        await m.gate(signal);
        return m.tickets;
      },
    },
    connections: {
      status: async () => {},
      slackSource: () => m.slack,
      mailTargets: () => [{ key: m.mailbox }],
      mailPage: async (_provider, _mailbox, _folder, { after }) => ({
        messages: m.mail.filter((message) => message.receivedAt > after),
      }),
      readForIntake: async (_id, _name, args) => {
        const body = {
          ok: true,
          messages: m.messages
            .filter((x) => x.ts > (args.oldest ?? ''))
            .toSorted((a, b) => b.ts.localeCompare(a.ts)),
          has_more: false,
        };
        return { content: [{ type: 'text', text: JSON.stringify(body) }] };
      },
    },
    available: () => m.state.available(),
    now: () => m.now(),
    setTimer: (run) => {
      const timer = { run };
      m.timers.push(timer);
      return () => {
        m.timers = m.timers.filter((other) => other !== timer);
      };
    },
    op: () => ({
      context: structuredClone(m.context),
      signal: m.cases.operationSignal(),
    }),
  });
  t.after(() => m.intake.stop());
  // Runs every due poll once.
  m.poll = () => Promise.all(m.timers.splice(0).map((timer) => timer.run()));
  m.ready = async () => {
    await m.state.refresh();
    m.intake.start();
  };
  return m;
}

const ticket = (id, over = {}) => ({
  id,
  subject: `Ticket ${id}`,
  description: `Problem ${id}`,
  status: 'open',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  ...over,
});
const createsOf = (api) => api.creates().map(([, , op]) => op);

test('Auto run is on for a team only while its server answers GET /auto-run', async (t) => {
  const api = server();
  const m = mac(t, api, { role: 'admin' });
  assert.equal(m.state.available(), false);
  await m.state.refresh();
  assert.equal(m.state.available(), true);
  assert.equal(m.changed, 1);
  assert.deepEqual(m.settings.get(), api.settings);
  api.on = false;
  await m.state.refresh();
  assert.equal(m.state.available(), false);
  // Off: the defaults, never the personal store.
  assert.equal(m.settings.get().version, 0);
  assert.equal(m.changed, 2);
});

test('a network failure keeps the last answer', async (t) => {
  const api = server();
  const m = mac(t, api);
  await m.state.refresh();
  m.sync.options.transport.autoRun = async () => {
    throw new TypeError('fetch failed');
  };
  await m.state.refresh();
  assert.equal(m.state.available(), true);
});

test('a refresh that answers after a workspace switch leaves the next one alone', async (t) => {
  const api = server();
  const m = mac(t, api);
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const read = m.sync.options.transport.autoRun;
  m.sync.options.transport.autoRun = async (w, s) => {
    await held;
    return read(w, s);
  };
  const refreshing = m.state.refresh();
  await tick();
  m.switch();
  release();
  await refreshing;
  assert.equal(m.state.available(), false);
  assert.equal(m.changed, 0);
});

test('member sees settings read-only', async (t) => {
  const api = server();
  const member = mac(t, api);
  await member.state.refresh();
  assert.equal(member.settings.canEdit(), false);
  await assert.rejects(
    member.settings.save({ model, sources: [] }, 1),
    /^Error: forbidden$/,
  );
  assert.equal(api.settings.sources.length, 2);

  const admin = mac(t, api, { role: 'admin', id: '2' });
  await admin.state.refresh();
  assert.equal(admin.settings.canEdit(), true);
  const saved = await admin.settings.save({ model, sources: [VIEW] }, 1);
  assert.equal(saved.version, 2);
  assert.deepEqual(admin.settings.get().sources, [VIEW]);
  await assert.rejects(
    admin.settings.save({ model, sources: [] }, 1),
    /^Error: settings-changed$/,
  );
});

test('two simulated Macs on one key create one case', async (t) => {
  const api = server();
  api.settings.sources = [VIEW];
  const a = mac(t, api, { id: '1' });
  const b = mac(t, api, { id: '2' });
  await a.ready();
  await b.ready();
  // The first check of a view imports nothing.
  await a.poll();
  assert.equal(api.cursors.has(ZD), true);
  assert.equal(api.creates().length, 0);

  a.tickets = b.tickets = [ticket(5)];
  await Promise.all([a.poll(), b.poll()]);
  const creates = createsOf(api);
  assert.equal(creates.length, 2);
  assert.equal(new Set(creates.map((op) => op.requestKey)).size, 1);
  assert.equal(api.cases.length, 1);
  assert.equal(creates[0].requestKey, 'zd:acme:5');
  assert.equal(creates[0].requestText, 'Problem 5');
  assert.equal(creates[0].ticket, 'ZD #5');
  // Sent now: nothing waits in either outbox.
  for (const m of [a, b])
    assert.deepEqual(
      [...m.rows.keys()].filter((k) => k.startsWith('q/')),
      [],
    );
  assert.deepEqual([...api.seen.get(ZD)], [5]);
  // The Mac whose create made the case pulls it.
  assert.equal(a.pulls + b.pulls >= 1, true);
});

test('shared cursor prevents re-importing after another Mac polled', async (t) => {
  const api = server();
  api.settings.sources = [VIEW];
  const a = mac(t, api, { id: '1' });
  await a.ready();
  await a.poll();
  a.tickets = [ticket(5)];
  await a.poll();
  assert.equal(api.creates().length, 1);

  // A Mac that never polled this view sees what the other one did.
  const b = mac(t, api, { id: '2' });
  b.tickets = [ticket(5)];
  await b.ready();
  await b.poll();
  assert.equal(api.creates().length, 1);
});

test('team email imports masked text and saves shared progress', async (t) => {
  const api = server();
  const a = mac(t, api, { id: '1' });
  const b = mac(t, api, { id: '2' });
  const checked = Date.now();
  a.now = () => checked;
  b.now = () => checked + 1000;
  const since = checked - 10_000;
  api.settings.sources = [
    {
      kind: 'gmail-label',
      mailbox: a.mailbox,
      id: 'INBOX',
      name: 'Inbox',
      since,
    },
  ];
  a.mail = b.mail = [
    {
      id: 'message',
      receivedAt: since + 1000,
      subject: 'Billing request',
      text: 'Reply to person@example.test',
    },
  ];
  await a.ready();
  await b.ready();
  await a.poll();
  assert.equal(api.cases.length, 1);
  assert.equal(createsOf(api)[0].requestKey, `gmail:${a.mailbox}:message`);
  assert.doesNotMatch(createsOf(api)[0].requestText, /person@example\.test/);
  assert.ok(
    Date.parse(api.cursors.get(`gmail-label:${a.mailbox}:INBOX`)) >= since,
  );
  await b.poll();
  // The second Mac rechecks the overlap for late-indexed messages.
  assert.equal(createsOf(api)[1].requestKey, createsOf(api)[0].requestKey);
  assert.equal(api.cases.length, 1);
});

test('a Mac with no Slack connection skips Slack sources', async (t) => {
  const api = server();
  const m = mac(t, api, { slack: false });
  await m.ready();
  await m.poll();
  const read = api.calls
    .filter(([, what]) => what === 'progress')
    .map(([, , source]) => source);
  assert.deepEqual(read, [ZD]);
  assert.equal(api.cursors.has(SL), false);
});

test('Slack messages are created and the cursor is the message ts', async (t) => {
  const api = server();
  api.settings.sources = [CHANNEL];
  const m = mac(t, api);
  await m.ready();
  await m.poll();
  const ts = ((Date.now() + 1000) / 1000).toFixed(6);
  m.messages = [{ type: 'message', user: 'U0CUSTOM', text: 'Help', ts }];
  await m.poll();
  assert.equal(createsOf(api)[0].requestKey, `${SL}:${ts}`);
  assert.equal(api.cursors.get(SL), ts);
});

test('customer text is masked before it is sent', async (t) => {
  const api = server();
  api.settings.sources = [VIEW];
  const m = mac(t, api);
  await m.ready();
  await m.poll();
  m.tickets = [
    ticket(6, {
      subject: 'Refund ana@acme.com',
      description: 'Card 4111 1111 1111 1111, mail ana@acme.com',
    }),
  ];
  await m.poll();
  const [op] = createsOf(api);
  const sent = JSON.stringify(op);
  assert.doesNotMatch(sent, /ana@acme\.com|4111 1111/);
  assert.match(op.title, /\[EMAIL\]/);
});

test('nothing the server refuses as an email address is sent', async (t) => {
  // The masker leaves this one: its domain has an underscore.
  const raw = 'svc@build_host.internal.io';
  const api = server();
  const m = mac(t, api);
  await m.cases.intake(
    {
      requestKey: 'zd:acme:6',
      title: `Down for ${raw}`,
      ticket: `#${raw}`,
      text: `Mail ${raw} or ${raw}`,
      receivedAt: new Date().toISOString(),
    },
    m.op(),
  );
  const [op] = createsOf(api);
  assert.doesNotMatch(JSON.stringify(op), EMAIL_SHAPED);
  assert.equal(op.title, 'Down for [EMAIL]');
  assert.equal(op.ticket, '#[EMAIL]');
  assert.equal(op.requestText, 'Mail [EMAIL] or [EMAIL]');
  // Personal masking is unchanged.
  m.context = {
    generation: 2,
    accountId: m.lease.accountId,
    context: { kind: 'personal' },
  };
  const [kept] = await m.cases.mask([{ id: 'a', text: raw }], m.op());
  assert.equal(kept.text, raw);
});

test('an item the server refuses is resent once as a placeholder', async (t) => {
  const api = server();
  api.settings.sources = [VIEW];
  const m = mac(t, api);
  await m.ready();
  await m.poll();
  let refused = 0;
  api.refuse = (op) =>
    op.requestText.startsWith('Problem') && ++refused
      ? apiError(400, 'invalid-input')
      : undefined;
  m.tickets = [ticket(8)];
  await m.poll();
  const creates = createsOf(api);
  assert.equal(creates.length, 2);
  const text = 'This request could not be stored. Open it in the source.';
  assert.equal(creates[1].title, text);
  assert.equal(creates[1].requestText, text);
  assert.equal(creates[1].ticket, text);
  assert.equal(creates[1].requestKey, creates[0].requestKey);
  assert.equal(api.cases.length, 1);
  assert.deepEqual([...api.seen.get(ZD)], [8]);
});

test('the cursor and seen ids stay put until every item of the poll was stored', async (t) => {
  const api = server();
  api.settings.sources = [VIEW];
  const m = mac(t, api);
  await m.ready();
  await m.poll();
  const cursor = api.cursors.get(ZD);
  const posts = () =>
    api.calls.filter(([, what]) => what === 'save-progress').length;
  const before = posts();
  api.refuse = (op) =>
    op.requestKey === 'zd:acme:10' ? apiError(503, 'sync-limit') : undefined;
  m.tickets = [ticket(9), ticket(10)];
  await m.poll();
  assert.equal(api.cases.length, 1);
  assert.equal(posts(), before);
  assert.equal(api.cursors.get(ZD), cursor);
  assert.deepEqual([...(api.seen.get(ZD) ?? [])], []);

  // The next poll carries on; the stored one is a no-op.
  api.refuse = () => undefined;
  await m.poll();
  assert.equal(api.cases.length, 2);
  assert.deepEqual(
    [...api.seen.get(ZD)].toSorted((x, y) => x - y),
    [9, 10],
  );
});

test('a viewer never polls', async (t) => {
  const api = server();
  const m = mac(t, api, { role: 'viewer' });
  await m.ready();
  m.tickets = [ticket(5)];
  await m.poll();
  assert.deepEqual(
    api.calls.filter(([, what]) => what !== 'auto-run'),
    [],
  );
});

test('a workspace switch during a poll sends nothing to the next workspace', async (t) => {
  const api = server();
  api.settings.sources = [VIEW];
  const m = mac(t, api);
  await m.ready();
  await m.poll();
  let release;
  const held = new Promise((resolve) => (release = resolve));
  m.gate = () => held;
  m.tickets = [ticket(5)];
  const polling = m.poll();
  await tick();
  const before = api.calls.length;
  m.switch();
  release();
  await polling;
  assert.deepEqual(api.calls.slice(before), []);
  assert.equal(api.cases.length, 0);
});

test('onlineFor sends nothing once its context is gone', async (t) => {
  const api = server();
  const m = mac(t, api);
  let release;
  // online() waits for a running pull before it reads the context.
  m.sync.pending = new Promise((resolve) => (release = resolve));
  const sending = m.sync.onlineFor(m.context, (tr, w, s) =>
    tr.progress(w, ZD, s),
  );
  await tick();
  m.switch();
  release();
  await assert.rejects(sending, /case-context/);
  assert.deepEqual(api.calls, []);
});

test('a cut never splits an emoji in what is sent', async (t) => {
  const api = server();
  const m = mac(t, api);
  await m.ready();
  await m.poll();
  const emoji = '\u{1F600}';
  m.tickets = [
    ticket(11, {
      subject: 'a'.repeat(119) + emoji + 'tail',
      description: 'b'.repeat(3999) + emoji + 'tail',
    }),
  ];
  const ts = ((Date.now() + 1000) / 1000).toFixed(6);
  m.messages = [
    {
      type: 'message',
      user: 'U0CUSTOM',
      text: 'c'.repeat(79) + emoji + 'tail',
      ts,
    },
  ];
  await m.poll();
  const creates = createsOf(api);
  assert.equal(creates.length, 2);
  for (const op of creates)
    for (const field of ['title', 'ticket', 'requestText'])
      assert.equal(op[field].isWellFormed(), true, `${op.requestKey} ${field}`);
});

test('a refused save reloads the team settings', async (t) => {
  const api = server();
  const admin = mac(t, api, { role: 'admin' });
  const other = mac(t, api, { role: 'admin', id: '2' });
  const member = mac(t, api, { id: '3' });
  for (const m of [admin, other, member]) await m.state.refresh();
  await other.settings.save({ model, sources: [VIEW] }, 1);
  await assert.rejects(
    admin.settings.save({ model, sources: [] }, 1),
    /^Error: settings-changed$/,
  );
  assert.equal(admin.settings.get().version, 2);
  await assert.rejects(
    member.settings.save({ model, sources: [] }, 1),
    /^Error: forbidden$/,
  );
  assert.deepEqual(member.settings.get().sources, [VIEW]);
});

test('a team with no server answer yet cannot edit', (t) => {
  const m = mac(t, server(), { role: 'admin' });
  assert.equal(m.settings.canEdit(), false);
});

test('an older answer never replaces a newer one', async (t) => {
  const api = server();
  const m = mac(t, api, { role: 'admin' });
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const read = m.sync.options.transport.autoRun;
  let first = true;
  m.sync.options.transport.autoRun = async (w, s) => {
    const answer = structuredClone(await read(w, s));
    if (first) {
      first = false;
      await held;
    }
    return answer;
  };
  const slow = m.state.refresh();
  await tick();
  api.settings = { ...api.settings, sources: [VIEW], version: 2 };
  await m.state.refresh();
  release();
  await slow;
  assert.equal(m.settings.get().version, 2);
});

test('account polling refreshes background workspaces independently of navigation', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { startAccountPolling } =
    await import('../../../src/main/app/account-polling.ts');
  let accountRefreshes = 0;
  let workspaceRefreshes = 0;
  const stop = startAccountPolling({
    accounts: {
      principal: () => undefined,
      refreshWhenSettled: async () => void accountRefreshes++,
    },
    sweep: async () => {},
    notifications: {},
    refreshWorkspaces: async () => void workspaceRefreshes++,
  });
  t.after(stop);
  t.mock.timers.tick(60_000);
  await Promise.resolve();
  assert.equal(accountRefreshes, 1);
  assert.equal(workspaceRefreshes, 1);
  stop();
  t.mock.timers.tick(60_000);
  await Promise.resolve();
  assert.equal(workspaceRefreshes, 1);
});

// A refresh that overlaps a save: the newest stored settings win.
function overlap() {
  const context = {
    generation: 1,
    accountId: 'a',
    context: { kind: 'team', organizationId: ORG, workspaceId: WORKSPACE },
  };
  const answer = (version) => ({
    settings: { model, sources: [], version },
    canEdit: true,
    ownerName: 'Ana Owner',
  });
  const gate = () => {
    let open;
    const promise = new Promise((resolve) => (open = resolve));
    return { promise, open };
  };
  const o = { reads: [], put: gate(), answer };
  o.state = new AutoRunState({
    snapshot: () => ({ context }),
    read: () => {
      const g = gate();
      o.reads.push(g);
      return g.promise;
    },
    write: () => o.put.promise,
    changed() {},
  });
  o.settings = new AutoRunSettingsStore(() => {
    throw Error('a team never reads the personal store');
  }, o.state);
  o.start = async () => {
    const first = o.state.refresh();
    o.reads[0].open(answer(1));
    await first;
  };
  o.save = () =>
    Promise.resolve(o.settings.save({ model, sources: [] }, 1)).then(
      () => 'saved',
      (error) => error.message,
    );
  return o;
}

test('a saved answer outlives a refresh that answered before the save', async () => {
  const o = overlap();
  await o.start();
  const saving = o.save();
  const refreshing = o.state.refresh();
  o.reads[1].open(o.answer(1));
  await refreshing;
  o.put.open(o.answer(2));
  assert.equal(await saving, 'saved');
  assert.equal(o.settings.get().version, 2);
});

test('a saved answer outlives a refresh that failed meanwhile', async () => {
  const o = overlap();
  await o.start();
  const saving = o.save();
  const refreshing = o.state.refresh();
  o.reads[1].open(Promise.reject(new TypeError('fetch failed')));
  await refreshing;
  o.put.open(o.answer(2));
  assert.equal(await saving, 'saved');
  assert.equal(o.settings.get().version, 2);
});

test('a refused save is reloaded when it reports, even with a refresh overlapping', async () => {
  const o = overlap();
  await o.start();
  const saving = o.save();
  o.put.open(
    Promise.reject(
      Object.assign(Error('x'), { status: 409, code: 'settings-changed' }),
    ),
  );
  await tick();
  // The save is waiting for its reload; another refresh starts.
  const refreshing = o.state.refresh();
  o.reads[1].open(o.answer(2));
  assert.equal(await saving, 'settings-changed');
  assert.equal(o.settings.get().version, 2);
  o.reads[2].open(o.answer(2));
  await refreshing;
  assert.equal(o.settings.get().version, 2);
});

test('a 404 still turns Auto run off whatever the stored version', async () => {
  const o = overlap();
  await o.start();
  const refreshing = o.state.refresh();
  o.reads[1].open(Promise.reject(Object.assign(Error('x'), { status: 404 })));
  await refreshing;
  assert.equal(o.state.available(), false);
});

// Claims: Run, Dismiss and Resume. The server alone decides who wins.
const outbox = (m) => [...m.rows.keys()].filter((k) => k.startsWith('q/'));
const claims = (api) =>
  api.calls
    .filter(([, what, op]) => what === 'operation' && op.type !== 'create-case')
    .map(([, , op]) => op);

test('run race shows takenBy for the loser', async (t) => {
  const api = server();
  api.add('c1');
  const a = mac(t, api, { id: '1', name: 'Ana Lee' });
  const b = mac(t, api, { id: '2', name: 'Ben Ode' });
  for (const m of [a, b]) {
    await m.ready();
    await m.sync.sync();
  }
  const [ra, rb] = await Promise.all([
    a.cases.run('c1', a.op()),
    b.cases.run('c1', b.op()),
  ]);
  assert.deepEqual(ra, { status: 'queued' });
  assert.deepEqual(rb, { takenBy: 'Ana Lee' });
  const record = api.records.get('c1');
  assert.equal(record.ownerId, a.lease.accountId);
  assert.deepEqual(record.runDevice, a.device);
  // Both sent the same claim; nothing waits in an outbox.
  for (const op of claims(api)) {
    assert.equal(op.type, 'run');
    assert.equal(op.ownerRevision, 0);
  }
  assert.deepEqual(claims(api)[1].device, b.device);
  assert.deepEqual([...outbox(a), ...outbox(b)], []);
  // The loser synced and now sees the winner's case.
  assert.equal(b.cases.read('c1', b.op()).ownerName, 'Ana Lee');
});

test('a case already taken locally is answered without a send', async (t) => {
  const api = server();
  api.add('c1');
  const a = mac(t, api, { id: '1', name: 'Ana Lee' });
  const b = mac(t, api, { id: '2', name: 'Ben Ode' });
  for (const m of [a, b]) await m.ready();
  await a.sync.sync();
  await a.cases.run('c1', a.op());
  await b.sync.sync();
  const sent = claims(api).length;
  assert.deepEqual(await b.cases.dismiss('c1', b.op()), { takenBy: 'Ana Lee' });
  // A second click on the winning Mac is still its own run.
  assert.deepEqual(await a.cases.run('c1', a.op()), { status: 'queued' });
  assert.equal(claims(api).length, sent);
});

test('dismiss race shows takenBy for the Mac that ran', async (t) => {
  const api = server();
  api.add('c1');
  const a = mac(t, api, { id: '1', name: 'Ana Lee' });
  const b = mac(t, api, { id: '2', name: 'Ben Ode' });
  for (const m of [a, b]) {
    await m.ready();
    await m.sync.sync();
  }
  const [ra, rb] = await Promise.all([
    a.cases.dismiss('c1', a.op()),
    b.cases.run('c1', b.op()),
  ]);
  assert.equal(ra, undefined);
  assert.deepEqual(rb, { takenBy: 'Ana Lee' });
  assert.equal(api.records.get('c1').status, 'dismissed');
  assert.equal(a.cases.read('c1', a.op()).status, 'dismissed');
});

test('a lost reply counts as this Mac winning', async (t) => {
  const api = server();
  api.add('c1');
  const a = mac(t, api, { id: '1', name: 'Ana Lee' });
  await a.ready();
  await a.sync.sync();
  let lost = false;
  api.lose = () => !lost && (lost = true);
  await assert.rejects(a.cases.run('c1', a.op()), /^Error: claim-unconfirmed$/);
  // Applied on the server; the retry answers case-taken with this Mac's run.
  assert.deepEqual(await a.cases.run('c1', a.op()), { status: 'queued' });
});

test('the same person on a second Mac sees the case as taken', async (t) => {
  const api = server();
  api.add('c1');
  const one = mac(t, api, { id: '1', person: '1', name: 'Ana Lee' });
  const two = mac(t, api, { id: '2', person: '1', name: 'Ana Lee' });
  for (const m of [one, two]) {
    await m.ready();
    await m.sync.sync();
  }
  await one.cases.run('c1', one.op());
  assert.deepEqual(await two.cases.run('c1', two.op()), { takenBy: 'Ana Lee' });
  assert.deepEqual(api.records.get('c1').runDevice, one.device);
});

test('Run offline sends nothing and changes nothing here', async (t) => {
  const api = server();
  api.add('c1');
  const a = mac(t, api, { id: '1' });
  await a.ready();
  await a.sync.sync();
  a.sync.options.transport.authorize = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(a.cases.run('c1', a.op()), /^Error: claim-unconfirmed$/);
  await assert.rejects(
    a.cases.dismiss('c1', a.op()),
    /^Error: claim-unconfirmed$/,
  );
  assert.deepEqual(claims(api), []);
  assert.deepEqual(outbox(a), []);
  const record = a.cases.read('c1', a.op());
  assert.equal(record.status, 'new');
  assert.equal(record.ownerId, null);
});

test('Run with Auto run off on the server says it is unavailable', async (t) => {
  const api = server();
  api.add('c1');
  const a = mac(t, api, { id: '1' });
  await a.ready();
  await a.sync.sync();
  api.refuse = (op) => op.type === 'run' && apiError(403, 'forbidden');
  await assert.rejects(a.cases.run('c1', a.op()), /^Error: unavailable$/);
});

test('a viewer cannot claim and a manual case is not a claim', async (t) => {
  const api = server();
  api.add('c1');
  api.add('c2', { fromSource: false, ownerId: null });
  const viewer = mac(t, api, { id: '1', role: 'viewer' });
  await viewer.sync.sync();
  await assert.rejects(viewer.cases.run('c1', viewer.op()), /sync-read-only/);
  const a = mac(t, api, { id: '2' });
  await a.sync.sync();
  await assert.rejects(a.cases.run('c2', a.op()), /case-changed/);
  assert.deepEqual(claims(api), []);
});

test('Resume moves the run to the clicking Mac, only after the server accepted', async (t) => {
  const api = server();
  const a = mac(t, api, { id: '1', name: 'Ana Lee' });
  const elsewhere = { id: 'device-9', name: 'Old Mac' };
  api.add('c1', {
    status: 'resume',
    ownerId: a.lease.accountId,
    ownerName: 'Ana Lee',
    ownerRevision: 1,
    runDevice: elsewhere,
  });
  await a.ready();
  await a.sync.sync();
  const enqueued = [];
  const queue = new RunQueue({
    cases: a.cases,
    runOne: async () => {
      throw Error('no run in 4b-1');
    },
    missing: async () => undefined,
    context: () => a.context,
    notify() {},
    setTimer: () => () => {},
  });
  queue.enqueue = (id) => enqueued.push(id);

  // Offline: nothing sent, nothing queued.
  const authorize = a.sync.options.transport.authorize;
  a.sync.options.transport.authorize = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(queue.resume('c1', a.op()), /claim-unconfirmed/);
  assert.deepEqual(enqueued, []);
  a.sync.options.transport.authorize = authorize;

  await queue.resume('c1', a.op());
  const [op] = claims(api);
  assert.equal(op.type, 'run-status');
  assert.equal(op.status, 'queued');
  assert.equal(op.expectedStatus, 'resume');
  assert.equal(op.ownerRevision, 1);
  assert.deepEqual(op.device, a.device);
  assert.deepEqual(api.records.get('c1').runDevice, a.device);
  assert.deepEqual(enqueued, ['c1']);
  assert.equal(a.cases.read('c1', a.op()).status, 'queued');
  assert.deepEqual(outbox(a), []);
  // A second click once synced is the same claim, sent once.
  await queue.resume('c1', a.op());
  assert.equal(claims(api).length, 1);
});

test('a lost Resume reply counts once the server shows the run here', async (t) => {
  const api = server();
  const a = mac(t, api, { id: '1' });
  api.add('c1', {
    status: 'resume',
    ownerId: a.lease.accountId,
    ownerName: 'Person 1',
    ownerRevision: 1,
    runDevice: { id: 'device-9', name: 'Old Mac' },
  });
  await a.ready();
  await a.sync.sync();
  let lost = false;
  api.lose = () => !lost && (lost = true);
  await assert.rejects(a.cases.resume('c1', a.op()), /claim-unconfirmed/);
  // Not synced yet: the retry is refused by the server, then the pull shows it.
  await a.cases.resume('c1', a.op());
  assert.deepEqual(api.records.get('c1').runDevice, a.device);
});

test("Resume of a case that is no longer this person's is refused", async (t) => {
  const api = server();
  const a = mac(t, api, { id: '1' });
  api.add('c1', {
    status: 'resume',
    ownerId: a.lease.accountId,
    ownerRevision: 1,
    runDevice: a.device,
  });
  await a.ready();
  await a.sync.sync();
  // Handed to someone else meanwhile.
  Object.assign(api.records.get('c1'), {
    ownerId: '99999999-1111-1111-1111-111111111111',
    ownerRevision: 2,
  });
  await assert.rejects(a.cases.resume('c1', a.op()), /case-changed/);
  assert.equal(a.pulls >= 2, true);
});

test('requestKey reads a team case record', async (t) => {
  const api = server();
  api.add('c1');
  const a = mac(t, api);
  await a.sync.sync();
  assert.equal(a.cases.requestKey('c1', a.op()), 'zd:acme:5');
});

test('the install keeps one random device id; the name is the host name', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'device-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'device-id');
  const first = await installDevice(file, 'Studio');
  assert.match(first.id, /^[a-zA-Z0-9-]{1,64}$/);
  assert.equal(first.name, 'Studio');
  assert.equal((await installDevice(file, 'Studio')).id, first.id);
  await writeFile(file, 'not a valid id!');
  const replaced = await installDevice(file, 'Studio');
  assert.notEqual(replaced.id, first.id);
  assert.equal((await readFile(file, 'utf8')).trim(), replaced.id);
  assert.equal(deviceName('Anas-MacBook.local'), 'Anas-MacBook');
  assert.equal(deviceName(' '), 'Computer');
});

test('auto-run IPC claims in a team and queues only a won run', async (t) => {
  const api = server();
  api.add('c1');
  api.add('c2', { requestKey: 'zd:acme:6' });
  api.add('c3', { requestKey: 'zd:acme:7' });
  api.add('slack', { requestKey: 'sl:T01ABCDEF:C02GHIJKL:1764230400.000100' });
  const a = mac(t, api, { id: '1', name: 'Ana Lee' });
  const b = mac(t, api, { id: '2', name: 'Ben Ode' });
  for (const m of [a, b]) {
    await m.ready();
    await m.sync.sync();
  }
  await a.cases.run('c2', a.op());
  const handlers = new Map();
  const webContents = { mainFrame: {}, getURL: () => 'file:///app/index.html' };
  const enqueued = [];
  const opened = [];
  registerAutoRunIpc(
    { handle: (name, run) => handlers.set(name, run) },
    () => ({ webContents }),
    'file:///app/index.html',
    {
      accounts: {
        snapshot: () => ({ context: b.context, view: {} }),
        assertCurrentContext: (stamp) => b.cases.assertContext(stamp),
      },
      settings: b.settings,
      available: () => b.state.available(),
      models: async () => ({
        selected: model,
        models: [model],
        defaults: { [model.provider]: model },
      }),
      skipped: () => ({}),
      forget: async () => {},
      zendesk: {},
      connections: {},
      cases: b.cases,
      queue: { enqueue: (id) => enqueued.push(id), resume: async () => {} },
      openExternal: async (url) => void opened.push(url),
    },
  );
  const call = (name, caseId) =>
    handlers.get(`auto-run:${name}`)(
      { sender: webContents, senderFrame: webContents.mainFrame },
      { context: b.context, input: { caseId } },
    );
  assert.deepEqual(await call('run', 'c2'), {
    ok: true,
    value: { takenBy: 'Ana Lee' },
  });
  assert.deepEqual(enqueued, []);
  assert.deepEqual(await call('run', 'c1'), {
    ok: true,
    value: { status: 'queued' },
  });
  assert.deepEqual(enqueued, ['c1']);
  assert.equal(
    b.cases.snapshot().cases.find((c) => c.id === 'slack').requestSource,
    'slack',
  );
  assert.equal((await call('open-source', 'slack')).ok, true);
  assert.equal((await call('open-source', 'c1')).ok, true);
  assert.equal((await call('open-source', 'missing')).ok, false);
  assert.deepEqual(opened, [
    'https://slack.com/archives/C02GHIJKL/p1764230400000100',
    'https://acme.zendesk.com/agent/tickets/5',
  ]);
  b.sync.options.transport.authorize = async () => {
    throw new TypeError('fetch failed');
  };
  const offline = await call('dismiss', 'c3');
  assert.equal(offline.ok, false);
  assert.doesNotMatch(offline.error, /\byou\b/i);
  assert.equal(api.records.get('c3').status, 'new');
});

test('a claim that timed out is unconfirmed, not a failure', async (t) => {
  const api = server();
  api.add('c1');
  const a = mac(t, api, { id: '1' });
  await a.ready();
  await a.sync.sync();
  api.refuse = () =>
    new DOMException('The operation timed out.', 'TimeoutError');
  await assert.rejects(a.cases.run('c1', a.op()), /^Error: claim-unconfirmed$/);
});

test("this install's case that already ended is not a won Run", async (t) => {
  const api = server();
  api.add('c1');
  const a = mac(t, api, { id: '1', name: 'Ana Lee' });
  await a.ready();
  await a.sync.sync();
  await a.cases.run('c1', a.op());
  for (const status of ['handoff', 'resume', 'done']) {
    api.records.get('c1').status = status;
    await a.sync.sync();
    await assert.rejects(a.cases.run('c1', a.op()), /case-changed/, status);
  }
  api.records.get('c1').status = 'running';
  await a.sync.sync();
  assert.deepEqual(await a.cases.run('c1', a.op()), { status: 'queued' });
});

test('a read error other than a missing device ID is reported without overwriting storage', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'device-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'device-id');
  await mkdir(file);
  const marker = join(file, 'keep');
  await writeFile(marker, 'keep me');
  await assert.rejects(installDevice(file, 'Studio'), { code: 'EISDIR' });
  assert.equal(await readFile(marker, 'utf8'), 'keep me');
});

test('a member can assign an unowned case to a teammate (T14)', async (t) => {
  const api = server();
  api.add('c1');
  api.add('c2', { status: 'inv', ownerId: 'someone', ownerName: 'Someone' });
  const a = mac(t, api);
  // The server decides; reaching it is what the client must allow.
  api.refuse = () => apiError(409, 'case-changed');
  const handoff = (caseId, n) =>
    a.sync.collaborate({
      id: `${n}0000000-0000-4000-8000-000000000000`,
      caseId,
      type: 'handoff',
      recipientId: '99999999-1111-1111-1111-111111111111',
      ownerRevision: 0,
    });
  await assert.rejects(handoff('c1', 1), { code: 'case-changed' });
  // Someone else's case still cannot be handed to a third person.
  await assert.rejects(handoff('c2', 2), /case-assignment-denied/);
});

test('a chat about a team case reads the synced hand-off', async (t) => {
  const api = server();
  const handoff = { found: ['Two charges'], notDone: [], next: 'Reply' };
  api.add('c1', { status: 'handoff', ownerId: 'sam', handoff });
  const a = mac(t, api);
  await a.sync.sync();
  a.cases.teamChats = { get: () => 'c1', link() {}, chats: () => [] };
  const agent = caseAgent(a.cases, 'chat', a.op());
  const reply = await agent.call('read_case', {}, a.op().signal);
  assert.deepEqual(JSON.parse(reply.content[0].text).handoff, handoff);
});

test('team op omits decision', async (t) => {
  const api = server();
  const a = mac(t, api, { id: '1', name: 'Ana Lee' });
  api.add('c1', {
    status: 'running',
    ownerId: a.lease.accountId,
    ownerName: 'Ana Lee',
    ownerRevision: 1,
    runDevice: a.device,
  });
  await a.ready();
  await a.sync.sync();
  const decision = {
    id: '0b6f3a52-6f7e-4c1a-9d1e-2f3a4b5c6d7e',
    requestType: 'billing',
    conclusion: 'Charged twice',
    confidence: 'high',
    evidence: [],
    notChecked: [],
    options: [
      { id: 'refund', label: 'Refund', reason: 'Duplicate', recommended: true },
      { id: 'wait', label: 'Wait', reason: 'Confirm first' },
    ],
  };
  const handoff = { found: ['Two charges'], notDone: [], next: 'Refund' };
  const given = { ...handoff, decision };
  assert.equal(
    await a.cases.setRunStatus('c1', 'handoff', a.op(), { handoff: given }),
    true,
  );
  const [op] = outbox(a)
    .map((key) => a.rows.get(key))
    .filter((o) => o.type === 'run-status');
  assert.equal(op.status, 'handoff');
  assert.deepEqual(op.handoff, handoff);
  assert.equal('decision' in op.handoff, false);
  // Stripping the op does not change the caller's hand-off.
  assert.deepEqual(given.decision, decision);
});
