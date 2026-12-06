import type {
  CaseEventKind,
  Handoff,
  InsightsResult,
} from '../../../contracts/auto-run';

type Event = { caseId: string; kind: CaseEventKind; at: string };
const WEEK = 7 * 24 * 60 * 60 * 1000;

// The mean of the two middle values for an even count.
function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Takes every recorded event, oldest first: a period's numbers also need events
 * outside it. `from` is included, `to` is not. A time counts in the period
 * where it ends. A dismissed case is left out of everything.
 */
export function insights(
  events: Event[],
  from: string,
  to: string,
): InsightsResult {
  const start = Date.parse(from),
    end = Date.parse(to);
  const inPeriod = (at: string) =>
    Date.parse(at) >= start && Date.parse(at) < end;
  const perWeek = Array.from(
    { length: Math.ceil((end - start) / WEEK) },
    (_, i) => ({
      week: new Date(start + i * WEEK).toISOString(),
      resolved: 0,
    }),
  );
  const cases = new Map<string, Event[]>();
  for (const event of events) {
    const list = cases.get(event.caseId);
    if (list) list.push(event);
    else cases.set(event.caseId, [event]);
  }

  const toRun: number[] = [],
    toHandoff: number[] = [],
    toResolve: number[] = [],
    autoRun: number[] = [],
    manual: number[] = [];
  let resolved = 0,
    reopened = 0;
  for (const list of cases.values()) {
    if (list.some((e) => e.kind === 'dismissed')) continue;
    const first = (kind: CaseEventKind) => list.find((e) => e.kind === kind);
    // Adds the time between two events when the later one is in the period.
    const time = (since?: Event, until?: Event, ...into: number[][]) => {
      if (!since || !until || !inPeriod(until.at)) return;
      const ms = Date.parse(until.at) - Date.parse(since.at);
      for (const values of into) values.push(ms);
    };
    const received = first('received'),
      run = first('run');
    time(received, run, toRun);
    if (run)
      time(
        run,
        list.slice(list.indexOf(run)).find((e) => e.kind === 'handed_off'),
        toHandoff,
      );
    time(received, first('resolved'), toResolve, run ? autoRun : manual);

    // Counted once, at its first Resolved in the period.
    const done = list.findIndex((e) => e.kind === 'resolved' && inPeriod(e.at));
    if (done < 0) continue;
    resolved++;
    perWeek[Math.floor((Date.parse(list[done].at) - start) / WEEK)].resolved++;
    if (list.slice(done).some((e) => e.kind === 'reopened')) reopened++;
  }
  return {
    resolved,
    medianToRun: median(toRun),
    medianToHandoff: median(toHandoff),
    medianToResolve: median(toResolve),
    medianToResolveAutoRun: median(autoRun),
    medianToResolveManual: median(manual),
    reopened,
    perWeek,
  };
}

/**
 * Counts hand-offs, those with a decision, each outcome kind and those where
 * the person still had to dig. "accepted" counts the person choosing the
 * recommended option, not a completed write.
 */
export function decisionStats(
  handoffs: Handoff[],
): NonNullable<InsightsResult['decisions']> {
  const stats = {
    handedOff: handoffs.length,
    decisionReady: 0,
    accepted: 0,
    other: 0,
    declined: 0,
    hadToDig: 0,
  };
  for (const { decision } of handoffs) {
    if (!decision) continue;
    stats.decisionReady++;
    const outcome = decision.outcome;
    if (outcome) stats[outcome.kind]++;
    if (outcome?.hadToDig) stats.hadToDig++;
  }
  return stats;
}
