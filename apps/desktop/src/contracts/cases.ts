import type { RequestRef } from '@supahelp/contracts/auto-run';
import type {
  CaseRecord as StoredCaseRecord,
  EntryValue,
  SectionKey,
} from '@supahelp/contracts/cases';
export type {
  CaseChange,
  CaseEntry,
  CaseStatus,
  EntryValue,
  SectionKey,
} from '@supahelp/contracts/cases';

// The Request section keeps its stored and synced 'problem' key for compatibility.
export const CASE_REQUEST_TITLE = 'Request';

export const caseEntryKind: Record<SectionKey, EntryValue['kind']> = {
  summary: 'text',
  customer: 'text',
  problem: 'text',
  reproduction: 'text',
  findings: 'item',
  actions: 'item',
  questions: 'item',
  next: 'text',
  resolution: 'row',
};

export const caseEntryTextOnly = (section: SectionKey) =>
  section === 'questions' ||
  (section !== 'problem' && caseEntryKind[section] === 'text');

// A legacy text-only entry can contain a 120-character label and 2,000-character detail.
export const caseEntryTextLimit = (section: SectionKey) =>
  caseEntryTextOnly(section) ? 6200 : section === 'problem' ? 4200 : 4000;

export function caseEntryContent(entry: EntryValue): string {
  const label =
    entry.section === 'problem' && entry.label === 'Reported'
      ? undefined
      : entry.label;
  const text = label ? `${label}: ${entry.text}` : entry.text;
  return caseEntryTextOnly(entry.section) && entry.detail
    ? `${text}\n${entry.detail}`
    : text;
}

export const isCaseEntryKind = (section: SectionKey, kind: unknown) =>
  Object.hasOwn(caseEntryKind, section) &&
  (kind === caseEntryKind[section] ||
    (kind === 'row' &&
      ['customer', 'problem', 'reproduction'].includes(section)));

export type CaseRecord = StoredCaseRecord & {
  requestSource?: RequestRef['kind'];
};

const INVESTIGATING =
  'Supahelp is investigating. The chat opens when it hands off.';
const LOCKS: Partial<Record<CaseRecord['status'], string>> = {
  new: 'Run this request to start.',
  queued: INVESTIGATING,
  running: INVESTIGATING,
  resume: 'Resume the case, or wait for the limit to reset.',
};

// A team New source case that already has an owner: assigned while Auto run was
// off (T14), so it is a case like any other and cannot be Run. Personal owns
// its New cases ('local') from the start.
export const assignedNew = (
  c: Pick<CaseRecord, 'status' | 'fromSource'> &
    Partial<Pick<CaseRecord, 'ownerId'>>,
) =>
  c.status === 'new' && !!c.fromSource && !!c.ownerId && c.ownerId !== 'local';

// Only a source case is ever locked (D1). Without Auto run it is a case like
// any other, except while a run still holds it, or once a team dismissed it:
// the server takes no more changes to that. Main and the renderer share the
// rule.
export function composerState(
  c: Pick<CaseRecord, 'status' | 'fromSource'> &
    Partial<Pick<CaseRecord, 'ownerId'>>,
  autoRun: boolean,
): {
  locked: boolean;
  reason?: string;
} {
  if (
    c.fromSource &&
    c.status === 'dismissed' &&
    !!c.ownerId &&
    c.ownerId !== 'local'
  )
    return {
      locked: true,
      reason: 'This case was dismissed. The case and its chat are read-only.',
    };
  const reason =
    c.fromSource && !assignedNew(c) && (autoRun || c.status === 'running')
      ? LOCKS[c.status]
      : undefined;
  return reason ? { locked: true, reason } : { locked: false };
}

// The newest Auto run chat among those linked to the case (`chatIds` is in
// link order).
export function latestRunChat(
  c: Pick<CaseRecord, 'chatIds'>,
  chats: { id: string; autoRun?: boolean }[],
): string | undefined {
  return c.chatIds.findLast((id) =>
    chats.some((chat) => chat.id === id && chat.autoRun),
  );
}

export type CaseSnapshot = {
  revision: number;
  customerRevision?: number;
  cases: (CaseRecord & { workflowStatus?: CaseRecord['status'] })[];
  maskingRequired?: boolean;
  pendingChangeIds?: string[];
};

export type CaseUpdate = {
  caseId: string;
  changeId: string;
  entryId: string;
  section: SectionKey;
  text: string;
};

export type CaseEditCommand = {
  caseId: string;
  requestId: string;
} & (
  | { action: 'add'; value: EntryValue }
  | { action: 'update'; entryId: string; version: number; value: EntryValue }
  | { action: 'remove'; entryId: string; version: number }
);
export type CaseEditRequest = CaseEditCommand & {
  context: import('./accounts.ts').ContextStamp;
};

export type CasePerson = { id: string; name: string; role: string };
export type CaseAssignment = {
  caseId: string;
  action: 'bring-in' | 'handoff';
  recipientId: string;
  ownerRevision: number;
  context: import('./accounts.ts').ContextStamp;
};

export type {
  CaseCustomerSelection,
  Customer,
  CustomerDirectory,
  CustomerSave,
} from '@supahelp/contracts/cases';
export type CaseRequester = {
  source: 'zendesk' | 'slack' | 'gmail' | 'outlook';
  name?: string;
  profileAvailable?: true;
};
