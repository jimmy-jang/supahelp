import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertTeamCaseTarget } from '../src/main/features/accounts/links.ts';
import { MyWorkService } from '../src/main/features/my-work/service.ts';
import { AccountApiError } from '../src/main/integrations/account-api.ts';
import { visibleWorkPage } from '../src/renderer/features/my-work/model.ts';

const stamp = {
  generation: 1,
  accountId: 'account-a',
  context: {
    kind: 'team',
    organizationId: 'org-a',
    workspaceId: 'workspace-a',
  },
};
const row = {
  organizationId: 'org-a',
  workspaceId: 'workspace-a',
  caseId: 'case-a',
};
const page = {
  rows: [row],
  counts: { 'needs-me': 1, waiting: 0, following: 0, completed: 0 },
  serverTime: new Date().toISOString(),
};
function fixture(listMyWork) {
  let active = true;
  const accounts = {
    assertCurrentContext() {
      if (!active) throw Error('case-context');
    },
    snapshot: () => ({
      view: {
        organizations: [{ id: 'org-a', access: 'active' }],
        workspaces: [
          { id: 'workspace-a', organizationId: 'org-a', role: 'member' },
        ],
      },
    }),
  };
  return {
    service: new MyWorkService(
      accounts,
      { listMyWork },
      () => new AbortController().signal,
    ),
    revoke: () => {
      active = false;
    },
  };
}
test('a response after a workspace or account change never returns previous rows', async () => {
  let reply;
  const { service, revoke } = fixture(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  const loading = service.list(stamp, { bucket: 'needs-me' });
  revoke();
  reply(page);
  await assert.rejects(loading, /case-context/);
});
test('network failures, revocation and older servers have distinct results', async () => {
  for (const [error, state] of [
    [new TypeError('Failed to fetch'), 'offline'],
    [new AccountApiError(403, 'sync-revoked'), 'denied'],
    [new AccountApiError(404, 'not-found'), 'unavailable'],
    [new AccountApiError(503, 'unavailable'), 'error'],
  ]) {
    const { service } = fixture(async () => {
      throw error;
    });
    assert.equal(
      (await service.list(stamp, { bucket: 'needs-me' })).state,
      state,
    );
  }
});
test('stale rows expire and disappear on revocation before a refresh returns', () => {
  const cache = {
    scope: 'A:needs-me',
    page,
    lastSync: 1000,
    retainUntil: 2000,
  };
  const allowed = new Set(['workspace-a']);
  assert.deepEqual(visibleWorkPage(cache, 'A:needs-me', allowed, 1999), page);
  assert.equal(visibleWorkPage(cache, 'A:needs-me', allowed, 2000), undefined);
  assert.equal(
    visibleWorkPage(cache, 'A:needs-me', new Set(), 1500),
    undefined,
  );
  assert.equal(visibleWorkPage(cache, 'B:needs-me', allowed, 1500), undefined);
});

test('opening a My Work row binds the result to its organization, workspace and case', () => {
  const target = { organizationId: 'org-a', workspaceId: 'workspace-a' };
  const view = {
    workspaces: [
      target,
      { organizationId: 'org-b', workspaceId: 'workspace-b' },
    ].map((w) => ({ id: w.workspaceId, organizationId: w.organizationId })),
  };
  const found = { workspaceId: 'workspace-a', caseId: 'case-a' };
  assert.doesNotThrow(() =>
    assertTeamCaseTarget(stamp, view, target, found, 'case-a'),
  );
  assert.throws(
    () =>
      assertTeamCaseTarget(
        stamp,
        view,
        target,
        { ...found, workspaceId: 'workspace-b' },
        'case-a',
      ),
    /no longer have access/,
  );
  assert.throws(
    () => assertTeamCaseTarget(stamp, view, target, found, 'case-b'),
    /no longer have access/,
  );
  assert.throws(
    () =>
      assertTeamCaseTarget(stamp, { workspaces: [] }, target, found, 'case-a'),
    /no longer have access/,
  );
});

test('typed My Work transport uses encoded cursor and workspace scope', async () => {
  const { teamApi } = await import('../src/main/integrations/team-api.ts');
  const id = '165baf66-703c-4f0c-bd12-33a7d41534a0';
  const seen = [];
  const api = teamApi(
    'https://example.test',
    async () => 'session',
    async (url, init) => {
      seen.push({ url: new URL(url), method: init.method });
      return Response.json({
        ok: true,
        value: init.method === 'GET' ? page : null,
      });
    },
  );
  const signal = new AbortController().signal;
  await api.listMyWork(
    id,
    { bucket: 'needs-me', cursor: 'unsafe&cursor' },
    signal,
  );
  assert.equal(seen[0].url.pathname, `/v1/organizations/${id}/my-work`);
  assert.deepEqual(
    [...seen[0].url.searchParams],
    [
      ['bucket', 'needs-me'],
      ['cursor', 'unsafe&cursor'],
    ],
  );
  await api.reviewMyWork(
    id,
    { workspaceId: id, caseId: id, securityGeneration: 0, reviews: [] },
    signal,
  );
  assert.equal(seen[1].method, 'POST');
  await api.lookup(id, signal, id);
  assert.equal(seen[2].url.searchParams.get('workspaceId'), id);
});
