import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatService } from '../../../src/main/features/chat/service.ts';
import { ChatModels } from '../../../src/main/features/chat/models.ts';
import { readOnlyChats } from '../../../src/main/features/connections/actions.ts';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import {
  caseEnvironment,
  caseOperation,
} from '../../support/case-environment.mjs';

// Replies hang until released, or fail with `fail`.
function setup({ fail } = {}) {
  const opened = [],
    linked = [],
    releases = [];
  const chats = new ChatService(
    {
      open(options, chatId, run) {
        const entry = {
          options,
          chatId,
          run,
          readOnly: readOnlyChats.has(chatId),
          closed: false,
        };
        opened.push(entry);
        return {
          provider: 'claude',
          close() {
            entry.closed = true;
          },
          async *reply(_text, signal) {
            if (fail) throw Error(fail);
            await new Promise((resolve) => {
              releases.push(resolve);
              signal.addEventListener('abort', resolve, { once: true });
            });
            yield { type: 'text', text: 'done' };
          },
        };
      },
      linkCase(chatId, caseId) {
        if (caseId === 'not-mine') throw Error('unknown-case');
        linked.push([chatId, caseId]);
      },
      caseForChat: (chatId) => linked.find(([id]) => id === chatId)?.[1],
    },
    () => {},
  );
  const release = () => releases.splice(0).forEach((resolve) => resolve());
  return { chats, opened, linked, release };
}
const chat = (chats, id) => chats.snapshot().chats.find((c) => c.id === id);
const handOff = async () => {};
const background = (chats, caseId = 'case-1', options = {}) =>
  chats.startBackground({ text: 'Investigate', options, caseId, handOff });
async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error('timed out');
}

test('background chats do not count toward the 5 chat limit', async (t) => {
  const { chats, release } = setup();
  t.after(() => chats.close());
  const runs = Array.from({ length: 5 }, () => background(chats));
  runs.forEach((run) => run.done.catch(() => {}));
  const typed = [];
  for (let i = 0; i < 5; i++) typed.push(chats.send({ text: `typed ${i}` }));
  assert.throws(() => chats.send({ text: 'sixth' }), /session-limit/);
  release();
  await Promise.all(runs.map((run) => run.done));
  // Finished background chats still do not count.
  assert.throws(() => chats.send({ text: 'sixth' }), /session-limit/);
  for (const run of runs) assert.equal(chat(chats, run.id).autoRun, true);
  assert.equal(chat(chats, typed[0]).autoRun, undefined);
});

test('a background chat is linked, read-only and opened without project or confirmation', async (t) => {
  const { chats, opened, linked, release } = setup();
  t.after(() => chats.close());
  const run = background(chats, 'case-1', {
    project: '/Users/someone/code',
    confirmation: 'skip',
    selection: { provider: 'claude', model: 'sonnet' },
    effort: 'high',
  });
  assert.deepEqual(linked, [[run.id, 'case-1']]);
  assert.equal(opened[0].chatId, run.id);
  assert.equal(opened[0].readOnly, true);
  assert.deepEqual(opened[0].options, {
    selection: { provider: 'claude', model: 'sonnet' },
    effort: 'high',
  });
  assert.equal(opened[0].run.handOff, handOff);
  assert.deepEqual(chat(chats, run.id).options, opened[0].options);
  release();
  await run.done;
  // Ending the run keeps the chat read-only.
  assert.ok(readOnlyChats.has(run.id));
  assert.equal(opened[0].closed, true);
});

test('a background chat for a case that cannot be linked is not started', () => {
  const { chats, opened } = setup();
  const before = readOnlyChats.size;
  assert.throws(() => background(chats, 'not-mine'), /unknown-case/);
  assert.equal(opened[0].closed, true);
  assert.equal(chats.snapshot().chats.length, 0);
  assert.equal(readOnlyChats.size, before);
});

test('a provider setup error leaves no linked chat or read-only reservation', () => {
  const linked = [];
  const chats = new ChatService(
    {
      open: () => {
        throw Error('provider setup failed');
      },
      linkCase: (id) => linked.push(id),
    },
    () => {},
  );
  const before = readOnlyChats.size;
  assert.throws(() => background(chats), /provider setup failed/);
  assert.deepEqual(linked, []);
  assert.deepEqual(chats.snapshot().chats, []);
  assert.equal(readOnlyChats.size, before);
});

