import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publicCaseError } from '../../../src/main/features/cases/errors.ts';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import { liveStatus } from '../../../src/main/features/cases/status.ts';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import { registerChatIpc } from '../../../src/main/features/chat/ipc.ts';
import {
  caseEnvironment,
  caseOperation,
} from '../../support/case-environment.mjs';

const NOW = '2026-11-27T12:00:00.000Z';
const ARRIVED = '2026-11-27T09:00:00Z';
const HANDOFF = {
  found: ['Two charges for pat@example.com'],
  notDone: ['Did not refund ann@example.com'],
  next: 'Reply to bo@example.com',
  draftReply: 'Hi cy@example.com',
  stoppedReason: 'no-detail',
  stoppedDetail: 'Asked di@example.com',
};
const FOREVER = '2999-01-01T00:00:00.000Z';

function setup(t, site) {
  const { environment } = caseEnvironment();
  if (site) environment.zendeskSubdomain = () => site;
  const s = { emits: 0, site };
  s.cases = new CaseService(
    new CaseStore(':memory:'),
    () => s.emits++,
    environment,
    () => NOW,
  );
  s.op = () => caseOperation(environment.context());
  s.status = (id) => s.cases.read(id, s.op()).status;
  s.kinds = () => s.cases.store.events('', FOREVER).map((e) => e.kind);
  s.intake = (over = {}) =>
    s.cases.intake(
      {
        requestKey: 'zd:acme:48213',
        title: 'Charged twice by pat@example.com',
        ticket: 'ZD #48213',
        text: 'I am pat@example.com and was charged twice.',
        receivedAt: ARRIVED,
        ...over,
      },
      s.op(),
    );
  // A source case taken to the given point of a run.
  s.queued = async () => {
    const { caseId } = await s.intake();
    s.cases.run(caseId, s.op());
    return caseId;
  };
  s.manual = (chatId, text = 'Help') =>
    s.cases.create(
      {
        id: chatId,
        title: 'Typed by a person',
        messages: [{ role: 'user', text }],
      },
      s.op(),
    );
  t.after(() => s.cases.close());
  return s;
}

test('intake masks before storing', async (t) => {
  const s = setup(t);
  const { caseId, created } = await s.intake({
    ticket: 'ZD #48213 pat@example.com',
  });
  assert.equal(created, true);
  const kase = s.cases.read(caseId, s.op());
  assert.doesNotMatch(JSON.stringify(kase), /pat@example\.com/);
  assert.equal(kase.title, 'Charged twice by [EMAIL]');
  assert.equal(kase.ticket, 'ZD #48213 [EMAIL]');
  assert.equal(kase.entries[0].text, 'I am [EMAIL] and was charged twice.');
  assert.equal(kase.fromSource, true);
  assert.equal(kase.status, 'new');
  // The request arrived before Supahelp saw it.
  assert.equal(kase.createdAt, '2026-11-27T09:00:00.000Z');
  assert.equal(s.emits >= 1, true);
});

test('intake keeps one line titles of at most 120 characters', async (t) => {
  const s = setup(t);
  const { caseId } = await s.intake({ title: `Line one\n${'x'.repeat(200)}` });
  const { title } = s.cases.read(caseId, s.op());
  assert.equal(title.length, 120);
  assert.match(title, /^Line one x/);
});

test('intake returns the existing case on a repeated key', async (t) => {
  const s = setup(t);
  const first = await s.intake();
  const emits = s.emits;
  assert.deepEqual(await s.intake({ title: 'Again' }), {
    caseId: first.caseId,
    created: false,
  });
  assert.equal(s.emits, emits);
  assert.equal(s.cases.snapshot().cases.length, 1);
  await assert.rejects(s.intake({ requestKey: 'nope' }), /invalid-entry/);
});

test('run only from new', async (t) => {
  const s = setup(t);
  const { caseId } = await s.intake();
  const emits = s.emits;
  assert.deepEqual(s.cases.run(caseId, s.op()), { status: 'queued' });
  assert.equal(s.status(caseId), 'queued');
  assert.equal(s.emits, emits + 1);
  assert.throws(() => s.cases.run(caseId, s.op()), /case-changed/);
  assert.throws(() => s.cases.dismiss(caseId, s.op()), /case-changed/);
  assert.deepEqual(s.kinds(), ['received', 'run']);
});

test('run and dismiss refuse a manual case stored as new', async (t) => {
  const s = setup(t);
  const id = await s.manual('chat-1');
  assert.equal(s.status(id), 'new');
  assert.throws(() => s.cases.run(id, s.op()), /case-changed/);
  assert.throws(() => s.cases.dismiss(id, s.op()), /case-changed/);
  assert.equal(s.status(id), 'new');
});

