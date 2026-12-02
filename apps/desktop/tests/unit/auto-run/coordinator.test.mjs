import assert from 'node:assert/strict';
import test from 'node:test';
import * as autoRun from '../../../src/main/features/auto-run/coordinator.ts';

test('opens unvisited teams and preserves their queues across navigation', async () => {
  const principal = 'member';
  const calls = [];
  const released = [];
  const coordinator = new autoRun.AutoRunCoordinator({
    context: (context) => ({ accountId: principal, generation: -1, context }),
    create: (context) => {
      const id = context.context.workspaceId ?? 'personal';
      return {
        context,
        state: { available: () => id !== 'disabled', refresh: async () => {} },
        intake: { start: () => calls.push(['poll', id]), stop: () => {} },
        queue: {
          recover: async () => calls.push(['recover', id]),
          close: async () => false,
        },
        sync:
          id === 'personal'
            ? undefined
            : {
                activate: async () => {},
                sync: async () => {},
                guard: () => {},
              },
      };
    },
    release: async (stamp, revoke) =>
      released.push([stamp.context.workspaceId, revoke]),
  });
  const org = (id) => ({ id, access: 'active' });
  const team = (id, organizationId) => ({ id, organizationId });
  const view = {
    account: { id: principal },
    organizations: [org('a'), org('b')],
    workspaces: [team('first', 'a'), team('other', 'b'), team('disabled', 'b')],
  };
  const personal = { kind: 'personal' };
  const other = { kind: 'team', organizationId: 'b', workspaceId: 'other' };
  await coordinator.reconcile({ context: { context: personal }, view });
  const retained = coordinator.scope(other);
  assert.ok(retained);
  assert.deepEqual(
    calls.filter(([kind]) => kind === 'poll').map(([, id]) => id),
    ['personal', 'first', 'other'],
  );
  await coordinator.reconcile({ context: { context: other }, view });
  assert.equal(coordinator.scope(other), retained);
  assert.equal(calls.length, 6);
  await coordinator.reconcile({
    context: { context: personal },
    view: { ...view, organizations: [org('a'), { id: 'b', access: 'locked' }] },
  });
  assert.equal(coordinator.scope(other), undefined);
  assert.deepEqual(released, [
    ['other', false],
    ['disabled', false],
  ]);
  await coordinator.close('quit');
});

test('a Team removed during activation cannot start intake when the response arrives', async () => {
  let finishActivation;
  const activation = new Promise((resolve) => {
    finishActivation = resolve;
  });
  const events = [];
  const context = { kind: 'personal' };
  const team = { kind: 'team', workspaceId: 'removed', organizationId: 'org' };
  const coordinator = new autoRun.AutoRunCoordinator({
    context: (value) => ({
      accountId: 'account',
      generation: -1,
      context: value,
    }),
    create: (stamp) => ({
      context: stamp,
      state: { available: () => true, refresh: async () => {} },
      sync:
        stamp.context.kind === 'team'
          ? { activate: () => activation, guard: () => {} }
          : undefined,
      intake: {
        start: () => events.push(['start', stamp.context.kind]),
        stop: () => {},
      },
      queue: { recover: async () => {}, close: async () => false },
    }),
    release: async (stamp, revoke) =>
      events.push(['release', stamp.context.kind, revoke]),
  });
  const view = {
    account: { id: 'account' },
    organizations: [{ id: 'org', access: 'active' }],
    workspaces: [{ id: 'removed', organizationId: 'org' }],
  };
  const reconciling = coordinator.reconcile({ context: { context }, view });
  assert.ok(coordinator.scope(team));
  await coordinator.reconcile({
    context: { context },
    view: { ...view, workspaces: [] },
  });
  finishActivation();
  await reconciling;
  assert.equal(coordinator.scope(team), undefined);
  assert.ok(
    events.some(
      ([action, kind, revoked]) =>
        action === 'release' && kind === 'team' && revoked,
    ),
  );
  assert.ok(
    !events.some(([action, kind]) => action === 'start' && kind === 'team'),
  );
  await coordinator.close('quit');
});