test('a person sending clears read-only and opens a normal session', async (t) => {
  const { chats, opened, release } = setup();
  t.after(() => chats.close());
  const run = background(chats);
  assert.throws(
    () => chats.send({ chatId: run.id, text: 'me too' }),
    /reply-running/,
  );
  assert.ok(readOnlyChats.has(run.id));
  release();
  await run.done;
  assert.ok(readOnlyChats.has(run.id));
  chats.send({ chatId: run.id, text: 'Please refund it' });
  assert.equal(readOnlyChats.has(run.id), false);
  const second = opened.at(-1);
  assert.equal(second.chatId, run.id);
  assert.equal(second.readOnly, false);
  assert.equal(second.run, undefined);
  assert.equal(chat(chats, run.id).autoRun, true);
  release();
  await until(() => chat(chats, run.id).status === 'idle');
});

test('done rejects with the provider error and the chat keeps the public text', async (t) => {
  const { chats } = setup({ fail: 'claude-limit' });
  t.after(() => chats.close());
  const run = background(chats);
  await assert.rejects(run.done, (error) => {
    assert.equal(error.message, 'claude-limit');
    return true;
  });
  assert.equal(
    chat(chats, run.id).error,
    'Your Claude usage limit has been reached. Try again after it resets.',
  );
});

test('a stopped background run rejects done with reply-stopped', async (t) => {
  const { chats } = setup();
  t.after(() => chats.close());
  const run = background(chats);
  chats.stop(run.id);
  await assert.rejects(run.done, /reply-stopped/);
});

test('refreshTools() keeps a running background turn; refreshTools(id) stops it', async (t) => {
  const { chats, opened, release } = setup();
  t.after(() => chats.close());
  const run = background(chats);
  run.done.catch(() => {});
  const typed = chats.send({ text: 'typed' });
  chats.refreshTools();
  assert.equal(chat(chats, run.id).status, 'running');
  assert.equal(opened[0].closed, false);
  assert.equal(chat(chats, typed).status, 'stopping');
  chats.refreshTools(run.id);
  await assert.rejects(run.done, /reply-stopped/);
  assert.equal(opened[0].closed, true);
  release();
});

test('close({ keepBackground: true }) keeps background runs; close() stops them', async () => {
  const { chats, opened, release } = setup();
  const run = background(chats);
  run.done.catch(() => {});
  const typed = chats.send({ text: 'typed' });
  await chats.close({ keepBackground: true });
  assert.equal(chat(chats, run.id).status, 'running');
  assert.equal(opened[0].closed, false);
  assert.equal(chat(chats, typed).status, 'idle');
  await chats.close();
  await assert.rejects(run.done, /reply-stopped/);
  assert.equal(opened[0].closed, true);
  release();
});

test('a read-only chat never shows an approval card', async (t) => {
  const { chats } = setup();
  t.after(() => chats.close());
  const run = background(chats);
  run.done.catch(() => {});
  assert.equal(
    await chats.requestFileApproval(run.id, {
      tool: 'Edit',
      path: 'a',
      before: 'a',
      after: 'b',
    }),
    false,
  );
  assert.equal(chat(chats, run.id).fileApproval, undefined);
  assert.throws(() =>
    chats.offerResolutionReview(run.id, { id: 'd', version: 1 }),
  );
  assert.throws(() =>
    chats.offerPlaybookAction(run.id, {
      kind: 'publish',
      requestId: 'r',
      playbookId: 'p',
    }),
  );
});

test('a run session gets no file approval callback and no project', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'supahelp-run-models-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const opened = [];
  const claude = {
    status: async () => ({ state: 'ready', model: 'sonnet' }),
    models: async () => [{ value: 'sonnet', displayName: 'Sonnet' }],
    open(model, options, connections, purpose, approve) {
      opened.push({ options, approve });
      return {
        provider: 'claude',
        async *reply() {
          yield { type: 'text', text: 'ok' };
        },
        close() {},
      };
    },
  };
  const models = new ChatModels(join(home, 'models.json'), claude, {
    status: async () => ({ id: 'chatgpt', state: 'missing' }),
  });
  models.configurePlaybooks({}, { requestFileApproval: async () => true });
  for (const run of [undefined, { handOff }]) {
    const session = models.open(
      { project: home, confirmation: 'skip' },
      'chat-1',
      run,
    );
    for await (const _ of session.reply('hi', new AbortController().signal)) {
    }
    session.close();
  }
  assert.equal(typeof opened[0].approve, 'function');
  assert.equal(opened[0].options.project, home);
  assert.equal(opened[1].approve, undefined);
  assert.deepEqual(opened[1].options, {});
});