// Main has no open list of its own: a list drops what is stored as dismissed.
test('dismissed cases leave open lists', async (t) => {
  const s = setup(t);
  const { caseId } = await s.intake();
  s.cases.linkChat(caseId, 'chat-1', s.op());
  s.cases.liveInputs = () => ({
    actions: [],
    chats: [{ id: 'chat-1', status: 'running' }],
  });
  const emits = s.emits;
  s.cases.dismiss(caseId, s.op());
  assert.equal(s.emits, emits + 1);
  assert.equal(s.cases.snapshot().cases[0].status, 'dismissed');
  assert.throws(() => s.cases.run(caseId, s.op()), /case-changed/);
  assert.throws(() => s.cases.dismiss(caseId, s.op()), /case-changed/);
  assert.deepEqual(s.kinds(), ['received', 'dismissed']);
});

test('a run stores a masked hand-off and log', async (t) => {
  const s = setup(t);
  const id = await s.queued();
  const set = (status, extra) =>
    s.cases.setRunStatus(id, status, s.op(), extra);
  let emits = s.emits;
  assert.equal(await set('running'), true);
  assert.equal(s.emits, ++emits);
  assert.equal(s.cases.read(id, s.op()).runStartedAt, NOW);
  assert.equal(
    await set('handoff', {
      handoff: HANDOFF,
      log: [{ tool: 'get ed@example.com', at: NOW, device: 'fi@example.com' }],
    }),
    true,
  );
  const kase = s.cases.read(id, s.op());
  assert.equal(kase.status, 'handoff');
  assert.doesNotMatch(
    JSON.stringify([kase.handoff, kase.runLog]),
    /@example\.com/,
  );
  assert.equal(kase.handoff.found[0], 'Two charges for [EMAIL]');
  assert.equal(kase.handoff.stoppedReason, 'no-detail');
  assert.deepEqual(kase.runLog, [
    { tool: 'get [EMAIL]', at: NOW, device: '[EMAIL]' },
  ]);
  assert.deepEqual(s.kinds(), ['received', 'run', 'handed_off']);
});

test('masking never pushes a hand-off line over its limit', async (t) => {
  const s = setup(t);
  const id = await s.queued();
  // `a@b.co` (6) becomes `[EMAIL]` (7).
  const line = `${'x'.repeat(493)} a@b.co`;
  await s.cases.setRunStatus(id, 'handoff', s.op(), {
    handoff: { found: [line], notDone: [], next: 'n' },
  });
  assert.equal(s.cases.read(id, s.op()).handoff.found[0].length, 500);
});

test('resume writes an event and running clears the old run', async (t) => {
  const s = setup(t);
  const id = await s.queued();
  const set = (status, extra) =>
    s.cases.setRunStatus(id, status, s.op(), extra);
  await set('running');
  await set('resume', {
    handoff: HANDOFF,
    log: [{ tool: 'get_ticket', at: NOW }],
  });
  await set('queued');
  assert.equal(s.status(id), 'queued');
  assert.ok(s.cases.read(id, s.op()).handoff);
  await set('running');
  const kase = s.cases.read(id, s.op());
  assert.equal(kase.status, 'running');
  assert.equal('handoff' in kase, false);
  assert.equal('runLog' in kase, false);
  assert.deepEqual(s.kinds(), ['received', 'run', 'resume']);
});

test('a finishing run never overwrites a change by a person', async (t) => {
  const s = setup(t);
  const id = await s.queued();
  await s.cases.setRunStatus(id, 'running', s.op());
  // Resolve lands while the hand-off is being masked.
  const finishing = s.cases.setRunStatus(id, 'handoff', s.op(), {
    handoff: HANDOFF,
  });
  s.cases.store.setResolved(id, true, NOW);
  const emits = s.emits;
  assert.equal(await finishing, false);
  assert.equal(await s.cases.setRunStatus(id, 'queued', s.op()), false);
  assert.equal(s.status(id), 'done');
  assert.equal('handoff' in s.cases.read(id, s.op()), false);
  assert.equal(s.emits, emits);
  assert.deepEqual(s.kinds(), ['received', 'run', 'resolved']);
});

test('a run cannot start on a new or dismissed case', async (t) => {
  const s = setup(t);
  const { caseId } = await s.intake();
  assert.equal(await s.cases.setRunStatus(caseId, 'running', s.op()), false);
  s.cases.dismiss(caseId, s.op());
  assert.equal(await s.cases.setRunStatus(caseId, 'queued', s.op()), false);
  assert.equal(s.status(caseId), 'dismissed');
});

test('manual status: not while a run holds it, never back to new', async (t) => {
  const s = setup(t);
  const id = await s.queued();
  const set = (status) => s.cases.setStatus(id, status, s.op());
  // Queued and being started by the queue.
  s.cases.runLive = (caseId) => caseId === id;
  assert.throws(() => set('inv'), /case-changed/);
  s.cases.runLive = () => false;
  await s.cases.setRunStatus(id, 'running', s.op());
  assert.throws(() => set('wcust'), /case-changed/);
  await s.cases.setRunStatus(id, 'resume', s.op());
  let error;
  try {
    set('new');
  } catch (caught) {
    error = caught;
  }
  assert.equal(error.message, 'invalid-case-status');
  assert.equal(publicCaseError(error), 'Choose a valid case workflow status.');
  set('wcust');
  assert.equal(s.status(id), 'wcust');
  // Keeping a case on `new` is not a move back.
  const manual = await s.manual('chat-1');
  assert.deepEqual(s.cases.setStatus(manual, 'new', s.op()), {
    status: 'new',
    pendingSync: false,
  });
});

