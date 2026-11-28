import { useEffect, useState } from 'react';
import type { InsightsResult } from '../../../contracts/auto-run';
import { useAccount } from '../accounts/AccountProvider';
import { formatDuration } from './insightsModel';

const DAY = 24 * 60 * 60 * 1000;
const WEEKS = 4;
const card = 'rounded-card bg-surface shadow-1';
const heading = 'm-0 mt-8 mb-3 text-title font-semibold text-ink';

const DEFINITIONS = [
  [
    'Cases resolved',
    'Cases whose status changed to Resolved in this period. A case resolved twice counts once.',
  ],
  ['Time to Run', 'From the request arriving to someone clicking Run.'],
  ['Time to hand off', 'From Run to the hand-off.'],
  [
    'Time to resolve',
    'From the request arriving to Resolved. Includes time waiting for the customer. A case created by hand arrives when it is created.',
  ],
  [
    'Auto run and By hand',
    'Time to resolve, split into cases where Run was clicked and cases where it never was.',
  ],
  ['Reopened', 'Cases resolved in this period that were reopened afterwards.'],
  [
    'Resolved per week',
    'Seven-day spans ending now, labelled by their first day. A case counts once, at its first Resolved in this period.',
  ],
  [
    'Medians',
    'The middle value of the times that ended in this period. "—" means there is none.',
  ],
  [
    'Not counted',
    'Dismissed cases, removed cases and anything Supahelp did not record.',
  ],
];

function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value: string | number;
  note: string;
}) {
  return (
    <div className={`${card} px-4 py-3.5`}>
      <dt className="text-meta text-ink-2">{label}</dt>
      <dd className="m-0 mt-0.5 text-[22px] font-semibold tabular-nums">
        {value}
      </dd>
      <dd className="m-0 text-meta text-ink-3">{note}</dd>
    </div>
  );
}

const weekLabel = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  });

function Numbers({ value }: { value: InsightsResult }) {
  const most = Math.max(1, ...value.perWeek.map((w) => w.resolved));
  return (
    <>
      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
        <Stat
          label="Cases resolved"
          value={value.resolved}
          note="Marked Resolved in Supahelp"
        />
        <Stat
          label="Median time to Run"
          value={formatDuration(value.medianToRun)}
          note="Request arrives → Run clicked"
        />
        <Stat
          label="Median time to hand off"
          value={formatDuration(value.medianToHandoff)}
          note="Run clicked → hand-off"
        />
        <Stat
          label="Median time to resolve"
          value={formatDuration(value.medianToResolve)}
          note="Request arrives → Resolved"
        />
        <Stat
          label="Reopened"
          value={value.reopened}
          note={
            value.resolved
              ? `${((value.reopened / value.resolved) * 100).toFixed(1)}% of resolved cases`
              : 'Resolved, then reopened'
          }
        />
      </dl>

      <h2 className={heading}>Median time to resolve, by how it was worked</h2>
      <dl className="m-0 grid grid-cols-2 gap-3">
        <Stat
          label="Auto run"
          value={formatDuration(value.medianToResolveAutoRun)}
          note="Cases where Run was clicked"
        />
        <Stat
          label="By hand"
          value={formatDuration(value.medianToResolveManual)}
          note="Cases where Run was never clicked"
        />
      </dl>

      <h2 className={heading}>Cases resolved per week</h2>
      <ol className={`${card} m-0 flex h-44 list-none gap-4 px-4 pt-3 pb-2`}>
        {value.perWeek.map((w) => (
          <li key={w.week} className="flex min-w-0 flex-1 flex-col text-center">
            <div className="flex min-h-0 flex-1 flex-col justify-end border-b border-line">
              <span className="pb-1 text-meta text-ink-2 tabular-nums">
                {w.resolved}
              </span>
              {/* 80%: the count above the tallest bar needs its own room. */}
              <i
                aria-hidden
                className="block rounded-t-[4px] bg-busy"
                style={{ height: `${(w.resolved / most) * 80}%` }}
              />
            </div>
            <span className="pt-1.5 text-label text-ink-3">
              Week of {weekLabel(w.week)}
            </span>
          </li>
        ))}
      </ol>

      <dl className="mt-8 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-meta">
        {DEFINITIONS.map(([term, meaning]) => (
          <div key={term} className="contents">
            <dt className="font-medium text-ink">{term}</dt>
            <dd className="m-0 text-ink-2">{meaning}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

// The rail's Insights view (docs/mockups/auto-run.html). Personal only. Keyed by
// the account context, so another account never sees these numbers.
export function InsightsView() {
  const { snapshot, isCurrent } = useAccount();
  const team = snapshot.context.context.kind === 'team';
  const [value, setValue] = useState<InsightsResult>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (team) return;
    const context = snapshot.context;
    let active = true;
    const now = Date.now();
    void window.supahelp
      .getInsights({
        from: new Date(now - WEEKS * 7 * DAY).toISOString(),
        to: new Date(now).toISOString(),
      })
      .then((r) => {
        if (!active || !isCurrent(context)) return;
        if (r.ok) setValue(r.value);
        else setError(r.error);
      })
      .catch(() => {
        if (active) setError('Insights could not load. Try again.');
      });
    return () => {
      active = false;
    };
  }, [snapshot.context.generation]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[960px] px-6 pt-2 pb-10">
        {team ? (
          <p className="text-ink-2">
            Insights is available in your Personal workspace.
          </p>
        ) : (
          <>
            <p className="mt-0 text-meta text-ink-2">Last {WEEKS} weeks</p>
            {error ? (
              <p role="alert" className="m-0 text-bad">
                {error}
              </p>
            ) : value ? (
              <Numbers value={value} />
            ) : (
              <p role="status" className="m-0 text-ink-3">
                Loading…
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
