import type { ReplyAnchor } from './chat.ts';

export type ZendeskDecision =
  | 'approve'
  | 'deny'
  | 'checked'
  | 'reply-found'
  | 'reply-not-found';
export type ConnectionAccess = 'read' | 'write';
export type DraftReview = { version: number; decisionId?: string };
export type TeamEffectScope = Omit<
  import('@supahelp/contracts/sync').TeamCaseEffect,
  'id'
> & {
  organizationId: string;
  workspaceId: string;
  accountId: string;
};

export type ConnectionAction = ReplyAnchor & {
  /** Absent on older receipts, null for actions opened independently of a draft. */
  draftReview?: DraftReview | null;
  source?: { caseId: string; resolutionId: string };
  teamEffect?: TeamEffectScope;
  principal?: string;
  id: string;
  chatId: string;
  tool: string;
  account?: string;
  scope?: string;
  arguments: Record<string, unknown>;
  status:
    | 'pending'
    | 'running'
    | 'verified'
    | 'returned'
    | 'failed'
    | 'unknown'
    | 'cancelled'
    | 'reviewed';
  message?: string;
  zendeskAuditId?: number;
  zendeskReview?: 'reply-found' | 'reply-not-found';
};
