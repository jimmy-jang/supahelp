import type { OrganizationView } from '../../../contracts/accounts';

export function trialNoticePhase(organization: OrganizationView, now: number) {
  if (organization.source !== 'trial' || !organization.expiresAt) return;
  if (organization.access === 'read-only' || organization.access === 'locked')
    return organization.access;

  const remaining = Date.parse(organization.expiresAt) - now;
  if (
    organization.access === 'active' &&
    !organization.trialWillRenew &&
    remaining > 0 &&
    remaining <= 86_400_000
  )
    return 'ending';
}
