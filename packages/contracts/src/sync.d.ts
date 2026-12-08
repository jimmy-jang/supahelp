import type {
  CaseRecord,
  CaseStatus,
  CustomerInput,
  EntryValue,
  ManualCaseStatus,
} from './cases.js';
import type { PlaybookContent, PlaybookRecord } from './playbooks.js';
import type { Handoff, RequestKey, RunDevice, RunLogItem } from './auto-run.js';
import type { WorkspaceRole } from './accounts.js';
export type SyncDocument = {
  id: string;
  kind: 'case' | 'playbook';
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
    | 'bring-in'
    | 'handoff'
    | 'assign-question'
    | 'create-case'
    | 'entry'
    | 'title'
    | 'case-status'
    | 'delete'
    | 'publish'
    | 'undo'
    | 'redo'
    | 'resolve'
    | 'confirm-resolution'
    | 'flag'
    | 'remediate'
    // Auto run (Team). The server alone decides who owns a case.
    | 'run'
    | 'dismiss'
    | 'run-status';
  recipientId?: string;
  ownerRevision?: number;
  entryId?: string;
  changeId?: string;
  value?: EntryValue;
  title?: string;
  content?: PlaybookContent;
  resolved?: boolean;
  // The Auto run statuses are for run-status only.
  status?: ManualCaseStatus | 'queued' | 'running' | 'resume' | 'handoff';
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
  | 'approval'
  | 'failure'
  | 'question'
  | 'brought-in'
  | 'handed-off'
  | 'playbook-published'
  | 'playbook-updated'
  // Auto run updates on this Mac. Always on; the account API never stores it.
  | 'auto-run';

export type NotificationPreferences = Record<
  Exclude<NotificationCategory, 'auto-run'>,
  boolean
>;

export type CaseNotification = {
  workspaceId?: string;
  id: string;
  documentId: string;
  category: NotificationCategory;
  at: string;
  read: boolean;
  // The banner line of an `auto-run` event, from masked case text.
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
  members: { id: string; name: string; email?: string; role: 'admin' | 'member' | 'viewer' }[];
  events: CaseNotification[];
  preferences: NotificationPreferences;
  candidates: AnswerCandidate[];
};

export type CollaborateCase = {
  id: string;
  caseId: string;
  type: 'bring-in' | 'handoff' | 'assign-question';
  recipientId?: string;
  ownerRevision?: number;
  entryId?: string;
  base?: number;
};
