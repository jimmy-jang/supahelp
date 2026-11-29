import { useEffect, useState, type ReactNode } from 'react';
import type { Handoff } from '../../../contracts/auto-run';
import { composerState, type CaseRecord } from '../../../contracts/cases';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useAccount } from '../accounts/AccountProvider';
import { useRunActions } from './CasesView';
import {
  handoffTitle,
  limitTitle,
  shownStatus,
  sourceName,
} from './casesModel';
import { StatusPill } from './StatusPill';

// The Auto run cards in a source case's chat (docs/mockups/auto-run.html).
// Hand-off text is model output: it is only ever rendered as React text.
export function RunCards({
  record,
  autoRun,
  provider,
  onDismissed,
}: {
  record: CaseRecord;
  // Run, Dismiss, Resume and Open show only while Auto run is available.
  autoRun: boolean;
  // The Auto run model's provider, when known.
  provider?: string;
  onDismissed: () => void;
}) {
  const { snapshot: account } = useAccount();
  const { busy, error, act } = useRunActions();
  const pending = busy.has(record.id);
  if (!record.fromSource) return null;
  if (record.status === 'new')
    return (
      <Card record={record} title="Nobody has run this yet" error={error}>
        <p className="m-0 text-ink-2">
          Run investigates this request in the background on this Mac with
          read-only tools, then hands it back with what it found and a draft
          reply.
        </p>
        {autoRun && (
          <Actions>
            <Button
              disabled={pending}
              onClick={() => void act(record.id, 'run')}
            >
              <Icon name="bolt" size={14} />
              Run
            </Button>
            <Button
              kind="secondary"
              disabled={pending}
              onClick={() =>
                void act(record.id, 'dismiss').then((ok) => ok && onDismissed())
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
      <Card
        record={record}
        title={limitTitle(provider, account.view?.account.name)}
        error={error}
      >
        <p className="m-0 text-ink-2">
          Resume queues the case again. Try it after the usage limit resets.
        </p>
        {autoRun && (
          <Actions>
            <Button
              disabled={pending}
              onClick={() => void act(record.id, 'resume')}
            >
              Resume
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
    <HandoffCard record={record} handoff={record.handoff} autoRun={autoRun} />
  );
}

function HandoffCard({
  record,
  handoff,
  autoRun,
}: {
  record: CaseRecord;
  handoff: Handoff;
  autoRun: boolean;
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
    <Card record={record} title={handoffTitle(handoff)} error={error}>
      <dl className="m-0 grid grid-cols-[100px_minmax(0,1fr)] gap-x-4 gap-y-1.5 break-words select-text">
        {handoff.found.length > 0 && (
          <Row label="Found">{lines(handoff.found)}</Row>
        )}
        {handoff.notDone.length > 0 && (
          <Row label="Not done">{lines(handoff.notDone)}</Row>
        )}
        {handoff.next && <Row label="Next step">{handoff.next}</Row>}
        {draft && (
          <Row label="Draft reply">
            <div className="rounded-item bg-sunk px-3 py-2.5 whitespace-pre-wrap">
              {draft}
            </div>
          </Row>
        )}
      </dl>
      {(draft || autoRun) && (
        <Actions>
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
          {autoRun && (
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
    <section
      aria-label={title}
      className="flex flex-col gap-2.5 rounded-card bg-surface px-4 py-3.5 shadow-1"
    >
      <div className="flex items-center gap-2.5">
        <StatusPill status={shownStatus(record)} />
        <b className="min-w-0 font-semibold break-words">{title}</b>
      </div>
      {children}
      {error && (
        <p role="alert" className="m-0 text-meta text-bad">
          {error}
        </p>
      )}
    </section>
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
