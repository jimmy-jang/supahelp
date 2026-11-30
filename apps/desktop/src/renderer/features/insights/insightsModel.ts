import type { PersonInsights } from '../../../contracts/auto-run.ts';

// A median in words: "45 s", "2 min 40 s", "2.8 h", "3.0 days". A dash is no data.
export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return '—';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) {
    const rest = seconds % 60;
    return `${Math.floor(seconds / 60)} min${rest ? ` ${rest} s` : ''}`;
  }
  const hours = seconds / 3600;
  return hours < 48
    ? `${hours.toFixed(1)} h`
    : `${(hours / 24).toFixed(1)} days`;
}

// The By person table (docs/mockups/auto-run.html). A removed member has no
// name on the server.
export const personRows = (people: PersonInsights[]) =>
  people.map((p) => ({
    id: p.accountId,
    name: p.name || 'Teammate',
    cells: [
      String(p.runs),
      String(p.resolved),
      formatDuration(p.medianToRun),
      formatDuration(p.medianToHandoff),
      formatDuration(p.medianToResolve),
      String(p.reopened),
    ],
  }));
