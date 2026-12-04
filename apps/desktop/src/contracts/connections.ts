export type ZendeskDecision =
  | 'approve'
  | 'deny'
  | 'checked'
  | 'reply-found'
  | 'reply-not-found';
export type ConnectionAccess = 'read' | 'write';
export type ConnectionAction = {
  source?: { caseId: string; resolutionId: string };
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
