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

export type CaseRecord = StoredCaseRecord & {
  zendeskTicketAvailable?: true;
  mailSource?: 'gmail' | 'outlook';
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
  cases: (CaseRecord & { workflowStatus?: CaseRecord['status'] })[];
  maskingRequired?: boolean;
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

export type Customer = { id: string; name: string; reference?: string };
export type CaseCustomerSelection =
  | { customerId: string }
  | { name: string; reference?: string };
export type CaseRequester = {
  source: 'zendesk' | 'slack' | 'gmail' | 'outlook';
  name?: string;
  profileAvailable?: true;
};
export type CustomerDirectory = {
  customers: Customer[];
  links: { caseId: string; customerId: string }[];
};
