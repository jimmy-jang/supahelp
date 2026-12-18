import type { TransferCommand, TransferOffer } from '@supahelp/contracts/sync';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ContextStamp } from '../../../contracts/accounts';
import type { TransferList } from '../../../contracts/sync';
import { formatDateTime } from '../../app/formatDate';
import { Button } from '../../components/Button';
import { useAccount } from '../accounts/AccountProvider';

const labels: Record<TransferOffer['status'], string> = {
  pending: 'Awaiting acceptance',
  accepted: 'Accepted',
  declined: 'Declined',
  cancelled: 'Cancelled',
  expired: 'Expired',
  invalidated: 'No longer available',
};

type CaseOffer = {
  id: string;
  workspaceId: string;
  ownerRevision: number;
  recipients: { id: string; name: string }[];
};

export function OwnershipTransfers({
  context,
  kase,
  canWrite,
  changed,
}: {
  context: ContextStamp;
  kase?: CaseOffer;
  canWrite: boolean;
  changed?(): void;
}) {
  const { isCurrent } = useAccount();
  const [list, setList] = useState<TransferList>();
  const [recipient, setRecipient] = useState('');
  const [selected, setSelected] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  const latest = useRef(0);
  const offerAttempt = useRef<{ key: string; id: string } | undefined>(
    undefined,
  );
  const caseId = kase?.id;
  const load = useCallback(async () => {
    const run = ++latest.current;
    try {
      const reply = await window.supahelp.listTransfers(context, caseId);
      if (mounted.current && run === latest.current && isCurrent(context))
        setList(reply.ok ? reply.value : undefined);
    } catch {
      if (mounted.current && run === latest.current && isCurrent(context))
        setList(undefined);
    }
  }, [context, caseId, isCurrent]);
  useEffect(() => {
    mounted.current = true;
    const refresh = () => {
      if (!pending.current) void load();
    };
    refresh();
    const interval = window.setInterval(refresh, 15_000);
    window.addEventListener('focus', refresh);
    return () => {
      mounted.current = false;
      latest.current++;
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
    };
  }, [load]);
  const hasPending = list?.offers.some(({ status }) => status === 'pending');
  const canOffer =
    list?.enabled && canWrite && !!kase?.recipients.length && !hasPending;
  if (!canOffer && !list?.offers.length && !error) return null;

  async function save(
    operation: () => Promise<{ ok: true } | { ok: false; error: string }>,
    accepted = false,
  ) {
    if (pending.current || !isCurrent(context)) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const reply = await operation();
      if (!mounted.current || !isCurrent(context)) return;
      if (!reply.ok) setError(reply.error);
      else {
        setSelected(undefined);
        setRecipient('');
        offerAttempt.current = undefined;
        if (accepted) void window.supahelp.syncNow(context).catch(() => {});
        changed?.();
      }
      await load();
    } catch {
      if (mounted.current && isCurrent(context))
        setError('The update could not be confirmed. Refresh or retry.');
    } finally {
      pending.current = false;
      if (mounted.current && isCurrent(context)) setBusy(false);
    }
  }

  const submit = (offer: TransferOffer, action: TransferCommand['action']) =>
    void save(
      () =>
        window.supahelp.updateTransfer(context, {
          id: offer.id,
          expectedOwnerRevision: offer.ownerRevision,
          ...(action === 'accept' ? { action, confirmed: true } : { action }),
        }),
      action === 'accept',
    );

  const content = (
    <section
      aria-label="Ownership transfers"
      className="mt-3 grid gap-2 text-body"
    >
      <h3 className="m-0 text-body font-medium">Ownership transfers</h3>
      {list?.offers.map((offer) => (
        <div
          key={offer.id}
          className="grid gap-2 rounded-item border border-line p-2.5 wrap-anywhere"
        >
          <div>
            {!kase && <b className="block font-medium">{offer.title}</b>}
            <span>
              {offer.direction === 'incoming'
                ? `From ${offer.fromName}`
                : `To ${offer.toName}`}
            </span>
            <span className="text-meta text-ink-2">
              {' '}
              · {labels[offer.status]}
            </span>
            {offer.status === 'pending' && (
              <span className="block text-meta text-ink-2">
                Expires {formatDateTime(offer.expiresAt)}
              </span>
            )}
          </div>
          {offer.status === 'pending' &&
            canWrite &&
            (offer.direction === 'outgoing' ? (
              <div>
                <Button
                  kind="ghost"
                  disabled={busy}
                  onClick={() => submit(offer, 'cancel')}
                >
                  Cancel ownership offer
                </Button>
              </div>
            ) : selected === offer.id ? (
              <>
                <p className="m-0 text-meta text-ink-2">
                  Accept if you can continue customer follow-up using your own
                  access. You will own this case and its outstanding requests.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    onClick={() => submit(offer, 'accept')}
                  >
                    Confirm acceptance
                  </Button>
                  <Button
                    kind="ghost"
                    disabled={busy}
                    onClick={() => setSelected(undefined)}
                  >
                    Back
                  </Button>
                </div>
              </>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  kind="secondary"
                  disabled={busy}
                  onClick={() => setSelected(offer.id)}
                >
                  Accept ownership
                </Button>
                <Button
                  kind="ghost"
                  disabled={busy}
                  onClick={() => submit(offer, 'decline')}
                >
                  Decline
                </Button>
              </div>
            ))}
        </div>
      ))}
      {canOffer && kase && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!kase.recipients.some(({ id }) => id === recipient)) return;
            const key = JSON.stringify([
              kase.id,
              kase.ownerRevision,
              recipient,
            ]);
            if (offerAttempt.current?.key !== key)
              offerAttempt.current = { key, id: crypto.randomUUID() };
            const commandId = offerAttempt.current.id;
            void save(() =>
              window.supahelp.offerTransfer(context, {
                commandId,
                recipientId: recipient,
                expectedOwnerRevision: kase.ownerRevision,
                caseId: kase.id,
                workspaceId: kase.workspaceId,
              }),
            );
          }}
        >
          <label className="grid gap-1 text-meta text-ink-2">
            Offer ownership to
            <select
              value={recipient}
              onChange={(event) => setRecipient(event.target.value)}
              required
              className="rounded-item border border-line bg-surface p-1.5 text-body text-ink"
            >
              <option value="">Choose a teammate</option>
              {kase.recipients.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" kind="secondary" disabled={!recipient || busy}>
            Offer ownership
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="m-0 text-meta text-bad">
          {error}
        </p>
      )}
    </section>
  );
  return kase ? (
    content
  ) : (
    <details className="mt-2 rounded-item border border-line px-3 py-2">
      <summary className="cursor-pointer text-body font-medium">
        Ownership transfers
        {hasPending
          ? ` · ${list?.offers.filter(({ status }) => status === 'pending').length} pending`
          : ''}
      </summary>
      <div className="max-h-48 overflow-y-auto">{content}</div>
    </details>
  );
}
