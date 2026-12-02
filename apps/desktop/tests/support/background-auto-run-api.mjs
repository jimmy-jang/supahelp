import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export function backgroundAutoRunApi() {
  const account = {
    id: randomUUID(),
    name: 'Fixture Person',
    email: 'fixture@example.test',
  };
  const teams = ['Alpha', 'Beta'].map((name) => {
    const organization = {
      id: randomUUID(),
      name,
      ownerId: account.id,
      access: 'active',
      capacity: 3,
      assigned: 1,
      reserved: 0,
      source: 'pilot',
      expiresAt: null,
    };
    const workspace = {
      id: randomUUID(),
      organizationId: organization.id,
      name,
      role: 'admin',
    };
    return {
      organization,
      workspace,
      records: new Map(),
      seen: new Set(),
      cursor: null,
      sequence: 0,
      epoch: randomUUID(),
      operations: [],
      revoked: false,
    };
  });
  const origin = 'https://workspace-fixture.invalid';
  const source = {
    kind: 'zendesk-view',
    site: 'acme',
    id: 11,
    name: 'Escalations',
  };
  const model = { provider: 'chatgpt', model: 'fixture-model' };
  const ok = (value) => Response.json({ ok: true, value });
  const fail = (status, code) =>
    Response.json({ ok: false, error: { code } }, { status });
  const active = () => teams.filter((team) => !team.revoked);
  return {
    origin,
    teams,
    model,
    source,
    async request(url, input) {
      assert.equal(input.headers.Authorization, 'Bearer fixture-account-token');
      input.signal.throwIfAborted();
      switch (url.pathname) {
        case '/v1/account':
          return ok({
            account,
            organizations: active().map((team) => team.organization),
            workspaces: active().map((team) => team.workspace),
            onboardingCompleted: true,
            featureFlags: { 'release.auto-run': true },
          });
        case '/v1/session/logout':
          return ok({});
        case '/v1/invitations/mine':
          return ok({ invitations: [] });
        case '/v1/notifications':
          return ok({ events: [], preferences: {} });
      }
      const [, id, path] =
        url.pathname.match(/^\/v1\/workspaces\/([^/]+)(\/.*)$/) ?? [];
      const team = teams.find((item) => item.workspace.id === id);
      if (!team) return fail(404, 'not-found');
      if (team.revoked) return fail(403, 'sync-revoked');
      const now = Date.now();
      const lease = {
        accountId: account.id,
        workspaceId: id,
        organizationId: team.organization.id,
        owner: true,
        role: 'admin',
        epoch: team.epoch,
        enrollment: 'a'.repeat(64),
        serverTime: now,
        expiresAt: now + 86400000,
        graceEnd: now + 31 * 86400000,
      };
      const body = input.body && JSON.parse(input.body);
      switch (path) {
        case '/sync/authorize':
          return ok(lease);
        case '/sync/changes':
          return ok({
            lease,
            sequence: team.sequence,
            after: team.sequence,
            done: true,
            documents: [...team.records.values()].map((record) => ({
              id: record.id,
              kind: 'case',
              generation: 1,
              version: record.updatedVersion,
              record,
            })),
            deleted: [],
            quarantined: [],
          });
        case '/auto-run':
          return ok({
            canEdit: true,
            ownerName: account.name,
            settings: { model, sources: [source], version: 1 },
          });
        case '/auto-run/cursors':
          if (body) {
            for (const seen of body.seen ?? []) team.seen.add(seen);
            if (body.cursor) team.cursor = body.cursor;
            return ok({ source: body.source, cursor: team.cursor });
          }
          return ok({ cursor: team.cursor, seen: [...team.seen] });
        case '/sync/operations': {
          const op = body;
          team.operations.push(op);
          let record = team.records.get(op.documentId);
          if (op.type === 'create-case') {
            if (
              [...team.records.values()].some(
                (item) => item.requestKey === op.requestKey,
              )
            )
              return ok({ id: op.id, version: 0, sequence: team.sequence });
            record = {
              id: op.documentId,
              workspaceId: id,
              number: team.records.size + 1,
              title: op.title,
              status: 'new',
              fromSource: true,
              ownerId: null,
              ownerRevision: 0,
              requestKey: op.requestKey,
              ticket: op.ticket,
              customer: { name: '', confirmed: false },
              entries: [],
              changes: [],
              chatIds: [],
              createdAt: op.receivedAt,
              updatedAt: op.receivedAt,
            };
            team.records.set(record.id, record);
          } else if (!record || record.ownerRevision !== op.ownerRevision) {
            return fail(409, 'case-changed');
          } else if (op.type === 'run') {
            if (record.status !== 'new') return fail(409, 'case-taken');
            Object.assign(record, {
              ownerId: account.id,
              ownerName: account.name,
              ownerRevision: 1,
              status: 'queued',
              runDevice: op.device,
            });
          } else if (op.type === 'run-status') {
            if (
              record.status !== op.expectedStatus ||
              record.runDevice.id !== op.device.id
            )
              return fail(409, 'case-changed');
            record.status = op.status;
            if (op.status === 'running')
              record.runStartedAt = new Date(now).toISOString();
            if (op.handoff) record.handoff = op.handoff;
          } else {
            return fail(400, 'invalid-input');
          }
          record.updatedVersion = ++team.sequence;
          return ok({
            id: op.id,
            version: record.updatedVersion,
            sequence: team.sequence,
          });
        }
        default:
          return fail(404, 'not-found');
      }
    },
  };
}
