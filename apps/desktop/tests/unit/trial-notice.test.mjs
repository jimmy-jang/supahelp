import assert from 'node:assert/strict';
import { test } from 'node:test';

const org = {
  id: 'team',
  source: 'trial',
  access: 'active',
  expiresAt: '2026-12-07T12:00:00Z',
};
const now = Date.parse('2026-12-06T12:00:00Z');

test('trial warning is due in the final 24 hours unless a subscription is scheduled', async () => {
  const { trialNoticePhase } =
    await import('../../src/renderer/features/accounts/trial-notice.ts');
  assert.equal(trialNoticePhase(org, now - 1), undefined);
  assert.equal(trialNoticePhase(org, now), 'ending');
  assert.equal(
    trialNoticePhase({ ...org, trialWillRenew: true }, now),
    undefined,
  );
  assert.equal(trialNoticePhase({ ...org, source: 'paid' }, now), undefined);
});

test('after expiration the notice reflects read-only or locked access', async () => {
  const { trialNoticePhase } =
    await import('../../src/renderer/features/accounts/trial-notice.ts');
  const after = Date.parse(org.expiresAt);
  assert.equal(trialNoticePhase(org, after), undefined);
  assert.equal(
    trialNoticePhase({ ...org, access: 'read-only' }, after),
    'read-only',
  );
  assert.equal(trialNoticePhase({ ...org, access: 'locked' }, after), 'locked');
});
