import { DecisionCard } from '../../components/DecisionCard';
import { useState } from 'react';
import type { Reply } from '../../../contracts/chat';
import type {
  ConnectionAction,
  ZendeskDecision,
} from '../../../contracts/connections';
import { Button } from '../../components/Button';
import { actionFields, toolTitle, type ActionField } from './action-fields';

function Fields({ fields }: { fields: ActionField[] }) {
  return (
    <dl className="m-0 flex flex-col gap-2.5">
      {fields.map((f) => (
        <div key={f.label} className="flex flex-col gap-1">
          <dt className="text-label text-ink-3">{f.label}</dt>
          <dd className="m-0 min-w-0 select-text">
            {f.fields ? (
              <div className="border-l border-line pl-3">
                <Fields fields={f.fields} />
              </div>
            ) : f.items ? (
              <ul className="m-0 list-disc pl-4">
                {f.items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            ) : f.long ? (
              <p className="m-0 max-h-48 overflow-auto rounded-item bg-canvas p-3 whitespace-pre-wrap break-words">
                {f.text}
              </p>
            ) : (
              <span className="break-words">{f.text}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ConnectionReceipts({
  name,
  actions,
  onDecision,
  onReplyOutcome,
}: {
  name: string;
  actions: ConnectionAction[];
  onDecision: (
    id: string,
    decision: 'approve' | 'deny' | 'checked',
  ) => Promise<Reply<void>>;
  onReplyOutcome?: (
    id: string,
    decision: 'reply-found' | 'reply-not-found',
  ) => Promise<Reply<void>>;
}) {
  if (!actions.length) return null;
  return (
    <section aria-label={`${name} actions`} className="flex flex-col gap-3">
      {actions.map((action) => (
        <ConnectionReceipt
          key={action.id}
          {...{ action, name, onDecision, onReplyOutcome }}
        />
      ))}
    </section>
  );
}

function ConnectionReceipt({
  action,
  name,
  onDecision,
  onReplyOutcome,
}: Pick<
  Parameters<typeof ConnectionReceipts>[0],
  'name' | 'onDecision' | 'onReplyOutcome'
> & { action: ConnectionAction }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const decide = async (id: string, decision: ZendeskDecision) => {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      const result = await (decision === 'reply-found' ||
      decision === 'reply-not-found'
        ? onReplyOutcome?.(id, decision)
        : onDecision(id, decision));
      if (!result) return;
      if (!result.ok) setError(result.error);
    } catch {
      setError(
        'The decision could not be delivered. Check the action status before trying again.',
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <DecisionCard
      title={toolTitle(action.tool)}
      status={
        {
          pending: 'Needs approval',
          running: 'Running',
          verified: 'Verified',
          returned: 'Done',
          failed: 'Failed',
          unknown: 'Outcome unknown',
          cancelled: 'Cancelled',
          reviewed: 'Checked by you',
        }[action.status]
      }
      attention={action.status === 'pending' || action.status === 'unknown'}
      context={[name, action.account].filter(Boolean).join(' · ')}
      actionId={action.id}
      busy={pending}
      error={error}
      actions={
        action.status === 'pending' ||
        action.status === 'unknown' ||
        (action.status === 'reviewed' &&
          onReplyOutcome &&
          action.tool === 'reply_to_ticket' &&
          !action.zendeskReview) ? (
          <>
            {' '}
            {action.status === 'pending' && (
              <>
                <Button
                  disabled={pending}
                  onClick={() => decide(action.id, 'approve')}
                >
                  Approve {name} action
                </Button>
                <Button
                  disabled={pending}
                  kind="secondary"
                  onClick={() => decide(action.id, 'deny')}
                >
                  Cancel action
                </Button>
              </>
            )}
            {onReplyOutcome &&
            action.tool === 'reply_to_ticket' &&
            (action.status === 'unknown' ||
              (action.status === 'reviewed' && !action.zendeskReview)) ? (
              <>
                <Button
                  disabled={pending}
                  kind="secondary"
                  onClick={() => void decide(action.id, 'reply-found')}
                >
                  I found the reply in Zendesk
                </Button>
                <Button
                  disabled={pending}
                  kind="secondary"
                  onClick={() => void decide(action.id, 'reply-not-found')}
                >
                  I confirmed it wasn’t posted
                </Button>
              </>
            ) : (
              action.status === 'unknown' && (
                <Button
                  disabled={pending}
                  kind="secondary"
                  onClick={() => decide(action.id, 'checked')}
                >
                  I’ve checked the outcome in {name}
                </Button>
              )
            )}
          </>
        ) : undefined
      }
    >
      <Fields fields={actionFields(action.tool, action.arguments)} />
      <details className="text-meta text-ink-3">
        <summary className="cursor-pointer">Technical details</summary>
        <pre className="mt-2 mb-0 max-h-64 overflow-auto rounded-item bg-canvas p-3 font-mono whitespace-pre-wrap break-words select-text">
          {JSON.stringify(action.arguments, null, 2)}
        </pre>
      </details>
      {action.message && (
        <p className="m-0 text-meta text-ink-2">{action.message}</p>
      )}
    </DecisionCard>
  );
}
