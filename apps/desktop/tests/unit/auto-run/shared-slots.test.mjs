import assert from 'node:assert/strict';
import test from 'node:test';
import * as queue from '../../../src/main/features/auto-run/queue.ts';

test('an investigation frees only its own slot, and wakes other queues', () => {
  const slots = new queue.RunSlots();
  let wakeups = 0;
  const unsubscribe = slots.onAvailable(() => wakeups++);
  const first = slots.tryAcquire();
  const second = slots.tryAcquire();
  const third = slots.tryAcquire();
  assert.ok(first && second && third);
  assert.equal(slots.tryAcquire(), undefined);
  first();
  first();
  assert.equal(wakeups, 1);
  assert.ok(slots.tryAcquire());
  assert.equal(slots.tryAcquire(), undefined);
  unsubscribe();
  second();
  assert.equal(wakeups, 1);
});

test('a provider limit holds its queued cases across workspaces and frees other providers', async () => {
  const slots = new queue.RunSlots();
  const settle = new Map();
  const started = [];
  const status = new Map();
  const until = async (ready) => {
    for (let attempt = 0; attempt < 20; attempt++) {
      if (ready()) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.fail('Expected queues to advance.');
  };
  const make = (workspaceId, provider) =>
    new queue.RunQueue({
      slots,
      context: () => ({
        accountId: 'account',
        generation: 1,
        context: { kind: 'team', workspaceId, organizationId: 'organization' },
      }),
      selection: async () => ({ provider, model: 'fixture' }),
      missing: async (id) =>
        id === 'blocked' ? 'Missing connection' : undefined,
      runOne: async (id, signal) => {
        started.push(id);
        status.set(id, 'running');
        return await new Promise((resolve, reject) => {
          settle.set(id, resolve);
          signal.addEventListener('abort', () => reject(Error('stopped')), {
            once: true,
          });
        });
      },
      cases: {
        runCases: async () => [],
        releaseRuns: () => [],
        read: (id) => ({
          id,
          status: status.get(id),
          ownerId: 'account',
          title: id,
        }),
        setRunStatus: async (id, next) => {
          status.set(id, next);
          return true;
        },
      },
      notify: () => {},
      setTimer: () => () => {},
    });
  const first = make('alpha', 'claude');
  const second = make('beta', 'claude');
  const third = make('gamma', 'chatgpt');
  await Promise.all([first.recover(), second.recover(), third.recover()]);
  try {
    for (const [id, runQueue] of [
      ['blocked', first],
      ['a', first],
      ['b', second],
      ['c', third],
    ]) {
      status.set(id, 'queued');
      runQueue.enqueue(id);
    }
    await until(() => started.length === 3);
    assert.deepEqual(started.toSorted(), ['a', 'b', 'c']);
    for (const [id, runQueue] of [
      ['pending-claude', second],
      ['pending-chatgpt', third],
    ]) {
      status.set(id, 'queued');
      runQueue.enqueue(id);
    }
    assert.equal(started.length, 3);
    settle.get('a')({
      kind: 'limit',
      handoff: { found: [], notDone: [], next: 'Review' },
    });
    await until(() => started.includes('pending-chatgpt'));
    assert.equal(status.get('a'), 'handoff');
    assert.equal(status.get('b'), 'handoff');
    assert.equal(status.get('pending-claude'), 'resume');
    assert.equal(status.get('blocked'), 'resume');
    assert.equal(status.get('c'), 'running');
  } finally {
    await Promise.all([first.close(), second.close(), third.close()]);
  }
});
