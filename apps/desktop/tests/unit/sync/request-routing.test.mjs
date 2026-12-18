import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestRoutes } from '../../../src/main/features/chat/request-routing.ts';

const destination = (
  id,
  description,
  responders = [{ id: 'person', name: 'Person' }],
) => ({ id, name: id, description, responders });
const payments = destination(
  'Payments',
  'Duplicate invoice and settlement investigation',
);
const identity = destination('Identity', 'Authentication and session recovery');

test('empty, ambiguous and unavailable destinations leave selection to the user', async () => {
  const context = {
    evidence: [],
    destinations: [payments, identity],
    publications: [],
    precedents: [],
  };
  assert.deepEqual(await suggestRoutes(context), []);
  assert.deepEqual(
    await suggestRoutes({
      ...context,
      evidence: ['Duplicate invoice and authentication session'],
    }),
    [],
  );
  assert.deepEqual(
    await suggestRoutes({
      ...context,
      evidence: ['Duplicate invoice'],
      destinations: [
        destination('Payments', payments.description, []),
        identity,
      ],
      precedents: [
        { destinationId: 'revoked', title: 'Duplicate invoice investigation' },
      ],
    }),
    [],
  );
  assert.deepEqual(
    await suggestRoutes({
      ...context,
      evidence: ['[CARD] [PHONE] [EMAIL]'],
      destinations: [destination('Payments', 'Card and phone verification')],
    }),
    [],
  );
  assert.equal(context.destinations.length, 2);
});

test('a recommendation cites specific evidence and authorized references', async () => {
  const suggestions = await suggestRoutes({
    evidence: ['Duplicate invoice after settlement'],
    destinations: [payments, identity],
    publications: [
      {
        ref: { id: 'guide', version: 2 },
        title: 'Duplicate invoice',
        text: 'Verify settlement before retrying.',
      },
    ],
    precedents: [
      {
        destinationId: 'Payments',
        title: 'Duplicate invoice settlement check',
      },
    ],
  });
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].destinationId, 'Payments');
  assert.deepEqual(
    suggestions[0].evidence.map(({ kind }) => kind),
    ['directory', 'publication', 'precedent'],
  );
});

test('the Desktop drops suggestions from a delayed directory after access changes', async () => {
  const { MyWorkService } =
    await import('../../../src/main/features/my-work/service.ts');
  const context = {
    accountId: 'account',
    generation: 1,
    context: { kind: 'team', organizationId: 'org', workspaceId: 'source' },
  };
  const signal = new AbortController().signal;
  let snapshot = {
    view: {
      organizations: [{ id: 'org', access: 'active' }],
      workspaces: [{ id: 'source', organizationId: 'org', role: 'member' }],
    },
  };
  let finish;
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const service = new MyWorkService(
    {
      assertCurrentContext: () => {},
      snapshot: () => snapshot,
    },
    {
      async publication(_workspaceId, command) {
        assert.deepEqual(command, { action: 'search', query: '' });
        return { items: [] };
      },
      async requestRoutingSource() {
        entered();
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    },
    () => signal,
  );
  const pending = service.suggestRequestRoutes(context, {
    caseId: 'case',
    evidence: ['Duplicate invoice from private@example.test'],
  });
  await started;
  snapshot = { view: { ...snapshot.view, workspaces: [] } };
  finish({ destinations: [payments], precedents: [] });
  await assert.rejects(pending, /source workspace is no longer available/);
});
