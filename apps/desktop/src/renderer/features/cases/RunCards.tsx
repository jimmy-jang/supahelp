import { DecisionCard } from '../../components/DecisionCard';
import { useEffect, useState, type ReactNode } from 'react';
import type { Handoff } from '../../../contracts/auto-run';
import {
  assignedNew,
  composerState,
  type CaseRecord,
} from '../../../contracts/cases';
import { Avatar } from '../../components/Avatar';
import { Button } from '../../components/Button';
import { ConnectionLogo } from '../../components/ConnectionLogo';
import { Icon } from '../../components/Icon';
import { useAccount } from '../accounts/AccountProvider';
import { useRunActions } from './CasesView';
import {
  claimControls,
  firstName,
  handoffTitle,
  limitTitle,
  raceBanner,
  runLogTools,
  shownStatus,
  sourceName,
} from './casesModel';
import { StatusPill } from './StatusPill';

// The Autopilot cards in a source case's chat (docs/mockups/auto-run.html).
// Hand-off text is model output: it is only ever rendered as React text.
export function RunCards({
  record,
  autoRun,
  team,
  me,
  canWrite,
  onConnectModel,
  lost,
  showRunLog,
  onContinue,
  onTaken,
  onDismissed,
}: {
  record: CaseRecord;
  // Run, Dismiss and Resume depend on Autopilot availability.
  autoRun: boolean;
  team: boolean;
  // This person: 'local', or the account id in a team.
  me: string;
  // False for a team viewer.
  canWrite: boolean;
  onConnectModel?: () => void;
  // Who claimed this case first, after a lost Run, Dismiss or Resume.
  lost?: string;
  // Show the shared log when the chat does not already show the run's steps.
  showRunLog: boolean;
  // Opens a new chat about the case, where this person may type (T21).
  onContinue?: () => void;
  onTaken: (caseId: string, name: string) => void;
  onDismissed: () => void;
}) {
  const { snapshot: account } = useAccount();
  const { busy, error, act } = useRunActions(onTaken);
  const pending = busy.has(record.id);
  const claim = claimControls(record, {
    team,
    available: autoRun,
    canWrite,
    me,
  });
  if (!record.fromSource) return null;
  const card = () => {
    if (record.status === 'new' && !assignedNew(record))
      return (
        <Card record={record} title="Nobody has run this yet" error={error}>
          <p className="m-0 text-ink-2">
            Run investigates this request in the background on{' '}
            {team
              ? `${firstName(account.view?.account.name)}'s Mac`
              : 'this Mac'}{' '}
            with read-only tools, then hands it back with what it found and a
            draft reply.{team && ' Whoever runs it owns the case.'}
          </p>
          {claim.run && (
            <Actions>
              <Button
                disabled={pending}
                onClick={onConnectModel ?? (() => void act(record.id, 'run'))}
              >
                {!onConnectModel && <Icon name="bolt" size={14} />}
                {onConnectModel ? 'Connect AI model' : 'Run'}
              </Button>
              <Button
                kind="secondary"
                disabled={pending}
                onClick={() =>
                  void act(record.id, 'dismiss').then(
                    (ok) => ok && onDismissed(),
                  )
                }
              >
                Dismiss
              </Button>
              <span className="text-meta text-ink-3">
                Dismiss closes it without a run.
              </span>
            </Actions>
          )}
        </Card>
      );
    if (record.status === 'resume')
      return (
        <Card record={record} title="Resume investigation" error={error}>
          <p className="m-0 text-ink-2">
            {claim.resume && onConnectModel
              ? 'Connect the AI model for Autopilot before resuming.'
              : limitTitle(
                  undefined,
                  team ? record.ownerName : account.view?.account.name,
                )}
          </p>
          {!onConnectModel && (
            <p className="m-0 text-meta text-ink-2">
              Resume queues the case again. Try it after the usage limit resets.
            </p>
          )}
          {claim.resume && (
            <Actions>
              <Button
                disabled={pending}
                onClick={
                  onConnectModel ?? (() => void act(record.id, 'resume'))
                }
              >
                {onConnectModel ? 'Connect AI model' : 'Resume'}
              </Button>
            </Actions>
          )}
        </Card>
      );
    // A queued or running case may still hold an earlier run's hand-off.
    if (composerState(record, autoRun).locked) return null;
    if (!record.handoff)
      return record.status === 'handoff' ? (
        <Card record={record} title="Ready for review" error={error}>
          <p className="m-0 text-ink-2">Review the case and continue here.</p>
        </Card>
      ) : null;
    return (
      <HandoffCard
        record={record}
        handoff={record.handoff}
        canOpen={!!record.requestSource}
        // On the Mac that ran it, the chat already shows the steps.
        tools={showRunLog ? runLogTools(record.runLog) : undefined}
        // A failed Run or Resume stays in view when this card replaces its own.
        actionError={error}
      />
    );
  };
  const body = card();
  const [lead, rest] = lost ? raceBanner(lost) : [];
  return (
    <>
      {lost && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-card bg-attn-soft px-3.5 py-2.5"
        >
          <Avatar name={lost} />
          <span className="min-w-0">
            <b className="font-semibold">{lead}</b> {rest}
          </span>
        </div>
      )}
      {body}
      {/* The card that held the button may be gone by the time it fails. */}
      {error && !body && (
        <p role="alert" className="m-0 text-meta text-bad">
          {error}
        </p>
      )}
      {onContinue && (
        <div>
          <Button kind="secondary" onClick={onContinue}>
            Continue
          </Button>
        </div>
      )}
    </>
  );
}

