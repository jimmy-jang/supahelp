import type {
  CaseRecord,
  CaseStatus,
  CustomerInput,
  EntryValue,
  ManualCaseStatus,
} from "./cases.js";
import type { PlaybookContent, PlaybookRecord } from "./playbooks.js";
import type { Handoff, RequestKey, RunDevice, RunLogItem } from "./auto-run.js";
import type { WorkspaceRole } from "./accounts.js";
export type SyncDocument = {
  id: string;
  kind: "case" | "playbook";
  generation: number;
  version: number;
  record: CaseRecord | PlaybookRecord;
};

export type SyncLease = {
  accountId: string;
  organizationId: string;
  workspaceId: string;
  enrollment: string;
  epoch: string;
  role: WorkspaceRole;
  owner: boolean;
  serverTime: number;
  expiresAt: number;
  graceEnd: number;
};

export type SyncOperation = {
  id: string;
  documentId: string;
  enrollment: string;
  epoch: string;
  generation: number;
  base: number;
  type:
    | "bring-in"
    | "handoff"
    | "assign-question"
    | "create-case"
    | "entry"
    | "title"
    | "case-status"
    | "delete"
    | "publish"
    | "undo"
    | "redo"
    | "resolve"
    | "confirm-resolution"
    | "flag"
    | "remediate"
    // Auto run (Team). The server alone decides who owns a case.
    | "run"
    | "dismiss"
    | "run-status";
  recipientId?: string;
  ownerRevision?: number;
  entryId?: string;
  changeId?: string;
  value?: EntryValue;
  title?: string;
  content?: PlaybookContent;
  resolved?: boolean;
  // The Auto run statuses are for run-status only.
  status?: ManualCaseStatus | "queued" | "running" | "resume" | "handoff";
  expectedStatus?: CaseStatus;
  onBehalfOf?: boolean;
  // create-case: with requestText it is a source case; without, a manual case
  // linked to that ticket.
  requestKey?: RequestKey;
  ticket?: string;
  requestText?: string;
  sourceCustomer?: CustomerInput;
  receivedAt?: string;
  // run and run-status: the Mac doing the run.
  device?: RunDevice;
  // run-status 'handoff' only.
  handoff?: Handoff;
  runLog?: RunLogItem[];
};

export type SyncPage = {
  lease: SyncLease;
  sequence: number;
  after: number;
  done: boolean;
  documents: SyncDocument[];
  deleted: string[];
  quarantined: string[];
};

export type SyncReceipt = { id: string; version: number; sequence: number };

export type NotificationCategory =
  | "approval"
  | "failure"
  | "question"
  | "brought-in"
  | "handed-off"
  | "playbook-published"
  | "playbook-updated"
  // Auto run updates on this Mac. Always on; the account API never stores it.
  | "auto-run";

export type NotificationPreferences = Record<Exclude<NotificationCategory, "auto-run">, boolean>;

export type CaseNotification = {
  workspaceId?: string;
  id: string;
  documentId: string;
  category: NotificationCategory;
  at: string;
  read: boolean;
  // The banner line of an `auto-run` event, from case text.
  text?: string;
};

export type AnswerCandidate = {
  id: string;
  documentId: string;
  entryId: string;
  base: number;
  text: string;
  enrollment: string;
  generation?: number;
};

export type CollaborationSnapshot = {
  members: { id: string; name: string; email?: string; role: "admin" | "member" | "viewer" }[];
  events: CaseNotification[];
  preferences: NotificationPreferences;
  candidates: AnswerCandidate[];
};

export type CollaborateCase = {
  id: string;
  caseId: string;
  type: "bring-in" | "handoff" | "assign-question";
  recipientId?: string;
  ownerRevision?: number;
  entryId?: string;
  base?: number;
};

export type WorkBucket = "needs-me" | "waiting" | "following" | "completed";

