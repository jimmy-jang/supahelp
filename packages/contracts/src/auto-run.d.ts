// Auto run wire types. A request key is `zd:<subdomain>:<ticketId>` or
// `sl:<team>:<channel>:<ts>`.
export type RequestKey = string;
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

// Throws Error('invalid-input') when the parts do not make a valid key.
export function formatRequestKey(request: RequestRef): RequestKey;
export function parseRequestKey(key: unknown): RequestRef | undefined;
// Both throw Error('invalid-input').
export function checkedHandoff(input: unknown): Handoff;
export function checkedAutoRunSettings(input: unknown): AutoRunSettings;
