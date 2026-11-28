import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import { caseEnvironment } from '../../support/case-environment.mjs';

const AT = '2026-11-27T10:00:00.000Z';
const LATER = '2026-11-27T11:00:00.000Z';
const END = '2026-11-28T00:00:00.000Z';

// A ready store on a real file, so a second connection can inspect it.
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'store-v6-'));
  const file = join(dir, 'cases.db');
  const s = { file, store: new CaseStore(file) };
  const db = new DatabaseSync(file);
  s.db = db;
  s.version = () => db.prepare('PRAGMA user_version').get().user_version;
  s.reopen = async () => {
    s.store.close();
    s.store = new CaseStore(file);
    await s.store.recover(caseEnvironment().environment.encryption, () => {});
  };
  t.after(() => {
    s.store.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await s.reopen();
  return s;
}

const manual = (store, id = 'manual') =>
  store.insertCase({
    id,
    workspaceId: 'personal',
    title: 'Typed by a person',
    ownerId: 'local',
    ticket: '',
    chatId: `chat-${id}`,
    at: AT,
  });

const request = (id, requestKey = 'zd:acme:1') => ({
  id,
  title: 'Charged twice',
  ticket: 'ZD #1',
  requestKey,
  text: 'I was charged twice.',
  at: AT,
});

test('fresh database reaches version 6', async (t) => {
  const s = await setup(t);
  assert.equal(s.version(), 2);
  s.store.preparePlaybooks();
  assert.equal(s.version(), 6);
  await s.reopen();
  s.store.preparePlaybooks();
  assert.equal(s.version(), 6);
});

test('version 5 database migrates and keeps its cases', async (t) => {
  const s = await setup(t);
  s.db.exec(`
    INSERT INTO cases (id, workspace_id, number, title, status, owner_id,
      ticket, customer_name, created_at, updated_at)
    VALUES ('manual', 'personal', 1, 'Typed by a person', 'new', 'local',
      '', '', '${AT}', '${AT}');
  `);
  // The schema version 5 left behind, including an already converted Playbook.
  s.db.exec(`
    CREATE TABLE playbooks (id TEXT PRIMARY KEY, version INTEGER NOT NULL, value TEXT NOT NULL);
    CREATE TABLE resolutions (id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), value TEXT NOT NULL);
    CREATE TABLE pilot_metrics (id INTEGER PRIMARY KEY CHECK(id = 1), value TEXT NOT NULL);
    PRAGMA user_version = 5;
  `);
  const book = JSON.stringify({
    id: 'book',
    draft: { title: 'Keep', markdown: 'As is' },
  });
  s.db.prepare('INSERT INTO playbooks VALUES (?, ?, ?)').run('book', 1, book);
  await s.reopen();
  const before = s.store.cases();
  // Reads and event-less status writes work before the migration.
  s.store.setStatus('manual', 'new', AT);
  assert.equal(s.version(), 5);

  s.store.preparePlaybooks();
  assert.equal(s.version(), 6);
  assert.deepEqual(s.store.cases(), before);
  assert.equal(s.db.prepare('SELECT value FROM playbooks').get().value, book);
});

test('duplicate request key inserts once', async (t) => {
  const s = await setup(t);
  assert.equal(s.store.insertRequestCase(request('a')), true);
  assert.equal(s.store.insertRequestCase(request('b')), false);
  assert.equal(s.store.cases().length, 1);

  const [kase] = s.store.cases();
  assert.equal(kase.status, 'new');
  assert.equal(kase.fromSource, true);
  assert.equal(kase.ownerId, 'local');
  assert.equal(kase.workspaceId, 'personal');
  assert.equal(kase.number, 1);
  assert.equal(kase.ticket, 'ZD #1');
  assert.deepEqual(
    kase.entries.map((e) => [e.section, e.kind, e.label, e.text]),
    [['problem', 'row', 'Reported', 'I was charged twice.']],
  );
  assert.equal(kase.entries[0].systemOwned, true);
  assert.deepEqual(s.store.events(AT, END), [
    { caseId: 'a', kind: 'received', at: AT },
  ]);

  // A deleted request still holds its key, so it is not imported again.
  s.store.removeCase('a', LATER);
  assert.equal(s.store.caseIdForRequest('zd:acme:1'), 'a');
  assert.equal(s.store.insertRequestCase(request('c')), false);
  assert.equal(s.store.caseIdForRequest('zd:acme:2'), undefined);
});

test('only duplicate keys are swallowed', async (t) => {
  const s = await setup(t);
  s.store.insertRequestCase(request('a'));
  assert.throws(() => s.store.insertRequestCase(request('a', 'zd:acme:2')));
});

test('a manual case is not from a source and has no run fields', async (t) => {
  const s = await setup(t);
  s.store.preparePlaybooks();
  manual(s.store);
  const kase = s.store.case('manual');
  for (const key of ['fromSource', 'handoff', 'runLog', 'runStartedAt'])
    assert.equal(Object.hasOwn(kase, key), false, key);
});

test('a manual case writes received when it is created', async (t) => {
  const s = await setup(t);
  assert.equal(s.version(), 2);
  manual(s.store);
  assert.equal(s.version(), 6);
  assert.deepEqual(s.store.events(AT, END), [
    { caseId: 'manual', kind: 'received', at: AT },
  ]);
  // The case and its event are written together.
  s.db.exec(
    "CREATE TRIGGER boom BEFORE INSERT ON case_events BEGIN SELECT RAISE(ABORT, 'boom'); END",
  );
  assert.throws(() => manual(s.store, 'other'), /boom/);
  assert.equal(s.store.case('other'), undefined);
});

test('events of a deleted case are not returned', async (t) => {
  const s = await setup(t);
  manual(s.store, 'kept');
  manual(s.store, 'removed');
  s.store.removeCase('removed', LATER);
  assert.deepEqual(s.store.events(AT, END), [
    { caseId: 'kept', kind: 'received', at: AT },
  ]);
});

test('resolve and reopen each write one event', async (t) => {
  const s = await setup(t);
  manual(s.store);
  s.store.setResolved('manual', true, AT);
  s.store.setResolved('manual', false, LATER);
  assert.equal(s.store.case('manual').status, 'inv');
  assert.deepEqual(s.store.events(AT, END), [
    { caseId: 'manual', kind: 'received', at: AT },
    { caseId: 'manual', kind: 'resolved', at: AT },
    { caseId: 'manual', kind: 'reopened', at: LATER },
  ]);
  // Half-open range.
  assert.deepEqual(s.store.events(AT, LATER), [
    { caseId: 'manual', kind: 'received', at: AT },
    { caseId: 'manual', kind: 'resolved', at: AT },
  ]);
});

test('setStatus with event is atomic', async (t) => {
  const s = await setup(t);
  manual(s.store);
  s.store.setStatus('manual', 'queued', AT, { kind: 'run', actor: 'local' });
  assert.deepEqual(
    {
      ...s.db
        .prepare("SELECT kind, actor, at FROM case_events WHERE kind = 'run'")
        .get(),
    },
    { kind: 'run', actor: 'local', at: AT },
  );
  s.db.exec(
    "CREATE TRIGGER boom BEFORE INSERT ON case_events BEGIN SELECT RAISE(ABORT, 'boom'); END",
  );
  assert.throws(
    () => s.store.setStatus('manual', 'running', LATER, { kind: 'run' }),
    /boom/,
  );
  assert.equal(s.store.case('manual').status, 'queued');
});

test('run fields are saved and updated one at a time', async (t) => {
  const s = await setup(t);
  manual(s.store);
  const handoff = { found: ['Two charges'], notDone: [], next: 'Refund one' };
  const log = [{ tool: 'get_ticket', at: AT, device: 'Mac' }];
  s.store.setRun('manual', { startedAt: AT });
  s.store.setRun('manual', { handoff, log });
  const kase = s.store.case('manual');
  assert.equal(kase.runStartedAt, AT);
  assert.deepEqual(kase.handoff, handoff);
  assert.deepEqual(kase.runLog, log);
});

test('cursors are kept per source', async (t) => {
  const s = await setup(t);
  assert.equal(s.store.cursor('zendesk-view:acme:1'), undefined);
  s.store.setCursor('zendesk-view:acme:1', AT);
  s.store.setCursor('zendesk-view:acme:1', LATER);
  assert.equal(s.store.cursor('zendesk-view:acme:1'), LATER);
  assert.equal(s.store.cursor('slack-channel:T1:C1'), undefined);
});

test('auto run methods refuse a store that has not been masked', () => {
  const store = new CaseStore(':memory:');
  for (const run of [
    () => store.insertRequestCase(request('a')),
    () => store.setRun('a', {}),
    () => store.caseIdForRequest('zd:acme:1'),
    () => store.events(AT, END),
    () => store.cursor('s'),
    () => store.setCursor('s', AT),
    () => store.setResolved('a', true, AT),
    () => store.setStatus('a', 'queued', AT, { kind: 'run' }),
  ])
    assert.throws(run, /case-masking-required/);
  store.close();
});