export type WorkReason = {
  kind:
    | "question"
    | "returned-answer"
    | "returned-request"
    | "request-clarification"
    | "customer-reply"
    | "waiting-request"
    | "follow-up"
    | "owner-review"
    | "approval"
    | "owned"
    | "waiting-question"
    | "waiting-customer"
    | "waiting-engineering"
    | "automation"
    | "following"
    | "completed";
  subjectId: string;
  revision: number;
  actorId?: string;
  actorName?: string;
  occurredAt?: string;
};

export type WorkRow = {
  organizationId: string;
  workspaceId: string;
  caseId: string;
  securityGeneration: number;
  title: string;
  updatedAt: string;
  bucket: WorkBucket;
  canSetFollowUp: boolean;
  replyTracking?: "zendesk" | "manual";
  reasons: WorkReason[];
  dueAt?: string;
};

export type WorkQuery = {
  bucket: WorkBucket;
  cursor?: string;
  requests?: boolean;
};

export type WorkPage = {
  rows: WorkRow[];
  counts: Record<WorkBucket, number>;
  serverTime: string;
  next?: string;
  nextDueAt?: string;
};

export type TransferOffer = {
  id: string;
  caseId: string;
  workspaceId: string;
  title: string;
  fromName: string;
  toName: string;
  direction: "incoming" | "outgoing";
  ownerRevision: number;
  expiresAt: string;
  status: "pending" | "accepted" | "declined" | "cancelled" | "expired" | "invalidated";
};

export type TransferDraft = {
  commandId: string;
  workspaceId: string;
  caseId: string;
  recipientId: string;
  expectedOwnerRevision: number;
};

export type TransferCommand = {
  id: string;
  expectedOwnerRevision: number;
} & ({ action: "accept"; confirmed: true } | { action: "decline" | "cancel" });

export type TeamCaseEffect = {
  id: string;
  caseId: string;
  securityGeneration: number;
  ownerRevision: number;
};

export type RequestKind = "question" | "work";

export type RequestDraft = {
  commandId: string;
  workspaceId: string;
  caseId: string;
  ownerRevision: number;
  destinationId: string;
  assigneeId?: string;
  audience: string[];
  kind: RequestKind;
  title: string;
  brief: string;
  evidence: string[];
  dueAt?: string;
  suggestionAccepted?: true;
};

export type RequestRoutingSource = {
  destinations: RequestDestination[];
  precedents: { destinationId: string; title: string }[];
};

export type RequestQueueMetrics = {
  initialRequests: number;
  acceptedSuggestions: number;
  arrivals: number;
  redirects: number;
  claimed: number;
  returned: number;
  averageClaimSeconds: number | null;
  averageReturnSeconds: number | null;
};

export type RequestView = {
  id: string;
  destinationId: string;
  kind: RequestKind;
  title: string;
  brief: string;
  evidence: string[];
  state: "queued" | "claimed" | "needs-information" | "returned" | "cancelled";
  relationship: "owner" | "responder";
  question?: string;
  answer?: string;
  outcome?: string;
  routingNote?: string;
  assigned?: boolean;
  version: number;
  dueAt?: string;
};

export type RequestCommand = {
  commandId: string;
  expectedVersion: number;
} & (
  | { action: "claim" | "release" | "cancel" }
  | { action: "clarify" | "answer" | "return"; message: string }
  | { action: "redirect"; destinationId: string; audience: string[]; message: string }
);

export type RequestQueuePage = {
  metricsAvailable?: true;
  count: number;
  needsMeCount?: number;
  waitingCount?: number;
  alerts?: { overdue: number; staffing: number };
  rows: RequestView[];
  next?: string;
};

export type RequestDestination = {
  suggestionsEnabled?: true;
  id: string;
  name: string;
  description: string;
  responders: { id: string; name: string }[];
};

/** Masks common secrets and removes links from outbound request text. */
export function maskRequestText(text: string): string;

export type ZendeskReplyWatch = {
  through: string;
  targets: { caseId: string; generation: number; requestKey: string; after: string }[];
};

export type ZendeskReplyObservation = {
  caseId: string;
  generation: number;
  requestKey: string;
  through: string | null;
  events: { eventId: string; at: string }[];
};
