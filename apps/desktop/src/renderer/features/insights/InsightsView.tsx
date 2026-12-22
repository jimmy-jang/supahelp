import { useEffect, useState } from 'react';
import type {
  InsightsResult,
  PersonInsights,
  TeamInsights,
} from '../../../contracts/auto-run';
import { Avatar } from '../../components/Avatar';
import { Button } from '../../components/Button';
import { PageSkeleton, SkeletonLine } from '../../components/PageSkeleton';
import { Select } from '../../components/controls';
import { useAccount } from '../accounts/AccountProvider';
import {
  defaultInsightsPreset,
  formatDuration,
  insightsPresets,
  insightsRange,
  resolutionBars,
  personRows,
} from './insightsModel';

const card = 'rounded-card bg-surface shadow-1';
const heading = 'm-0 mt-8 mb-3 text-title font-semibold text-ink';

function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value?: string | number;
  note: string;
}) {
  const loading = value === undefined;
  const textVisibility = loading ? 'invisible' : undefined;
  return (
    <div className={`${card} px-4 py-3.5`}>
      <dt className="relative text-meta text-ink-2">
        <span className={textVisibility}>{label}</span>
        {loading && (
          <SkeletonLine className="absolute top-1.5 left-0 h-2 w-2/3" />
        )}
      </dt>
      <dd className="relative m-0 mt-0.5 text-[22px] font-semibold tabular-nums">
        {value ?? '\u00a0'}
        {loading && (
          <SkeletonLine className="absolute top-2 left-0 h-4 w-2/5" />
        )}
      </dd>
      <dd className="relative m-0 text-meta text-ink-3">
        <span className={textVisibility}>{note}</span>
        {loading && (
          <SkeletonLine className="absolute top-1.5 left-0 h-2 w-5/6" />
        )}
      </dd>
    </div>
  );
}

const weekLabel = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  });

const COLUMNS = [
  'Runs',
  'Resolved',
  'Median time to Run',
  'Median time to hand off',
  'Median time to resolve',
  'Reopened',
];

