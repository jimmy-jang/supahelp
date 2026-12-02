import assert from 'node:assert/strict';
import test from 'node:test';
import * as workspaces from '../../../src/main/features/sync/workspaces.ts';

test('workspace instances are shared inside one account session and distinct across teams', async () => {
  const instances = [];
  const registry = new workspaces.WorkspaceSync((stamp) => {
    const sync = {
      stamp,
      deactivate: async () => {
        sync.closed = true;
      },
    };
    instances.push(sync);
    return sync;
  });
  const stamp = (workspaceId) => ({
    accountId: 'account',
    generation: 1,
    context: { kind: 'team', organizationId: 'organization', workspaceId },
  });
  const first = registry.get(stamp('first'));
  assert.equal(registry.get(stamp('first')), first);
  assert.notEqual(registry.get(stamp('second')), first);
  assert.equal(instances.length, 2);
  await registry.release(stamp('first'));
  assert.equal(first.closed, true);
  assert.equal(registry.find(stamp('first')), undefined);
  assert.equal(registry.find(stamp('second')).closed, undefined);
  await registry.close();
  assert.equal(instances[1].closed, true);
});