test('run chats do not count toward the 50 chat cap', async (t) => {
  const { chats, release } = setup();
  t.after(() => chats.close());
  const runs = Array.from({ length: 3 }, () => background(chats));
  release();
  await Promise.all(runs.map((run) => run.done));
  for (let i = 0; i < 50; i++) chats.createLocalChat();
  assert.throws(() => chats.createLocalChat(), /chat-limit/);
});

test('a chat a person took over counts toward the 5 chat limit', async (t) => {
  const { chats, release } = setup();
  t.after(() => chats.close());
  const run = background(chats);
  release();
  await run.done;
  chats.send({ chatId: run.id, text: 'I will take it' });
  for (let i = 0; i < 4; i++) chats.send({ text: `typed ${i}` });
  assert.throws(() => chats.send({ text: 'sixth' }), /session-limit/);
  release();
});

test('removing a run chat drops its read-only entry', async (t) => {
  const { chats, release } = setup();
  t.after(() => chats.close());
  const run = background(chats);
  release();
  await run.done;
  assert.ok(readOnlyChats.has(run.id));
  chats.remove(run.id);
  assert.equal(readOnlyChats.has(run.id), false);
});

test('linkCase links only a case the person can read', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'supahelp-run-link-'));
  const state = caseEnvironment();
  const cases = new CaseService(
    new CaseStore(join(home, 'cases.db')),
    () => {},
    state.environment,
  );
  t.after(async () => {
    cases.close();
    await rm(home, { recursive: true, force: true });
  });
  const caseId = await cases.create(
    { id: 'manual-chat', title: 'Case', messages: [] },
    caseOperation(state.environment.context()),
  );
  const models = new ChatModels(
    join(home, 'models.json'),
    {},
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    cases,
  );
  assert.throws(() => models.linkCase('run-chat', 'missing-case'));
  assert.equal(models.caseForChat('run-chat'), undefined);
  models.linkCase('run-chat', caseId);
  assert.equal(models.caseForChat('run-chat'), caseId);
});

test('a finished background turn closes its session even when its case is gone', async (t) => {
  let closed = 0,
    settle;
  const chats = new ChatService(
    {
      open: () => ({
        provider: 'claude',
        close() {
          closed++;
        },
        async *reply(_text, signal) {
          // Settles late: only after the test lets it, even once aborted.
          await new Promise((resolve) => (settle = resolve));
          if (!signal.aborted) yield { type: 'text', text: 'done' };
        },
      }),
      linkCase() {},
      // An account switch replaced the database: the case is not found.
      caseForChat: () => undefined,
    },
    () => {},
  );
  t.after(() => chats.close());
  const run = background(chats);
  run.done.catch(() => {});
  chats.stop(run.id);
  await new Promise((resolve) => setTimeout(resolve, 10));
  settle();
  await assert.rejects(run.done, /reply-stopped/);
  assert.equal(closed, 1);
  // No session is left for the chat: refreshing it closes nothing more.
  chats.refreshTools(run.id);
  assert.equal(closed, 1);
});

test('a team case links through the background chat itself', async (t) => {
  const { chats, release } = setup();
  t.after(() => chats.close());
  // As models.linkCase reaches teamChats.link for a team case.
  chats.provider.linkCase = (chatId, caseId) =>
    chats.linkTeamCase(chatId, caseId);
  const run = background(chats, 'team-case');
  assert.equal(chats.teamCase(run.id), 'team-case');
  assert.deepEqual(chats.teamCaseChats('team-case'), [run.id]);
  release();
  await run.done;
  // A refused link leaves no chat behind.
  chats.provider.linkCase = () => {
    throw Error('unknown-case');
  };
  const before = chats.snapshot().chats.length;
  assert.throws(() => background(chats, 'not-mine'), /unknown-case/);
  assert.equal(chats.snapshot().chats.length, before);
});
