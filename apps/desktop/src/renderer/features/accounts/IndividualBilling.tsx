import { Button } from '../../components/Button';
import { Card, Group } from '../settings/parts';
import { formatDate } from '../../app/formatDate';
import { useAccount } from './AccountProvider';

export function IndividualBilling() {
  const { snapshot, busy, run } = useAccount();
  const plan = snapshot.view?.individualBilling;
  if (!snapshot.individualBillingRequired && !plan) return null;
  const now = Date.now();
  const trial = plan?.trialEndsAt && Date.parse(plan.trialEndsAt) > now;
  const team = plan?.teamUntil && Date.parse(plan.teamUntil) > now;
  const paid = plan?.paidUntil && Date.parse(plan.paidUntil) > now;
  const personal = snapshot.context.context.kind === 'personal';
  const online = snapshot.status === 'ready';
  return (
    <Group label="Individual">
      <Card>
        <div className="space-y-3 p-4">
          <div>
            <p className="m-0 font-semibold text-ink">US$9 per month</p>
            <p className="mt-1 mb-0 text-ink-2">
              {!snapshot.context.accountId
                ? 'Sign in to start your 30-day free trial. No card needed.'
                : !plan
                  ? 'Individual billing is unavailable. Refresh access to try again.'
                  : team
                    ? plan?.hasSubscription
                      ? 'Your Team seat covers Personal. Manage Individual to stop the separate renewal.'
                      : 'Your Team seat includes Personal access.'
                    : trial && plan.trialEndsAt
                      ? `Your free trial runs through ${formatDate(plan.trialEndsAt)}.`
                      : paid && plan.paidUntil
                        ? `Your paid access runs through ${formatDate(plan.paidUntil)}.`
                        : snapshot.personalReadOnly
                          ? 'You can read and export saved work. Start a trial or subscribe to create, edit, or use AI.'
                          : 'Personal cases, chats, and Playbooks stay on this computer.'}
            </p>
            {plan?.cancelAtPeriodEnd && (
              <p className="mt-1 mb-0 text-ink-2">Individual renewal is off.</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {!snapshot.context.accountId && (
              <Button
                disabled={busy || snapshot.error?.code === 'not-configured'}
                onClick={() => void run(() => window.supahelp.signInAccount())}
              >
                Sign in
              </Button>
            )}
            {plan && !plan.trialEndsAt && !team && !plan.hasSubscription && (
              <Button
                disabled={busy || !online}
                onClick={() =>
                  void run(() =>
                    window.supahelp.changeIndividualBilling('trial'),
                  )
                }
              >
                Start free trial
              </Button>
            )}
            {plan?.canSubscribe && (
              <Button
                kind={plan.trialEndsAt ? 'primary' : 'secondary'}
                disabled={busy || !online}
                onClick={() =>
                  void run(() =>
                    window.supahelp.changeIndividualBilling('checkout'),
                  )
                }
              >
                Subscribe
              </Button>
            )}
            {plan?.hasSubscription && (
              <Button
                disabled={busy || !online}
                onClick={() =>
                  void run(() =>
                    window.supahelp.changeIndividualBilling('portal'),
                  )
                }
              >
                Manage Individual
              </Button>
            )}
            {snapshot.context.accountId && (
              <Button
                kind="secondary"
                disabled={busy}
                onClick={() => void run(() => window.supahelp.refreshAccount())}
              >
                Refresh access
              </Button>
            )}
            {personal && (
              <Button
                kind="secondary"
                disabled={busy}
                onClick={() =>
                  void run(() => window.supahelp.exportPersonalWork())
                }
              >
                Export Personal work
              </Button>
            )}
          </div>
        </div>
      </Card>
    </Group>
  );
}
