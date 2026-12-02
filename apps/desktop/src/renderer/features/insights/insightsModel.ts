import type {
  InsightsResult,
  PersonInsights,
} from '../../../contracts/auto-run';

const DAY = 24 * 60 * 60 * 1000;
const presetDays: Record<string, number> = {
  'Last 24 hours': 1,
  'Last 7 days': 7,
  'Last 4 weeks': 28,
  'Last 12 weeks': 84,
  'Last 1 year': 365,
};
export const insightsPresets = Object.keys(presetDays);
export const defaultInsightsPreset = 'Last 4 weeks';

export function insightsRange(preset: string, now: number) {
  return {
    from: new Date(now - presetDays[preset] * DAY).toISOString(),
    to: new Date(now).toISOString(),
  };
}

export function resolutionBars(weeks: InsightsResult['perWeek']) {
  if (weeks.length <= 12) return weeks;
  const bars: InsightsResult['perWeek'] = [];
  for (let start = 0; start < weeks.length; start += 4) {
    bars.push({
      week: weeks[start].week,
      resolved: weeks
        .slice(start, start + 4)
        .reduce((total, bucket) => total + bucket.resolved, 0),
    });
  }
  return bars;
}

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
