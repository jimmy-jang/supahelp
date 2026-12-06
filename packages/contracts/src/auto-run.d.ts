// Auto run wire types and provider-scoped request keys.
export type RequestKey = string;
export declare const EMAIL_SHAPED: RegExp;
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
  decision?: Decision;
};
export type RequestType =
  | 'question'
  | 'billing'
  | 'account-change'
  | 'access'
  | 'bug'
  | 'needs-info'
  | 'other';
export type DecisionAction = {
  connection: string;
  operation: string;
  draftVersion: number;
};
export type DecisionOption = {
  id: string;
  label: string;
  reason: string;
  risk?: string;
  recommended?: true;
  action?: DecisionAction;
  reply?: string;
};
export type DecisionOutcome = {
  kind: 'accepted' | 'other' | 'declined';
  optionId?: string;
  reason?: string;
  at: string;
  hadToDig?: true;
};
export type Decision = {
  id: string;
  requestType: RequestType;
  conclusion: string;
  rootCause?: string;
  confidence: 'high' | 'medium' | 'low';
  evidence: string[];
  notChecked: string[];
  options: DecisionOption[];
  outcome?: DecisionOutcome;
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
  // Personal only: the hand-offs in the period and their decisions.
  decisions?: {
    handedOff: number;
    decisionReady: number;
    accepted: number;
    other: number;
    declined: number;
    hadToDig: number;
  };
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
// is `zd:<site>:view:<id>`, `sl:<team>:<channel>` or `<mail-source-kind>:<mailbox>:<folder-id>`.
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
export function checkedDecision(input: unknown): Decision;
export function checkedHandoff(input: unknown): Handoff;
export function checkedAutoRunSettings(input: unknown): AutoRunSettings;
