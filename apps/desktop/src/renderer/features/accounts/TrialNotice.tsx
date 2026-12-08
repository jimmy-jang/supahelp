import { useState } from 'react';
import type { AccountView } from '../../../contracts/accounts';
import { Button } from '../../components/Button';
import { Modal } from '../../components/Modal';
import { trialNoticePhase } from './trial-notice';

const readOnly =
  'You can view shared cases and Playbooks. Editing and Auto run pause.';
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
  onBilling(organizationId: string): void;
}) {
  const [closed, setClosed] = useState(() => new Set<string>());
  const now = Date.now();
  for (const organization of view.organizations) {
    const phase = trialNoticePhase(organization, now);
    if (!phase || !organization.expiresAt) continue;
    const key = `supahelp:trial-notice:${view.account.id}:${organization.id}:${organization.expiresAt}:${phase}`;
    if (closed.has(key)) continue;
    try {
      if (localStorage.getItem(key)) continue;
    } catch {
      // Dismissal still works for the current window if storage is unavailable.
    }
    const dismiss = () => {
      setClosed((current) => new Set(current).add(key));
      try {
        localStorage.setItem(key, '1');
      } catch {
        // The window keeps the dismissal in memory.
      }
    };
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
          Your Personal workspace stays available.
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
