import type { Handoff, RequestKey, RunDevice, RunLogItem } from './auto-run.js';

// Case documents stored by main (docs/product/supahelp-build-foundations.md, D3).
export type CaseStatus =
  | 'new'
  | 'fix'
  | 'verify'
  | 'ready'
  | 'inv'
  | 'run'
  | 'appr'
  | 'unk'
  | 'wcust'
  | 'weng'
  | 'done'
  | 'fail'
  // Auto run. Set by main only, never picked by a person.
  | 'queued'
  | 'running'
  | 'resume'
  | 'handoff'
  | 'dismissed';

export type ManualCaseStatus =
  | 'new'
  | 'inv'
  | 'wcust'
  | 'weng'
  | 'fix'
  | 'verify'
  | 'ready';
export const CASE_STATUS_LABELS: Readonly<Record<CaseStatus, string>>;
export const MANUAL_CASE_STATUSES: readonly ManualCaseStatus[];
export function isManualCaseStatus(status: unknown): status is ManualCaseStatus;

// The 9 numbered sections of a case document, in order.
export type SectionKey =
  | 'summary'
  | 'customer'
  | 'problem'
  | 'reproduction'
  | 'findings'
  | 'actions'
  | 'questions'
  | 'next'
  | 'resolution';

// One stored piece of a section. `text`: Summary / Next step. `row`: a
// label + value line. `item`: a Finding, Action or Open question with a pill.
export type EntryValue = {
  section: SectionKey;
  kind: 'text' | 'row' | 'item';
  label?: string;
  text: string;
  detail?: string;
  pill?: string;
  recipientId?: string;
  answer?: string;
  answeredBy?: string;
};

export type CaseEntry = EntryValue & {
  id: string;
  position: number;
  version: number;
  authorId: string;
  authorName?: string;
  onBehalfOf?: string;
  updatedAt: string;
  systemOwned?: boolean;
};

export type CaseChange = {
  id: string;
  entryId: string;
  before?: EntryValue;
  after?: EntryValue;
  by: string;
  byName?: string;
  onBehalfOf?: string;
  at: string;
  undoneAt?: string;
  reversal?: true;
  position?: number;
  baseVersion?: number;
  conflict?: boolean;
  version?: number;
};

export type CaseRecord = {
  playbookId?: string;
  id: string;
  workspaceId: string;
  number: number;
  title: string;
  status: CaseStatus;
  // Set on cases created from a watched source, never on manual ones.
  fromSource?: true;
  // The latest Auto run on this case.
  runStartedAt?: string;
  handoff?: Handoff;
  runLog?: RunLogItem[];
  // Team: the request this case came from, and the Mac running it.
  requestKey?: RequestKey;
  runDevice?: RunDevice;
  // null only while a source case is 'new' in a team and nobody has run it.
  ownerId: string | null;
  ownerRevision?: number;
  contributorIds?: string[];
  collaborationChanges?: {
    id: string;
    by: string;
    at: string;
    type: string;
    recipientId?: string;
  }[];
  securityGeneration?: number;
  ownerName?: string;
  syncState?: 'Synced' | 'Waiting to sync';
  ticket: string;
  issue?: string;
  customer: { name: string; reference?: string; confirmed: boolean };
  // Chats on this computer that worked on the case. Chats never sync.
  chatIds: string[];
  createdAt: string;
  updatedAt: string;
  entries: CaseEntry[];
  // Newest first.
  changes: CaseChange[];
};
export type CustomerInput = {
  name: string;
  reference?: string;
  email?: string;
  username?: string;
  usernameScope?: string;
};
export type Customer = CustomerInput & { id: string };
export type CaseCustomerSelection = { customerId: string } | CustomerInput;
export type CustomerSave = { linked: true } | { match: Customer };
export type CustomerDirectory = {
  customers: Customer[];
  links: { caseId: string; customerId: string }[];
  canWrite?: boolean;
};
export type TeamCustomerPage = CustomerDirectory & { next?: string };

export function checkedCustomerSelection(value: unknown): CaseCustomerSelection;
export function customerEmailKey(value: string | undefined): string | undefined;
export function customerUsernameKey(
  value: Pick<CustomerInput, 'username' | 'usernameScope'>,
): string | undefined;
