import { useEffect, useId, useState, type ReactNode } from 'react';
import type { Decision } from '@supahelp/contracts/auto-run';
import type { ConnectorDraft, Reply } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { DecisionCard } from '../../components/DecisionCard';
import { ActionFields } from './ActionFields';
import { actionFields } from './action-fields';
import {
  canConfirm,
  confirmLabel,
  orderedOptions,
  outcomeText,
  REQUEST_TYPE,
  usesDraft,
} from './decision-model';
import { connectorName } from './InvestigationProgress';

export function DecisionPanel({
  chatId,
  decision,
  draft,
  busy,
}: {
  chatId: string;
  decision: Decision;
  draft?: ConnectorDraft;
  busy: boolean;
}) {
  const options = orderedOptions(decision);
  const [selectedId, setSelectedId] = useState(options[0]?.id);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const reasonId = useId();
  const outcome = decision.outcome;
  const selected =
    options.find((o) => o.id === (outcome ? outcome.optionId : selectedId)) ??
    (outcome ? undefined : options[0]);
  const action = selected?.action;
  const prepared = selected && usesDraft(selected, draft) ? draft : undefined;
  const name = action && connectorName(action.connection);

  // Approval cards already on screen when Confirm was pressed.
  const [approvalsBefore, setApprovalsBefore] = useState<Set<string>>();
  const decided = !!outcome;
  // Confirm resolves only after the approval is answered, so once main has
  // recorded the outcome, focus the approval card as soon as it appears.
  // ponytail: polls for 10 s; pass the new action id back from main if this ever misses.
  useEffect(() => {
    if (!approvalsBefore || !decided) return;
    let tries = 0;
    const timer = setInterval(() => {
      const card = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-connection-action-id]',
        ),
      ].find((item) => !approvalsBefore.has(item.dataset.connectionActionId!));
      if (!card && ++tries < 100) return;
      clearInterval(timer);
      setApprovalsBefore(undefined);
      if (!card) return;
      card.tabIndex = -1;
      card.focus({ preventScroll: true });
      card.scrollIntoView({ block: 'nearest' });
    }, 100);
    return () => clearInterval(timer);
  }, [approvalsBefore, decided]);

  const run = async (call: () => Promise<Reply<void>>) => {
    if (pending) return false;
    setPending(true);
    setError('');
    try {
      const result = await call();
      if (!result.ok) setError(result.error);
      return result.ok;
    } catch {
      setError('Supahelp could not save this. Try again.');
      return false;
    } finally {
      setPending(false);
    }
  };
  const ids = { chatId, decisionId: decision.id };

  const rows: [string, ReactNode][] = [];
  if (decision.rootCause) rows.push(['Root cause', decision.rootCause]);
  if (decision.evidence.length)
    rows.push(['Evidence', <List items={decision.evidence} />]);
  if (decision.notChecked.length)
    rows.push(['Not checked', <List items={decision.notChecked} />]);

  return (
    <DecisionCard
      id={`decision-${decision.id}`}
      tabIndex={-1}
      title={decision.conclusion}
      context={`${REQUEST_TYPE[decision.requestType]} · ${decision.confidence} confidence`}
      status={outcome && outcomeText(outcome, selected)}
      busy={pending}
      error={error}
      actions={
        outcome ? (
          <label className="flex items-center gap-1.5 text-meta text-ink-2">
            <input
              type="checkbox"
              className="size-3.5 accent-[var(--ink)]"
              checked={!!outcome.hadToDig}
              disabled={!!outcome.hadToDig || pending}
              onChange={() => void run(() => window.supahelp.markHadToDig(ids))}
            />
            Had to dig
          </label>
        ) : declining ? (
          <>
            <Button
              disabled={pending}
              onClick={() => {
                if (!reason.trim()) {
                  setReasonError('Write why you are declining.');
                  return;
                }
                void run(() =>
                  window.supahelp.declineDecision({
                    ...ids,
                    reason: reason.trim(),
                  }),
                );
              }}
            >
              Decline
            </Button>
            <Button
              kind="secondary"
              disabled={pending}
              onClick={() => {
                setDeclining(false);
                setReasonError('');
              }}
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button
              disabled={busy || pending || !canConfirm(selected, draft)}
              onClick={() => {
                if (!selected) return;
                if (selected.action)
                  setApprovalsBefore(
                    new Set(
                      [
                        ...document.querySelectorAll<HTMLElement>(
                          '[data-connection-action-id]',
                        ),
                      ].map((card) => card.dataset.connectionActionId!),
                    ),
                  );
                void run(() =>
                  window.supahelp.confirmDecision({
                    ...ids,
                    optionId: selected.id,
                  }),
                ).then((ok) => {
                  if (!ok) setApprovalsBefore(undefined);
                });
              }}
            >
              {selected &&
                confirmLabel(selected, name ? `${name} action` : undefined)}
            </Button>
            <Button
              kind="secondary"
              disabled={pending}
              onClick={() => setDeclining(true)}
            >
              Decline
            </Button>
            <Button
              kind="ghost"
              onClick={() =>
                document
                  .querySelector<HTMLTextAreaElement>('textarea[data-composer]')
                  ?.focus()
              }
            >
              Ask about this
            </Button>
          </>
        )
      }
    >
      {rows.length > 0 && (
        <dl className="m-0 grid grid-cols-[100px_minmax(0,1fr)] gap-x-4 gap-y-1.5 break-words select-text">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-ink-3">{label}</dt>
              <dd className="m-0 min-w-0">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <fieldset
        disabled={!!outcome || pending}
        className="m-0 flex flex-col gap-2 border-0 p-0"
      >
        <legend className="mb-1.5 p-0 text-label text-ink-3">Options</legend>
        {options.map((option) => (
          <label
            key={option.id}
            className="flex items-start gap-2 rounded-item border border-line p-2.5"
          >
            <input
              type="radio"
              className="mt-[3px] accent-[var(--ink)]"
              name={`decision-${decision.id}`}
              checked={selected?.id === option.id}
              onChange={() => setSelectedId(option.id)}
            />
            <span className="min-w-0 break-words">
              <span className="flex flex-wrap items-center gap-x-2">
                <strong>{option.label}</strong>
                {option.recommended && (
                  <span className="rounded-chip bg-sunk px-1.5 text-label text-ink-2">
                    Recommended
                  </span>
                )}
              </span>
              <span className="block text-meta text-ink-2">
                {option.reason}
              </span>
              {option.risk && (
                <span className="block text-meta text-ink-3">
                  Risk: {option.risk}
                </span>
              )}
            </span>
          </label>
        ))}
      </fieldset>
      {prepared ? (
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-label text-ink-3">
            Prepared action · {prepared.destination}
          </p>
          <ActionFields
            fields={actionFields(
              prepared.operation,
              prepared.parameters,
              undefined,
              prepared.connection,
            )}
          />
        </div>
      ) : action && !outcome ? (
        <p className="m-0 text-meta text-ink-2">
          The prepared action changed after this decision. Ask Supa to prepare
          it again.
        </p>
      ) : (
        selected?.reply && (
          <ActionFields
            fields={[
              {
                key: 'reply',
                label: 'Reply',
                text: selected.reply,
                long: true,
              },
            ]}
          />
        )
      )}
      {declining && !outcome && (
        <div className="flex flex-col gap-1">
          <label htmlFor={reasonId} className="text-label text-ink-3">
            Reason for declining
          </label>
          <textarea
            id={reasonId}
            rows={3}
            required
            maxLength={500}
            autoFocus
            aria-invalid={!!reasonError || undefined}
            aria-describedby={reasonError ? `${reasonId}-error` : undefined}
            className="w-full rounded-item border border-line bg-canvas p-2.5"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setReasonError('');
            }}
          />
          {reasonError && (
            <p id={`${reasonId}-error`} role="alert" className="m-0 text-bad">
              {reasonError}
            </p>
          )}
        </div>
      )}
    </DecisionCard>
  );
}

const List = ({ items }: { items: string[] }) => (
  <ul className="m-0 list-disc pl-4">
    {items.map((item, i) => (
      <li key={i}>{item}</li>
    ))}
  </ul>
);
