// Auto run wire types and provider-scoped request keys.
export type RequestKey = string;
export type RequestRef =
  | { kind: 'zendesk'; subdomain: string; ticketId: number }
  | { kind: 'slack'; team: string; channel: string; ts: string }
  | { kind: MailProvider; mailbox: string; messageId: string };

export type MailProvider = 'gmail' | 'outlook';
export type MailSource = {
  kind: 'gmail-label' | 'outlook-folder';
  mailbox: string;
  id: string;
  name: string;
  since?: number;
};

export type AutoRunSource =
  | { kind: 'zendesk-view'; site: string; id: number; name: string }
  | { kind: 'slack-channel'; team: string; id: string; name: string }
  | MailSource;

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
