// Auto run wire types. A request key is `zd:<subdomain>:<ticketId>` or
// `sl:<team>:<channel>:<ts>`.
export type RequestKey = string;
export declare const EMAIL_SHAPED: RegExp;
export type RequestRef =
  | { kind: 'zendesk'; subdomain: string; ticketId: number }
  | { kind: 'slack'; team: string; channel: string; ts: string };

export type AutoRunSource =
  | { kind: 'zendesk-view'; site: string; id: number; name: string }
  | { kind: 'slack-channel'; team: string; id: string; name: string };

// Same shape as the desktop's ModelSelection.
export type ModelSelection = { provider: 'claude' | 'chatgpt'; model: string };
export type AutoRunSettings = {
  model: ModelSelection;
  sources: AutoRunSource[];
  version: number;
};

export type StopReason =
  | 'no-detail'
  | 'missing-tool'
  | 'time-limit'
  | 'provider-error'
  | 'closed'
  | 'stopped';
export type Handoff = {
  found: string[];
  notDone: string[];
  next: string;
  draftReply?: string;
  stoppedReason?: StopReason;
  stoppedDetail?: string;
};

// A Team run's Mac: a random per-install id and the Mac's name.
export type RunDevice = { id: string; name: string };

// `device` is the Mac's name, set on the first item.
export type RunLogItem = { tool: string; at: string; device?: string };
export type CaseEventKind =
  | 'received'
  | 'run'
  | 'handed_off'
  | 'resume'
  | 'resolved'
  | 'reopened'
  | 'dismissed';

// Times are in milliseconds.
export type InsightsResult = {
  resolved: number;
  medianToRun?: number;
  medianToHandoff?: number;
  // All cases, then those where Run was clicked and where it never was.
  medianToResolve?: number;
  medianToResolveAutoRun?: number;
  medianToResolveManual?: number;
  reopened: number;
  perWeek: { week: string; resolved: number }[];
};
export type PersonInsights = {
  accountId: string;
  name: string;
  runs: number;
  resolved: number;
  medianToRun?: number;
  medianToHandoff?: number;
  medianToResolve?: number;
  reopened: number;
};
// GET /v1/workspaces/:id/insights?from&to
export type TeamInsights = InsightsResult & { perPerson: PersonInsights[] };

// GET and PUT /v1/workspaces/:id/auto-run. 404 while Auto run is off.
export type TeamAutoRun = {
  settings: AutoRunSettings;
  canEdit: boolean;
  ownerName: string;
};
// GET /v1/workspaces/:id/auto-run/cursors?source=<source key>. The source key
// is `zd:<site>:view:<id>` or `sl:<team>:<channel>`.
export type AutoRunProgress = {
  source: string;
  // Null until a first poll stores one. For a Zendesk view it is a server time.
  cursor: string | null;
  seen: number[];
};

// Throws Error('invalid-input') when the parts do not make a valid key.
export function formatRequestKey(request: RequestRef): RequestKey;
export function parseRequestKey(key: unknown): RequestRef | undefined;
// Both throw Error('invalid-input').
export function checkedHandoff(input: unknown): Handoff;
export function checkedAutoRunSettings(input: unknown): AutoRunSettings;
