import type { Investigation } from '../../../contracts/chat';
import { DecisionCard } from '../../components/DecisionCard';
import { Icon } from '../../components/Icon';
import { connectionCatalog } from '../../fixtures/connections';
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

/** The investigation plan Supa is following. */
export function InvestigationProgress({
  investigation,
  running,
}: {
  investigation: Investigation;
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
    </DecisionCard>
  );
}