function HandoffCard({
  record,
  handoff,
  canOpen,
  tools,
  actionError,
}: {
  record: CaseRecord;
  handoff: Handoff;
  canOpen: boolean;
  tools?: ReturnType<typeof runLogTools>;
  actionError: string;
}) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(''), 1600);
    return () => clearTimeout(t);
  }, [note]);
  const source = sourceName(record);
  const draft = handoff.draftReply;
  const decision = handoff.decision;
  const recommended = decision?.options.find((o) => o.recommended);
  const open = async () => {
    setError('');
    const r = await window.supahelp
      .openAutoRunSource(record.id)
      .catch(() => undefined);
    if (!r?.ok) setError(r?.error ?? `${source} could not open. Try again.`);
  };
  const lines = (list: string[]) => (
    <ul className="m-0 list-disc pl-4">
      {list.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ul>
  );
  return (
    <Card
      record={record}
      title={handoffTitle(handoff)}
      error={error || actionError}
    >
      {tools && (
        <details className="text-meta text-ink-2">
          <summary className="cursor-pointer">{tools.title}</summary>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
            {tools.items.map((item, i) => (
              <li key={i} className="flex min-w-0 items-center gap-2">
                <ConnectionLogo
                  id={item.logo}
                  className="size-3.5 rounded-[3px]"
                />
                <span className="min-w-0 truncate font-mono text-[11.5px]">
                  {item.tool}
                </span>
                <span className="ml-auto text-ink-3">
                  {new Date(item.at).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <dl className="m-0 grid grid-cols-[100px_minmax(0,1fr)] gap-x-4 gap-y-1.5 break-words select-text">
        {handoff.found.length > 0 && (
          <Row label="Found">{lines(handoff.found)}</Row>
        )}
        {handoff.notDone.length > 0 && (
          <Row label="Not done">{lines(handoff.notDone)}</Row>
        )}
        {handoff.next && <Row label="Next step">{handoff.next}</Row>}
        {recommended && <Row label="Recommended">{recommended.label}</Row>}
        {draft && (
          <Row label="Draft reply">
            <div className="rounded-item bg-sunk px-3 py-2.5 whitespace-pre-wrap">
              {draft}
            </div>
          </Row>
        )}
      </dl>
      {(draft || canOpen || decision) && (
        <Actions>
          {decision && (
            <Button
              kind="secondary"
              onClick={() => {
                const card = document.getElementById(`decision-${decision.id}`);
                if (!card) return;
                card.focus({ preventScroll: true });
                card.scrollIntoView({ block: 'nearest' });
              }}
            >
              Review decision
            </Button>
          )}
          {draft && (
            <Button
              kind="secondary"
              onClick={() =>
                void navigator.clipboard.writeText(draft).then(
                  () => setNote('Copied'),
                  () => setNote('Couldn’t copy'),
                )
              }
            >
              <Icon name="copy" size={14} />
              Copy reply
            </Button>
          )}
          {canOpen && (
            <Button kind="secondary" onClick={() => void open()}>
              <Icon name="ext" size={14} />
              Open in {source}
            </Button>
          )}
          {note && (
            <span role="status" className="text-meta text-ink-3">
              {note}
            </span>
          )}
        </Actions>
      )}
    </Card>
  );
}

function Card({
  record,
  title,
  error,
  children,
}: {
  record: CaseRecord;
  title: string;
  error: string;
  children: ReactNode;
}) {
  return (
    <DecisionCard
      label={title}
      title={title}
      context={<StatusPill status={shownStatus(record)} />}
      error={error}
    >
      {children}
    </DecisionCard>
  );
}

const Actions = ({ children }: { children: ReactNode }) => (
  <div className="mt-0.5 flex flex-wrap items-center gap-2">{children}</div>
);

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <>
    <dt className="text-ink-3">{label}</dt>
    <dd className="m-0 min-w-0">{children}</dd>
  </>
);
