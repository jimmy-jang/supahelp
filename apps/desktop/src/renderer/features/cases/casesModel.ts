import type {
  Handoff,
  RunLogItem,
  StopReason,
} from '../../../contracts/auto-run.ts';
import {
  assignedNew,
  composerState,
  type CaseRecord,
} from '../../../contracts/cases.ts';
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
  | 'mine'
  | 'done';
type Bucket = Exclude<CaseFilter, 'all' | 'mine'>;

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
  // Team only; the person's name follows (filterLabel).
  mine: 'Assigned',
  done: 'Resolved',
};

// Never "You": a person is named.
export const firstName = (name?: string) => name?.split(' ')[0] || 'Teammate';

export const filterLabel = (filter: CaseFilter, name?: string) =>
  filter === 'mine' ? `Assigned to ${firstName(name)}` : FILTER_LABELS[filter];

type Shown = Pick<CaseRecord, 'status' | 'fromSource'> &
  Partial<Pick<CaseRecord, 'ownerId'>>;
// D1: only a source case is New. A manual case stored `new` shows as In
// progress, and so does a team case assigned before anyone ran it (T14).
export const shownStatus = (c: Shown): StatusKey =>
  c.status === 'new' && (!c.fromSource || assignedNew(c)) ? 'inv' : c.status;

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
// resolved case, so older ones stay reachable. `mine` is `me`'s open cases.
export function groupCases(
  cases: CaseRecord[],
  filter: CaseFilter,
  query: string,
  me?: string,
): { status: string; label: string; cases: CaseRecord[] }[] {
  const found = cases
    .filter(
      (c) =>
        (filter !== 'mine' || c.ownerId === me) &&
        matchesQuery(query, [c.title, c.customer.name, c.ticket]),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return GROUPS.filter(([b]) =>
    filter === 'all' || filter === 'mine' ? b !== 'done' : filter === b,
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

// Sidebar counts. "All open" and `me`'s cases leave out Resolved.
export function countCases(
  cases: CaseRecord[],
  me?: string,
): Record<CaseFilter, number> {
  const n = Object.fromEntries(
    [...GROUPS.map(([b]) => b), 'all', 'mine'].map((k) => [k, 0]),
  ) as Record<CaseFilter, number>;
  for (const c of cases) {
    const b = bucketOf(c);
    if (!b) continue;
    n[b]++;
    if (b === 'done') continue;
    n.all++;
    if (me && c.ownerId === me) n.mine++;
  }
  return n;
}

// The row's second line, from stored (masked) case data only.
export function caseLine(
  c: CaseRecord,
  step?: string,
  requesterName?: string,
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
  const singleLine = (text?: string) => text?.replace(/\s+/g, ' ').trim() ?? '';
  const title = singleLine(c.title);
  const excerpt = singleLine(reported?.text);
  const preview =
    title && excerpt.toLowerCase() === title.toLowerCase()
      ? ''
      : title && excerpt.toLowerCase().startsWith(`${title.toLowerCase()}:`)
        ? excerpt.slice(title.length + 1).trim()
        : excerpt;
  if (b === 'new' || b === 'queued') {
    return {
      text: [singleLine(requesterName) || singleLine(c.customer.name), preview]
        .filter(Boolean)
        .join(' · '),
      attn: false,
    };
  }
  if (b === 'done') {
    const resolution = c.entries.find((e) => e.section === 'resolution');
    return { text: singleLine(resolution?.text), attn: false };
  }
  let latest: CaseRecord['entries'][number] | undefined;
  for (const entry of c.entries) {
    if (
      ['summary', 'findings', 'actions', 'next', 'problem'].includes(
        entry.section,
      ) &&
      !entry.systemOwned &&
      entry.text.trim() &&
      (!latest || entry.updatedAt > latest.updatedAt)
    ) {
      latest = entry;
    }
  }
  return { text: singleLine(latest?.text) || preview, attn: false };
}

const sourceNames: Record<NonNullable<CaseRecord['requestSource']>, string> = {
  zendesk: 'Zendesk',
  slack: 'Slack',
  gmail: 'Gmail',
  outlook: 'Outlook',
};

export const sourceName = (c: Pick<CaseRecord, 'ticket' | 'requestSource'>) =>
  sourceNames[
    c.requestSource ?? (c.ticket.startsWith('ZD ') ? 'zendesk' : 'slack')
  ];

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

// A run is capped at 10 minutes, so one still running after 12 is stale.
const STALE = 12 * 60_000;

// A team running row. Display only: nothing is decided by this Mac's clock.
export function runLine(
  c: Pick<CaseRecord, 'ownerName' | 'runStartedAt'>,
  now: number,
): string {
  const line = `On ${firstName(c.ownerName)}'s Mac`;
  const age = c.runStartedAt ? now - Date.parse(c.runStartedAt) : 0;
  return age > STALE
    ? `${line} · started ${Math.floor(age / 60_000)} min ago, not finished`
    : line;
}

// The two sentences a lost Run, Dismiss or Resume shows (T9). The first is set
// in bold.
export const raceBanner = (name: string): [string, string] => [
  `${name} started this first.`,
  `The case is ${firstName(name)}'s now and opens read-only.`,
];

// Which of Run/Dismiss, Resume and assign this person gets. The server decides
// who wins; this only decides what is offered.
export function claimControls(
  c: Shown,
  who: {
    team: boolean;
    // Undefined until main has answered.
    available: boolean | undefined;
    canWrite: boolean;
    me: string;
  },
) {
  const { team, available, canWrite, me } = who;
  const unclaimed =
    !!c.fromSource && c.status === 'new' && (!team || !c.ownerId);
  const mine = c.ownerId === me;
  return {
    run: canWrite && !!available && unclaimed,
    resume: canWrite && !!available && c.status === 'resume' && (!team || mine),
    // T14: only while Auto run is off.
    assignNew: team && canWrite && available === false && unclaimed,
    // T15: the owner picking themselves stops the run.
    stopRun:
      team &&
      canWrite &&
      mine &&
      ['queued', 'running', 'resume'].includes(c.status),
  };
}

// Why the composer is closed. Anyone who can write is locked exactly where
// main's composerState locks (T21), so a teammate's chat on a handed-off case
// never locks mid-conversation. In a team, a source case someone else owns says
// whose it is where only the owner could act, and stays read-only for viewers
// while Auto run is on.
export function lockReason(
  c: Shown & Pick<CaseRecord, 'ownerName'>,
  who: { team: boolean; me: string; runsOn: boolean; canWrite: boolean },
): string | undefined {
  const reason = composerState(c, who.runsOn).reason;
  if (
    c.status === 'dismissed' ||
    !who.team ||
    !who.runsOn ||
    !c.fromSource ||
    !c.ownerId ||
    c.ownerId === who.me ||
    c.status === 'queued' ||
    c.status === 'running' ||
    (who.canWrite && !reason)
  )
    return reason;
  if (c.status === 'resume') {
    if (!who.canWrite || !c.ownerName)
      return 'Only the case owner can resume Auto run.';
    return `${c.ownerName} owns this case and can resume Auto run.`;
  }
  return 'Viewers can read this case. A team member with edit access can continue the investigation.';
}

// The synced run log as the hand-off card shows it. Supahelp's own case and
// Playbook tools are not tools "checked".
export function runLogTools(log: RunLogItem[] | undefined) {
  const items = (log ?? [])
    .filter((item) => !item.tool.startsWith('supahelp-'))
    .map((item) => {
      const [server, ...tool] = item.tool.split('/');
      return {
        logo: server.replaceAll('_', '-'),
        tool: tool.join('/'),
        at: item.at,
      };
    });
  const n = new Set(items.map((item) => item.logo)).size;
  return n
    ? { title: `Checked ${n} tool${n === 1 ? '' : 's'}`, items }
    : undefined;
}

// A team source case with no chat on this Mac that opens on its card, so no
// empty chat is made: its run chat is elsewhere, it is closed to typing, or it
// is someone else's handed-off work. Continue starts a chat where this person
// may type (T21); it assigns nothing.
export function openOnCard(
  c: Parameters<typeof lockReason>[0] &
    Pick<CaseRecord, 'chatIds' | 'handoff' | 'runStartedAt'>,
  chats: { id: string; autoRun?: boolean }[],
  who: Parameters<typeof lockReason>[1],
) {
  const lock = lockReason(c, who);
  const theirs = c.ownerId !== who.me && !!(c.handoff || c.runStartedAt);
  const stays =
    who.team &&
    !!c.fromSource &&
    !chats.some((chat) => c.chatIds.includes(chat.id)) &&
    !!(c.runStartedAt || lock || theirs);
  return { stays, canContinue: stays && !lock && who.canWrite };
}
