import type { ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { standRows } from './caseDoc';

// The top of a case: what someone taking it over reads first.
export function WhereItStands({
  summary,
  next,
  notDone,
  notDoneAt,
}: {
  summary?: ReactNode;
  next?: ReactNode;
  // From the latest Autopilot hand-off.
  notDone?: string[];
  notDoneAt?: string;
}) {
  const rows = standRows({ summary: !!summary, next: !!next, notDone });
  if (!rows.length) return null;
  return (
    <section
      aria-label="Where it stands"
      className="flex flex-col gap-2.5 rounded-card bg-sunk px-3.5 py-3"
    >
      <h2 className="m-0 text-label font-medium text-ink-3">Where it stands</h2>
      {summary && (
        <div id="case-sec-summary" className="scroll-mt-4">
          {summary}
        </div>
      )}
      {next && (
        <Row id="case-sec-next" label="Next step">
          {next}
        </Row>
      )}
      {rows.includes('notDone') && (
        <Row label="Not done">
          <ul className="m-0 pl-4">
            {notDone!.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
          <span className="mt-1 inline-flex items-center gap-1 text-label text-ink-3">
            <Icon name="bolt" size={11} />
            From Autopilot{notDoneAt ? ` · ${notDoneAt}` : ''}
          </span>
        </Row>
      )}
    </section>
  );
}

function Row({
  id,
  label,
  children,
}: {
  id?: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      className="grid scroll-mt-4 grid-cols-[72px_minmax(0,1fr)] gap-3 border-t border-line pt-2.5"
    >
      <span className="pt-px text-meta text-ink-3">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
