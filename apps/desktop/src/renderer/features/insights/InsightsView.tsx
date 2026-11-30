import { useEffect, useState } from 'react';
import type {
  InsightsResult,
  PersonInsights,
  TeamInsights,
} from '../../../contracts/auto-run';
import { Avatar } from '../../components/Avatar';
import { Button } from '../../components/Button';
import { useAccount } from '../accounts/AccountProvider';
import { formatDuration, personRows } from './insightsModel';

const DAY = 24 * 60 * 60 * 1000;
const WEEKS = 4;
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

function Numbers({ value }: { value: InsightsResult | TeamInsights }) {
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
  const [value, setValue] = useState<InsightsResult | TeamInsights>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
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
  }, [snapshot.context.generation, attempt]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[960px] px-6 pt-2 pb-10">
        <p className="mt-0 text-meta text-ink-2">Last {WEEKS} weeks</p>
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
          <p role="status" className="m-0 text-ink-3">
            Loading…
          </p>
        )}
      </div>
    </div>
  );
}