test('first chat message moves handoff to inv', async (t) => {
  const s = setup(t);
  const id = await s.queued();
  s.cases.linkChat(id, 'chat-1', s.op());
  const handlers = new Map(),
    frame = {},
    webContents = { mainFrame: frame, getURL: () => 'file:///app/index.html' };
  let failing = false;
  registerChatIpc({
    ipcMain: { handle: (name, run) => handlers.set(name, run) },
    getWindow: () => ({ webContents }),
    location: 'file:///app/index.html',
    chats: {
      send: (message) => {
        if (failing) throw Error('reply-running');
        return message.chatId;
      },
    },
    resources: { resolve: () => [], consume() {} },
    sent: (chatId) => s.cases.chatSent(chatId),
  });
  const send = () =>
    handlers.get('chat:send')(
      { sender: webContents, senderFrame: frame },
      { chatId: 'chat-1', text: 'What did you find?' },
    );

  // Only a handed-off case moves.
  assert.equal((await send()).ok, true);
  assert.equal(s.status(id), 'queued');

  await s.cases.setRunStatus(id, 'handoff', s.op(), { handoff: HANDOFF });
  failing = true;
  assert.equal((await send()).ok, false);
  assert.equal(s.status(id), 'handoff');

  failing = false;
  const emits = s.emits;
  assert.deepEqual(await send(), { ok: true, value: 'chat-1' });
  assert.equal(s.status(id), 'inv');
  assert.equal(s.emits, emits + 1);
  // A chat without a case is left alone.
  s.cases.chatSent('chat-other');
});

test('a manual status change also leaves handoff', async (t) => {
  const s = setup(t);
  const id = await s.queued();
  await s.cases.setRunStatus(id, 'handoff', s.op(), { handoff: HANDOFF });
  s.cases.setStatus(id, 'inv', s.op());
  assert.equal(s.status(id), 'inv');
});

test('manual case with ZD #48213 blocks a later intake of zd:acme:48213', async (t) => {
  const s = setup(t, 'acme');
  const id = await s.manual('chat-1', 'Look at ZD #48213');
  assert.deepEqual(await s.intake(), { caseId: id, created: false });
  assert.equal(s.cases.snapshot().cases.length, 1);
  assert.equal(s.cases.read(id, s.op()).fromSource, undefined);
});

test('a manual case after a source case is created without its key', async (t) => {
  const s = setup(t, 'acme');
  const { caseId } = await s.intake();
  const id = await s.manual('chat-1', 'Look at ZD #48213');
  assert.notEqual(id, caseId);
  assert.equal(s.cases.read(id, s.op()).ticket, 'ZD #48213');
  assert.equal(s.cases.store.caseIdForRequest('zd:acme:48213'), caseId);
});

test('a manual case stores no key without a Zendesk site or a safe ticket', async (t) => {
  const none = setup(t);
  await none.manual('chat-1', 'Look at ZD #48213');
  assert.equal((await none.intake()).created, true);

  const s = setup(t, 'acme');
  // A card number is masked before any key is made from it.
  const id = await s.manual('chat-1', 'Order #4111111111111111');
  assert.equal(s.cases.read(id, s.op()).ticket, 'ZD #[CARD]');
  assert.equal(
    s.cases.store.caseIdForRequest('zd:acme:4111111111111111'),
    undefined,
  );
});

test('live status keeps every Auto run status', () => {
  const live = {
    actions: [{ chatId: 'chat-1', status: 'pending' }],
    chats: [{ id: 'chat-1', status: 'running', error: 'boom' }],
  };
  for (const status of ['queued', 'running', 'resume', 'handoff', 'dismissed'])
    assert.equal(
      liveStatus({ id: 'a', status, chatIds: ['chat-1'] }, live),
      status,
    );
});

test('team workspaces have no Auto run yet', async (t) => {
  const s = setup(t);
  const op = {
    ...s.op(),
    context: {
      generation: 1,
      accountId: 'account',
      context: { kind: 'team', organizationId: 'org', workspaceId: 'w' },
    },
  };
  const unavailable = /sync-unavailable-operation/;
  await assert.rejects(
    s.cases.intake(
      {
        requestKey: 'zd:acme:1',
        title: 't',
        ticket: '',
        text: 'x',
        receivedAt: NOW,
      },
      op,
    ),
    unavailable,
  );
  assert.throws(() => s.cases.run('a', op), unavailable);
  assert.throws(() => s.cases.dismiss('a', op), unavailable);
  assert.throws(() => s.cases.markInProgress('a', op), unavailable);
  await assert.rejects(s.cases.setRunStatus('a', 'queued', op), unavailable);
});
