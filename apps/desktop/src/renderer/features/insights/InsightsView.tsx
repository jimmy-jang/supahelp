import { useEffect, useState } from 'react';
import type { InsightsResult } from '../../../contracts/auto-run';
import { Select } from '../../components/controls';
import { useAccount } from '../accounts/AccountProvider';
import {
  defaultInsightsPreset,
  formatDuration,
  insightsPresets,
  insightsRange,
  resolutionBars,
} from './insightsModel';

const card = 'rounded-card bg-surface shadow-1';
const heading = 'm-0 mt-8 mb-3 text-title font-semibold text-ink';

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
  const bars = resolutionBars(value.perWeek);
  const most = Math.max(1, ...bars.map((bar) => bar.resolved));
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
    </>
  );
}

// The rail's Insights view (docs/mockups/auto-run.html). Personal only. Keyed by
// the account context, so another account never sees these numbers.
export function InsightsView() {
  const { snapshot, isCurrent } = useAccount();
  const team = snapshot.context.context.kind === 'team';
  const [preset, setPreset] = useState(defaultInsightsPreset);
  const [value, setValue] = useState<InsightsResult>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (team) return;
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
  }, [preset, snapshot.context.generation]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[960px] px-6 pt-2 pb-10">
        {team ? (
          <p className="text-ink-2">
            Insights is available in your Personal workspace.
          </p>
        ) : (
          <>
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
