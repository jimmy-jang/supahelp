import type { Handoff, StopReason } from '../../../contracts/auto-run.ts';
import type { CaseRecord } from '../../../contracts/cases.ts';
import { matchesQuery } from './filterCases.ts';
import type { StatusKey } from './types.ts';

export type CaseFilter =
  | 'all'
  | 'new'
  | 'handoff'
  | 'running'
  | 'queued'
  | 'resume'
  | 'progress'
  | 'done';
type Bucket = Exclude<CaseFilter, 'all'>;

// Spec order. "In progress" is every other open status.
const GROUPS: [Bucket, string][] = [
  ['new', 'New'],
  ['handoff', 'Handed off'],
  ['resume', 'Resume required'],
  ['running', 'Investigating'],
  ['queued', 'Queued'],
  ['progress', 'In progress'],
  ['done', 'Resolved'],
];
export const FILTER_LABELS: Record<CaseFilter, string> = {
  all: 'All open',
  new: 'New',
  handoff: 'Handed off',
  resume: 'Resume required',
  running: 'Investigating',
  queued: 'Queued',
  progress: 'In progress',
  done: 'Resolved',
};

type Shown = Pick<CaseRecord, 'status' | 'fromSource'>;
// D1: only a source case is New. A manual case stored `new` shows as In progress.
export const shownStatus = (c: Shown): StatusKey =>
  c.status === 'new' && !c.fromSource ? 'inv' : c.status;

// Undefined for Dismissed, which no list shows.
export function bucketOf(c: Shown): Bucket | undefined {
  const s = shownStatus(c);
  if (s === 'dismissed') return undefined;
  return (
    (['new', 'handoff', 'resume', 'running', 'queued', 'done'] as const).find(
      (b) => b === s,
    ) ?? 'progress'
  );
}

// "All open" is every group but Resolved; the Resolved filter lists every
// resolved case, so older ones stay reachable.
export function groupCases(
  cases: CaseRecord[],
  filter: CaseFilter,
  query: string,
): { status: string; label: string; cases: CaseRecord[] }[] {
  const found = cases.filter((c) =>
    matchesQuery(query, [c.title, c.customer.name, c.ticket]),
  );
  return GROUPS.filter(([b]) =>
    filter === 'all' ? b !== 'done' : filter === b,
  )
    .map(([status, label]) => ({
      status,
      label,
      cases: found.filter((c) => bucketOf(c) === status),
    }))
    .filter((g) => g.cases.length);
}

// `narrowed`: a search or owner filter is hiding rows.
export function emptyCasesText(
  filter: CaseFilter,
  narrowed: boolean,
  any: boolean,
): string {
  if (narrowed) return 'No cases match.';
  if (!any) return 'No cases yet.';
  if (filter === 'all') return 'No open cases.';
  return `No ${FILTER_LABELS[filter].toLowerCase()} cases.`;
}

// Sidebar counts. "All open" leaves out Resolved.
export function countCases(cases: CaseRecord[]): Record<CaseFilter, number> {
  const n = Object.fromEntries(
    [...GROUPS.map(([b]) => b), 'all'].map((k) => [k, 0]),
  ) as Record<CaseFilter, number>;
  for (const c of cases) {
    const b = bucketOf(c);
    if (!b) continue;
    n[b]++;
    if (b !== 'done') n.all++;
  }
  return n;
}

// The row's second line, from stored (masked) case data only.
export function caseLine(
  c: CaseRecord,
  step?: string,
): { text: string; attn: boolean } {
  const b = bucketOf(c);
  if (b === 'running' && step) return { text: step, attn: false };
  if (b === 'resume')
    return { text: 'Paused at the provider’s usage limit', attn: true };
  if (b === 'handoff' && c.handoff) {
    const stopped = !!c.handoff.stoppedReason;
    return {
      text: stopped
        ? `Stopped early · ${c.handoff.stoppedDetail || c.handoff.next}`
        : c.handoff.next,
      attn: stopped,
    };
  }
  const reported = c.entries.find(
    (e) => e.systemOwned && e.section === 'problem' && e.label === 'Reported',
  );
  if (c.fromSource && reported && b !== 'progress' && b !== 'done')
    return { text: `Customer · “${reported.text}”`, attn: false };
  const summary = c.entries.find(
    (e) => e.section === (b === 'done' ? 'resolution' : 'summary'),
  );
  return { text: summary?.text ?? '', attn: false };
}

export const sourceName = (c: Pick<CaseRecord, 'ticket' | 'mailSource'>) => {
  if (c.mailSource === 'gmail') return 'Gmail';
  if (c.mailSource === 'outlook') return 'Outlook';
  return c.ticket.startsWith('ZD ') ? 'Zendesk' : 'Slack';
};

// Title of the Resume required card. `provider` is the Auto run model's.
export function limitTitle(provider?: string, name?: string): string {
  const limit =
    provider === 'claude'
      ? 'the Claude'
      : provider === 'chatgpt'
        ? 'the ChatGPT'
        : "the model's";
  const first = name?.split(' ')[0];
  return `Stopped at ${limit} usage limit on ${first ? `${first}'s` : 'this'} Mac`;
}

// For the stop reasons that carry no detail.
const STOPPED: Record<StopReason, string> = {
  'no-detail': 'Not enough detail',
  'missing-tool': 'A tool is not connected',
  'time-limit': '10 minute limit',
  'provider-error': 'The model provider failed',
  closed: 'The request is closed',
  stopped: 'The run was stopped',
};
export const handoffTitle = (
  h: Pick<Handoff, 'stoppedReason' | 'stoppedDetail'>,
) =>
  h.stoppedReason
    ? `Stopped early: ${h.stoppedDetail || STOPPED[h.stoppedReason]}`
    : 'Investigation finished';

// The case panel's Run line, for a source case. The Mac's name is known once a
// run has logged a tool call.
export function runInfo(
  c: Pick<CaseRecord, 'status' | 'runStartedAt' | 'runLog'>,
): string {
  if (c.status === 'queued') return 'Queued on this Mac';
  if (c.status === 'running') return 'Running on this Mac';
  return c.runStartedAt
    ? `Ran on ${c.runLog?.[0]?.device || 'this Mac'}`
    : 'Not run';
}
