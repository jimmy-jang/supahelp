import { DecisionCard } from '../../components/DecisionCard';
import { useEffect, useRef, useState } from 'react';
import type { Conversation, Reply } from '../../../contracts/chat';
import { useAccount } from '../accounts/AccountProvider';
import { Button } from '../../components/Button';
import { reconnectZendesk, useZendesk } from '../settings/useZendesk';

export function CustomerReplyDraft({
  chatId,
  draft,
  busy,
  onConnections,
}: {
  chatId: string;
  draft: NonNullable<Conversation['customerReply']>;
  busy: boolean;
  onConnections: () => void;
}) {
  const { snapshot } = useZendesk();
  const { snapshot: account, isCurrent } = useAccount();
  const [reconnecting, setReconnecting] = useState(false);
  const [edit, setEdit] = useState<{ body: string; version: number }>();
  const [saving, setSaving] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState('');
  const card = useRef<HTMLElement>(null);
  const receipt = snapshot?.actions.find(
    (action) =>
      action.chatId === chatId &&
      action.scope === draft.site &&
      action.tool === 'reply_to_ticket' &&
      action.arguments.ticket_id === draft.ticketId &&
      action.arguments.body === draft.body,
  );
  const posted =
    receipt?.status === 'verified' || receipt?.zendeskReview === 'reply-found';
  const checking =
    receipt?.status === 'unknown' ||
    receipt?.status === 'returned' ||
    (receipt?.status === 'reviewed' && !receipt.zendeskReview);
  const awaitingApproval = receipt?.status === 'pending';
  const running = receipt?.status === 'running';
  const canSend =
    snapshot?.state === 'connected' &&
    snapshot.site === draft.site &&
    snapshot.tools.some((tool) => tool.name === 'reply_to_ticket');
  useEffect(() => {
    if (!reviewing || !awaitingApproval || !receipt) return;
    const actions = card.current
      ?.closest('main')
      ?.querySelectorAll<HTMLElement>('[data-connection-action-id]');
    const pending = Array.from(actions ?? []).find(
      (action) => action.dataset.connectionActionId === receipt.id,
    );
    pending?.scrollIntoView({ block: 'nearest' });
    pending?.querySelector('button')?.focus({ preventScroll: true });
  }, [reviewing, awaitingApproval, receipt]);

  const run = async (
    work: () => Promise<Reply<void>>,
    setPending: (pending: boolean) => void,
  ) => {
    setError('');
    setPending(true);
    try {
      const result = await work();
      if (!result.ok) setError(result.error);
      return result.ok;
    } catch {
      setError('Could not update this reply. Try again.');
      return false;
    } finally {
      setPending(false);
    }
  };

  const canReconnect =
    !!snapshot &&
    snapshot.site === draft.site &&
    (snapshot.state === 'error' || snapshot.state === 'disconnected');
  const reconnect = async () => {
    if (reconnecting) return;
    setError('');
    setReconnecting(true);
    const result = await reconnectZendesk();
    if (!isCurrent(account.context)) return;
    setError(result.error ?? result.message ?? '');
    setReconnecting(false);
  };
  const disabled = busy || saving || reviewing || awaitingApproval || running;
  const request = { chatId, version: draft.version };
  return (
    <DecisionCard
      cardRef={card}
      title="Customer reply draft"
      label="Customer reply draft"
      context={
        <>
          {' '}
          {draft.site.replace(/^https:\/\//, '')} · Ticket #{draft.ticketId} ·
          Public reply ·{' '}
          {posted
            ? 'Posted'
            : checking
              ? 'Check the action receipt'
              : awaitingApproval
                ? 'Needs approval'
                : running
                  ? 'Sending…'
                  : 'Unsent'}
        </>
      }
      busy={saving || reviewing || reconnecting}
      error={error}
      actions={
        (edit || (!posted && !checking)) && (
          <>
            {edit === undefined ? (
              <>
                <Button
                  kind="secondary"
                  disabled={disabled}
                  onClick={() => {
                    setError('');
                    setEdit({ body: draft.body, version: draft.version });
                  }}
                >
                  Edit draft
                </Button>
                {!canSend && snapshot && (
                  <Button
                    disabled={
                      disabled ||
                      reconnecting ||
                      snapshot.state === 'connecting'
                    }
                    onClick={
                      canReconnect ? () => void reconnect() : onConnections
                    }
                  >
                    {reconnecting || snapshot.state === 'connecting'
                      ? 'Connecting…'
                      : canReconnect
                        ? 'Reconnect Zendesk'
                        : 'Open Connections'}
                  </Button>
                )}
                {canSend && (
                  <Button
                    disabled={disabled}
                    onClick={() =>
                      void run(
                        () => window.supahelp.reviewCustomerReply(request),
                        setReviewing,
                      )
                    }
                  >
                    Review and send
                  </Button>
                )}
              </>
            ) : (
              <>
                <Button
                  disabled={disabled || !edit.body.trim()}
                  onClick={async () => {
                    if (
                      await run(
                        () =>
                          window.supahelp.editCustomerReply({
                            chatId,
                            ...edit,
                          }),
                        setSaving,
                      )
                    )
                      setEdit(undefined);
                  }}
                >
                  Save draft
                </Button>
                <Button
                  kind="ghost"
                  disabled={saving}
                  onClick={() => {
                    setError('');
                    setEdit(undefined);
                  }}
                >
                  Cancel
                </Button>
              </>
            )}
          </>
        )
      }
    >
      {edit === undefined ? (
        <p className="m-0 whitespace-pre-wrap break-words select-text">
          {draft.body}
        </p>
      ) : (
        <textarea
          aria-label="Customer reply text"
          rows={6}
          maxLength={12000}
          className="w-full resize-y rounded-item border border-line bg-canvas p-3 text-ink"
          value={edit.body}
          onChange={(event) => setEdit({ ...edit, body: event.target.value })}
        />
      )}
      {!canSend && !posted && !checking && (
        <p className="m-0 text-meta text-ink-2">
          {snapshot
            ? 'Your draft is saved. Connect this Zendesk workspace with reply access to review and send it.'
            : 'Checking Zendesk access…'}
        </p>
      )}
    </DecisionCard>
  );
}
