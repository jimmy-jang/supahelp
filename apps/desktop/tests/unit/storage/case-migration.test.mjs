import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import {
  CaseService,
  CHANGED_SINCE,
} from '../../../src/main/features/cases/service.ts';
import {
  caseEnvironment,
  caseOperation,
} from '../../support/case-environment.mjs';

const directory = mkdtempSync(join(tmpdir(), 'supahelp-case-migration-'));
after(() => rmSync(directory, { recursive: true, force: true }));
let serial = 0;
async function legacy() {
  const file = join(directory, `legacy-${serial++}.db`),
    store = new CaseStore(file);
  store.initialize();
  store.insertCase({
    id: 'case-a',
    workspaceId: 'personal',
    ownerId: 'local',
    title: 'Alex Example alex@example.test',
    ticket: 'ZD #123',
    chatId: 'chat-a',
    at: '2026-11-09T00:00:00Z',
  });
  const entry = {
    section: 'findings',
    kind: 'item',
    text: 'Alex Example at 12 Example Road',
    detail: 'Stripe in_1',
    pill: 'Confirmed',
  };
  store.writeEntry({
    caseId: 'case-a',
    entryId: 'entry-a',
    value: entry,
    position: 1,
    version: 1,
    expectedVersion: 0,
    by: 'local',
    at: '2026-11-09T00:00:01Z',
    change: { id: 'change-a' },
  });
  store.writeEntry({
    caseId: 'case-a',
    entryId: 'deleted-a',
    value: { ...entry, text: 'alex@example.test' },
    position: 2,
    version: 1,
    expectedVersion: 0,
    by: 'local',
    at: '2026-11-09T00:00:02Z',
    change: { id: 'change-b' },
  });
  store.writeEntry({
    caseId: 'case-a',
    entryId: 'deleted-a',
    position: 2,
    version: 2,
    expectedVersion: 1,
    by: 'local',
    at: '2026-11-09T00:00:03Z',
    change: { id: 'change-c', before: { ...entry, text: 'alex@example.test' } },
  });
  store.close();
  const db = new DatabaseSync(file);
  db.exec(`
    DROP TABLE resolutions;
    DROP TABLE playbooks;
    DROP TABLE pilot_metrics;
    DROP TABLE case_events;
    DROP TABLE auto_run_cursors;
    DROP TABLE auto_run_seen;
    DROP INDEX cases_request_key;
    ALTER TABLE cases DROP COLUMN from_source;
    ALTER TABLE cases DROP COLUMN request_key;
    ALTER TABLE cases DROP COLUMN run_started_at;
    ALTER TABLE cases DROP COLUMN handoff;
    ALTER TABLE cases DROP COLUMN run_log;
    ALTER TABLE entries DROP COLUMN system_owned;
    ALTER TABLE changes DROP COLUMN applied_version;
    PRAGMA user_version = 1;
  `);
  db.close();
  return file;
}
const open = (file, state = caseEnvironment()) => ({
  ...state,
  service: new CaseService(new CaseStore(file), () => {}, state.environment),
  op: () => caseOperation(state.environment.context()),
});

test('Playbook persistence follows the active connection after opening a legacy database', async (t) => {
  const file = await legacy();
  const a = open(file);
  t.after(() => a.service.close());
  const books = a.service.store.books;
  await a.service.prepare(a.op());
  assert.deepEqual(books.playbooks(), []);
  books.savePlaybook(
    {
      id: 'after-cutover',
      workspaceId: 'personal',
      ownerId: 'local',
      version: 1,
      updatedAt: '2026-11-16T00:00:00Z',
      draft: { title: 'Preserved connection', markdown: 'Safe text' },
    },
    0,
  );
  assert.equal(books.playbooks()[0].id, 'after-cutover');
});

test('v1 migration preserves current, deleted and historical text and local ownership', async () => {
  const file = await legacy();
  const backup = `${file}.recovery.enc`;
  writeFileSync(backup, 'Existing encrypted recovery file');
  const state = caseEnvironment();
  state.environment.encryption = {
    ...state.environment.encryption,
    isEncryptionAvailable: () => false,
  };
  const a = open(file, state);
  assert.deepEqual(a.service.snapshot().cases, []);
  await a.service.prepare(a.op());
  const [c] = a.service.snapshot().cases;
  assert.equal(c.title, 'Alex Example alex@example.test');
  assert.equal(c.id, 'case-a');
  assert.equal(c.ownerId, 'local');
  assert.deepEqual(c.chatIds, ['chat-a']);
  assert.equal(c.number, 1);
  assert.equal(c.createdAt, '2026-11-09T00:00:00Z');
  assert.equal(c.entries[0].text, 'Alex Example at 12 Example Road');
  assert.equal(c.changes.length, 3);
  assert.deepEqual(a.service.undo(c.id, 'change-a', a.op()), {
    error: CHANGED_SINCE,
  });
  a.service.close();
  const db = new DatabaseSync(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
  assert.equal(
    db.prepare('SELECT text FROM entries WHERE id = ?').get('deleted-a').text,
    'alex@example.test',
  );
  assert.ok(
    db.prepare('SELECT deleted_at FROM entries WHERE id = ?').get('deleted-a')
      .deleted_at,
  );
  assert.match(
    db.prepare('SELECT before FROM changes WHERE id = ?').get('change-c')
      .before,
    /alex@example\.test/,
  );
  db.close();
  assert.equal(
    readFileSync(backup, 'utf8'),
    'Existing encrypted recovery file',
  );
});
