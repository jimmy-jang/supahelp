import { useState } from 'react';
import type { AccountView } from '../../../contracts/accounts';
import { Button } from '../../components/Button';
import { Modal } from '../../components/Modal';
import { trialNoticePhase } from './trial-notice';

const readOnly =
  'You can view shared cases and Playbooks. Editing and Autopilot pause.';
const endDate = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

export function TrialNotice({
  view,
  onBilling,
}: {
  view: AccountView;
  onBilling(organizationId?: string): void;
}) {
  const [closed, setClosed] = useState(() => new Set<string>());
  const now = Date.now();
  const dismissal = (key: string) => {
    if (closed.has(key)) return;
    try {
      if (localStorage.getItem(key)) return;
    } catch {
      // Dismissal still works for the current window if storage is unavailable.
    }
    return () => {
      setClosed((current) => new Set(current).add(key));
      try {
        localStorage.setItem(key, '1');
      } catch {
        // The window keeps the dismissal in memory.
      }
    };
  };
  const individual = view.individualBilling;
  if (individual?.trialEndsAt) {
    const expiresAt = Date.parse(individual.trialEndsAt);
    const ending = expiresAt > now && expiresAt - now <= 86_400_000;
    const ended =
      expiresAt <= now &&
      (!individual.paidUntil || Date.parse(individual.paidUntil) <= now);
    const teamCovers =
      individual.teamUntil &&
      Date.parse(individual.teamUntil) > Math.max(now, expiresAt);
    const switchingToPaid =
      individual.hasSubscription && !individual.cancelAtPeriodEnd;
    if (!teamCovers && (ending || (ended && !switchingToPaid))) {
      const key = `supahelp:individual-trial-notice:${view.account.id}:${individual.trialEndsAt}:${ending ? 'ending' : 'ended'}`;
      const dismiss = dismissal(key);
      if (dismiss)
        return (
          <Modal
            key={key}
            title={
              ending
                ? 'Your Individual trial ends soon'
                : 'Your Individual trial ended'
            }
            description={
              ending
                ? `Your trial ends ${endDate.format(expiresAt)}. ${switchingToPaid ? 'Your subscription is scheduled to start at US$9/month plus applicable tax.' : 'Afterward, you can read and export saved work. Subscribe to keep creating, editing, and using AI.'}`
                : 'You can read and export saved work. Subscribe to create, edit, and use AI.'
            }
            onCancel={dismiss}
          >
            <div className="mt-5 flex justify-end gap-2">
              <Button kind="secondary" onClick={dismiss}>
                Got it
              </Button>
              <Button
                onClick={() => {
                  dismiss();
                  onBilling();
                }}
              >
                Plan &amp; billing
              </Button>
            </div>
          </Modal>
        );
    }
  }
  for (const organization of view.organizations) {
    const phase = trialNoticePhase(organization, now);
    if (!phase || !organization.expiresAt) continue;
    const key = `supahelp:trial-notice:${view.account.id}:${organization.id}:${organization.expiresAt}:${phase}`;
    const dismiss = dismissal(key);
    if (!dismiss) continue;
    const owner = organization.ownerId === view.account.id;
    const action = owner ? '' : ' Ask your organization owner to subscribe.';
    const description =
      phase === 'ending'
        ? `The trial for ${organization.name} ends ${endDate.format(new Date(organization.expiresAt))}. Without a subscription, Team is read-only for 30 days, then locks. ${readOnly}${action}`
        : phase === 'read-only'
          ? `The trial for ${organization.name} ended. Team is read-only for 30 days from the trial end, then locks. ${readOnly}${action}`
          : `The trial for ${organization.name} ended and Team access is locked. A subscription restores access to shared cases and Playbooks.${action}`;

    return (
      <Modal
        key={key}
        title={
          phase === 'ending'
            ? 'Your Team trial ends soon'
            : 'Your Team trial ended'
        }
        description={description}
        onCancel={dismiss}
      >
        <p className="mt-2 mb-0 text-ink-2">
          {individual
            ? 'Your saved Personal work stays available to read and export.'
            : 'Your Personal workspace stays available.'}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button kind={owner ? 'secondary' : 'primary'} onClick={dismiss}>
            Got it
          </Button>
          {owner && (
            <Button
              onClick={() => {
                dismiss();
                onBilling(organization.id);
              }}
            >
              Plan &amp; billing
            </Button>
          )}
        </div>
      </Modal>
    );
  }
  return null;
}
