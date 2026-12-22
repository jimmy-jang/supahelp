import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAccountFetch } from '../../../src/main/integrations/account-fetch.ts';
import { AccountApi } from '../../../src/main/integrations/account-api.ts';
import { teamApi } from '../../../src/main/integrations/team-api.ts';

test('account, workspace authorization and My Work share identity check capacity', async () => {
  let active = 0,
    peak = 0;
  const calls = [];
  const request = createAccountFetch(async (url) => {
    calls.push(url);
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return Response.json({ ok: true, value: {} });
  });
  const origin = 'https://example.test';
  const token = async () => 'fixture';
  const team = teamApi(origin, token, request);
  const account = new AccountApi(origin, token, request);
  const id = crypto.randomUUID();
  const signal = new AbortController().signal;
  await Promise.all([
    ...Array.from({ length: 6 }, () => team.authorize(id, signal)),
    account.logout('fixture'),
    team.allNotifications(signal),
    team.listMyWork(id, { bucket: 'needs-me' }, signal),
    team.requestQueue(id, undefined, signal),
  ]);
  assert.equal(peak, 3);
  assert.equal(calls.length, 10);
});

test('cancelled queued calls never reach the network and failures free capacity', async () => {
  const gate = Promise.withResolvers();
  const seen = [];
  const request = createAccountFetch(async (url) => {
    seen.push(url);
    await gate.promise;
    if (url === 'fail') throw Error('offline');
    return new Response();
  });
  const controller = new AbortController();
  const batch = Promise.allSettled(
    ['fail', 'a', 'b', 'cancel', 'next'].map((url) =>
      request(url, url === 'cancel' ? { signal: controller.signal } : {}),
    ),
  );
  controller.abort();
  gate.resolve();
  const results = await batch;
  assert.equal(results[3].reason.name, 'AbortError');
  assert.equal(results[0].reason.message, 'offline');
  assert.deepEqual(seen, ['fail', 'a', 'b', 'next']);
});