function ByPerson({ people }: { people: PersonInsights[] }) {
  return (
    <>
      <h2 className={heading}>By person</h2>
      <div className={`${card} overflow-x-auto`}>
        <table className="w-full border-collapse tabular-nums">
          <thead>
            <tr className="border-b border-line text-meta text-ink-3">
              <th scope="col" className="px-4 py-2 text-left font-medium">
                Person
              </th>
              {COLUMNS.map((column) => (
                <th
                  key={column}
                  scope="col"
                  className="px-4 py-2 text-right font-medium"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {personRows(people).map((row) => (
              <tr key={row.id}>
                <th scope="row" className="px-4 py-2.5 text-left font-normal">
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <Avatar name={row.name} />
                    {row.name}
                  </span>
                </th>
                {row.cells.map((cell, i) => (
                  <td
                    key={COLUMNS[i]}
                    className="px-4 py-2.5 text-right whitespace-nowrap"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Summary({ value }: { value?: InsightsResult }) {
  return (
    <>
      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
        <Stat
          label="Cases resolved"
          value={value?.resolved}
          note="Marked Resolved in Supahelp"
        />
        <Stat
          label="Median time to Run"
          value={value && formatDuration(value.medianToRun)}
          note="Request arrives → Run clicked"
        />
        <Stat
          label="Median time to hand off"
          value={value && formatDuration(value.medianToHandoff)}
          note="Run clicked → hand-off"
        />
        <Stat
          label="Median time to resolve"
          value={value && formatDuration(value.medianToResolve)}
          note="Request arrives → Resolved"
        />
        <Stat
          label="Reopened"
          value={value?.reopened}
          note={
            value?.resolved
              ? `${((value.reopened / value.resolved) * 100).toFixed(1)}% of resolved cases`
              : 'Resolved, then reopened'
          }
        />
      </dl>

      <h2 className={heading}>Median time to resolve, by how it was worked</h2>
      <dl className="m-0 grid grid-cols-2 gap-3">
        <Stat
          label="Autopilot"
          value={value && formatDuration(value.medianToResolveAutoRun)}
          note="Cases where Run was clicked"
        />
        <Stat
          label="By hand"
          value={value && formatDuration(value.medianToResolveManual)}
          note="Cases where Run was never clicked"
        />
      </dl>
      {value?.decisions && <Decisions value={value.decisions} />}
    </>
  );
}

// "Accepted" is choosing the recommended option, not a completed write.
function Decisions({
  value: d,
}: {
  value: NonNullable<InsightsResult['decisions']>;
}) {
  return (
    <p className="m-0 mt-3 text-meta text-ink-2 tabular-nums">
      Hand-offs with a decision: {d.decisionReady} of {d.handedOff} ·
      Recommended option chosen: {d.accepted} · Another option: {d.other} ·
      Declined: {d.declined} · Had to dig further: {d.hadToDig}
    </p>
  );
}

function Numbers({ value }: { value: InsightsResult | TeamInsights }) {
  const bars = resolutionBars(value.perWeek);
  const most = Math.max(1, ...bars.map((bar) => bar.resolved));
  return (
    <>
      <Summary value={value} />
      {bars.length > 1 && (
        <>
          <h2 className={heading}>
            {bars.length < value.perWeek.length
              ? 'Cases resolved per 4 weeks'
              : 'Cases resolved per week'}
          </h2>
          <ol
            className={`${card} m-0 flex h-44 list-none gap-3 overflow-x-auto px-4 pt-3 pb-2`}
          >
            {bars.map((bar) => (
              <li
                key={bar.week}
                className="flex min-w-10 flex-1 flex-col text-center"
              >
                <div className="flex min-h-0 flex-1 flex-col justify-end border-b border-line">
                  <span className="pb-1 text-meta text-ink-2 tabular-nums">
                    {bar.resolved}
                  </span>
                  {/* Leave room for the count above the tallest bar. */}
                  <i
                    aria-hidden
                    className="block rounded-t-[4px] bg-busy"
                    style={{ height: `${(bar.resolved / most) * 80}%` }}
                  />
                </div>
                <span className="pt-1.5 text-label whitespace-nowrap text-ink-3">
                  {weekLabel(bar.week)}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
      {'perPerson' in value && value.perPerson.length > 0 && (
        <ByPerson people={value.perPerson} />
      )}
    </>
  );
}

// The rail's Insights view (docs/mockups/auto-run.html): this Mac's numbers in
// Personal, the server's in a team. Keyed by the account context, so another
// account never sees these numbers.
export function InsightsView() {
  const { snapshot, isCurrent } = useAccount();
  const [preset, setPreset] = useState(defaultInsightsPreset);
  const [value, setValue] = useState<InsightsResult | TeamInsights>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const context = snapshot.context;
    let active = true;
    void window.supahelp
      .getInsights(insightsRange(preset, Date.now()))
      .then((r) => {
        if (!active || !isCurrent(context)) return;
        if (r.ok) setValue(r.value);
        else setError(r.error);
      })
      .catch(() => {
        if (active && isCurrent(context))
          setError('Insights could not load. Try again.');
      });
    return () => {
      active = false;
    };
  }, [preset, snapshot.context.generation, attempt]);

  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[960px] px-6 pt-2 pb-10">
        <div className="mb-4">
          <Select
            label="Date range"
            options={insightsPresets}
            value={preset}
            onChange={(next) => {
              if (next === preset) return;
              setValue(undefined);
              setError('');
              setPreset(next);
            }}
          />
        </div>
        {error ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="m-0 text-bad">
              {error}
            </p>
            <Button
              kind="secondary"
              onClick={() => {
                setError('');
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          </div>
        ) : value ? (
          <Numbers value={value} />
        ) : (
          <PageSkeleton label="Loading insights…">
            <Summary />
          </PageSkeleton>
        )}
      </div>
    </div>
  );
}
