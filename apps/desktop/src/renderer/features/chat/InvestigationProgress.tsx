import type { EvidenceRead, Investigation } from '../../../contracts/chat';
import { ConnectionLogo } from '../../components/ConnectionLogo';
import { DecisionCard } from '../../components/DecisionCard';
import { Icon } from '../../components/Icon';
import { connectionCatalog } from '../../fixtures/connections';
import { toolTitle } from './action-fields';
import { REQUEST_TYPE, shownStep } from './decision-model';

type Shown = ReturnType<typeof shownStep>;
const STEP: Record<Shown, string> = {
  pending: 'Not started',
  active: 'In progress',
  unfinished: 'Not finished',
  done: 'Done',
  skipped: 'Skipped',
};

function StepMark({ status }: { status: Shown }) {
  if (status === 'done')
    return (
      <span className="flex text-ok">
        <Icon name="check" size={14} />
      </span>
    );
  return (
    <span className="grid size-3.5 place-items-center">
      <span
        className={`size-2 rounded-full ${
          status === 'active'
            ? 'bg-busy'
            : status === 'skipped'
              ? 'bg-ink-3'
              : 'border border-ink-3'
        }`}
      />
    </span>
  );
}

export const connectorName = (id: string) =>
  connectionCatalog.find((item) => item.id === id)?.name;

/** The plan Supa is following and every read it made in this chat. */
export function InvestigationProgress({
  investigation,
  reads = [],
  running,
}: {
  investigation: Investigation;
  reads?: EvidenceRead[];
  /** A turn or run is working; otherwise an active step was left unfinished. */
  running: boolean;
}) {
  return (
    <DecisionCard
      label="Investigation plan"
      title={investigation.goal}
      context={REQUEST_TYPE[investigation.requestType]}
    >
      {investigation.steps.length > 0 && (
        <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
          {investigation.steps.map((step, i) => (
            <li key={i} className="flex items-start gap-2">
              <span className="mt-[3px] flex-none">
                <StepMark status={shownStep(step.status, running)} />
              </span>
              <span className="min-w-0 break-words">
                <span className="sr-only">
                  {STEP[shownStep(step.status, running)]}:{' '}
                </span>
                <span
                  className={
                    step.status === 'skipped' ? 'text-ink-3' : undefined
                  }
                >
                  {step.text}
                </span>
                {step.status === 'skipped' && step.note && (
                  <span className="block text-meta text-ink-3">
                    Skipped: {step.note}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
      {reads.length > 0 && (
        <details className="text-meta text-ink-2">
          <summary className="cursor-pointer">
            What Supa checked ({reads.length})
          </summary>
          <ul className="m-0 mt-1.5 flex list-none flex-col gap-2 p-0">
            {reads.map((read) => (
              <li key={read.id} className="flex min-w-0 items-start gap-2">
                <ConnectionLogo
                  id={read.connector}
                  className="mt-0.5 size-3.5 flex-none rounded-[3px]"
                />
                <div className="min-w-0 flex-1 break-words">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-ink">
                      {connectorName(read.connector) ?? read.connector} ·{' '}
                      {toolTitle(read.tool)}
                    </span>
                    {read.record && (
                      <span className="font-mono text-[11.5px] tabular-nums select-text">
                        {read.record}
                      </span>
                    )}
                    <span className="ml-auto text-ink-3">
                      {new Date(read.checkedAt).toLocaleTimeString([], {
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="m-0 select-text">{read.summary}</p>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </DecisionCard>
  );
}
