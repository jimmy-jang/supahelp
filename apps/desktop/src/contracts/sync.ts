import type {
  RequestCommand,
  RequestQueuePage,
  RequestView,
  WorkPage,
  WorkQuery,
} from '@supahelp/contracts/sync';
import type {
  CollaborateCase,
  CollaborationSnapshot,
  NotificationPreferences,
  SyncOperation,
} from '@supahelp/contracts/sync';
import type { EntryValue } from './cases.ts';
import type { PlaybookContent } from './playbooks.ts';
export type {
  AnswerCandidate,
  CaseNotification,
  CollaborateCase,
  CollaborationSnapshot,
  NotificationCategory,
  NotificationPreferences,
  SyncDocument,
  SyncLease,
  SyncOperation,
  SyncPage,
  SyncReceipt,
} from '@supahelp/contracts/sync';
export type SyncStatus = {
  state:
    | 'disabled'
    | 'checking'
    | 'synced'
    | 'offline'
    | 'read-only'
    | 'locked'
    | 'revoked'
    | 'error';
  pending: number;
  hidden?: string[];
  review?: {
    id: string;
    documentId: string;
    title?: string;
    status?: SyncOperation['status'];
    value?: EntryValue;
    content?: PlaybookContent;
  }[];
  warning?: string;
};

export type SyncApi = {
  flagSharedDocument(input: {
    context: import('./accounts.ts').ContextStamp;
    id: string;
  }): Promise<import('./chat.ts').Reply<SyncStatus>>;
  correctSharedDocument(input: {
    context: import('./accounts.ts').ContextStamp;
    id: string;
    title: string;
    text: string;
  }): Promise<import('./chat.ts').Reply<SyncStatus>>;
  getSync(
    context: import('./accounts.ts').ContextStamp,
  ): Promise<import('./chat.ts').Reply<SyncStatus>>;
  syncNow(
    context: import('./accounts.ts').ContextStamp,
  ): Promise<import('./chat.ts').Reply<SyncStatus>>;
  createTeamCase(
    context: import('./accounts.ts').ContextStamp,
  ): Promise<import('./chat.ts').Reply<string>>;
};
export type CollaborationApi = {
  openCaseLink(input: {
    context: import('./accounts.ts').ContextStamp;
    id: string;
    target?: import('./accounts.ts').TeamCaseTarget;
  }): Promise<import('./chat.ts').Reply<void>>;
  getCollaboration(input: {
    context: import('./accounts.ts').ContextStamp;
  }): Promise<import('./chat.ts').Reply<CollaborationSnapshot>>;
  collaborateCase(
    input: CollaborateCase & { context: import('./accounts.ts').ContextStamp },
  ): Promise<import('./chat.ts').Reply<CollaborationSnapshot>>;
  answerCaseQuestion(input: {
    context: import('./accounts.ts').ContextStamp;
    id: string;
    caseId: string;
    entryId: string;
    base: number;
    text: string;
  }): Promise<import('./chat.ts').Reply<CollaborationSnapshot>>;
  checkCaseAnswer(input: {
    context: import('./accounts.ts').ContextStamp;
    id: string;
  }): Promise<import('./chat.ts').Reply<CollaborationSnapshot>>;
  cancelCaseAnswer(input: {
    context: import('./accounts.ts').ContextStamp;
    id: string;
  }): Promise<import('./chat.ts').Reply<CollaborationSnapshot>>;
  readCaseNotification(input: {
    context: import('./accounts.ts').ContextStamp;
    id: string;
  }): Promise<import('./chat.ts').Reply<CollaborationSnapshot>>;
  setNotificationPreferences(input: {
    context: import('./accounts.ts').ContextStamp;
    preferences: NotificationPreferences;
  }): Promise<import('./chat.ts').Reply<CollaborationSnapshot>>;
  notificationBannerSettings(input: {
    context: import('./accounts.ts').ContextStamp;
    value?: { enabled: boolean; hideDetails: boolean };
  }): Promise<
    import('./chat.ts').Reply<{ enabled: boolean; hideDetails: boolean }>
  >;
  resolveCaseLink(input: {
    context: import('./accounts.ts').ContextStamp;
    id: string;
    pendingId?: string;
  }): Promise<
    import('./chat.ts').Reply<{ workspaceId: string; caseId: string }>
  >;
  clearCaseLink(input: {
    context: import('./accounts.ts').ContextStamp;
    id: string;
  }): Promise<import('./chat.ts').Reply<void>>;
};

export const notificationDefaults: NotificationPreferences = {
  approval: true,
  failure: true,
  question: true,
  'brought-in': true,
  'handed-off': true,
  'playbook-published': true,
  'playbook-updated': true,
};

export type {
  RequestCommand,
  RequestDestination,
  RequestQueuePage,
  RequestDraft,
  RequestView,
  WorkBucket,
  WorkPage,
  WorkQuery,
  WorkReason,
  WorkRow,
} from '@supahelp/contracts/sync';
export type WorkResult =
  | { state: 'ready'; page: WorkPage }
  | { state: 'offline' | 'denied' | 'unavailable' | 'error' };
export type WorkMutation = {
  workspaceId: string;
  caseId: string;
  securityGeneration: number;
};
export type WorkReview = WorkMutation & {
  reviews: Pick<
    import('@supahelp/contracts/sync').WorkReason,
    'kind' | 'subjectId' | 'revision'
  >[];
};
export type WorkFollowUp = WorkMutation & { dueAt: string | null };
export type RoutingEvidence = {
  text: string;
  matchedTerms: string[];
} & (
  | { kind: 'directory' | 'precedent' }
  | {
      kind: 'publication';
      ref: import('@supahelp/contracts/playbooks').PublicationRef;
    }
);
export type RouteSuggestion = {
  destinationId: string;
  evidence: RoutingEvidence[];
};
export type RequestRoutingInput = { caseId: string; evidence: string[] };
export type RequestRoutingResult = {
  destinations: import('@supahelp/contracts/sync').RequestDestination[];
  suggestions: RouteSuggestion[];
};

export type TransferList = {
  enabled: boolean;
  offers: import('@supahelp/contracts/sync').TransferOffer[];
};

export type MyWorkApi = {
  listTransfers(
    context: import('./accounts.ts').ContextStamp,
    caseId?: string,
  ): Promise<import('./chat.ts').Reply<TransferList>>;
  offerTransfer(
    context: import('./accounts.ts').ContextStamp,
    draft: import('@supahelp/contracts/sync').TransferDraft,
  ): Promise<
    import('./chat.ts').Reply<import('@supahelp/contracts/sync').TransferOffer>
  >;
  updateTransfer(
    context: import('./accounts.ts').ContextStamp,
    command: import('@supahelp/contracts/sync').TransferCommand,
  ): Promise<import('./chat.ts').Reply<null>>;

  suggestRequestRoutes(
    context: import('./accounts.ts').ContextStamp,
    input: RequestRoutingInput,
  ): Promise<import('./chat.ts').Reply<RequestRoutingResult>>;
  requestQueueMetrics(
    context: import('./accounts.ts').ContextStamp,
  ): Promise<
    import('./chat.ts').Reply<
      import('@supahelp/contracts/sync').RequestQueueMetrics
    >
  >;

  openRequestInvestigation(
    context: import('./accounts.ts').ContextStamp,
    id: string,
  ): Promise<import('./chat.ts').Reply<string>>;
  requestQueue(
    context: import('./accounts.ts').ContextStamp,
    after?: string,
    organizationWide?: boolean,
  ): Promise<import('./chat.ts').Reply<RequestQueuePage>>;
  getTeamRequest(
    context: import('./accounts.ts').ContextStamp,
    id: string,
  ): Promise<import('./chat.ts').Reply<RequestView>>;
  transitionTeamRequest(
    context: import('./accounts.ts').ContextStamp,
    id: string,
    command: RequestCommand,
  ): Promise<import('./chat.ts').Reply<RequestView | null>>;
  listRequestDestinations(
    context: import('./accounts.ts').ContextStamp,
    requestId?: string,
  ): Promise<
    import('./chat.ts').Reply<
      import('@supahelp/contracts/sync').RequestDestination[]
    >
  >;
  createRequest(
    context: import('./accounts.ts').ContextStamp,
    draft: import('@supahelp/contracts/sync').RequestDraft,
  ): Promise<
    import('./chat.ts').Reply<import('@supahelp/contracts/sync').RequestView>
  >;
  listMyWork(
    context: import('./accounts.ts').ContextStamp,
    query: WorkQuery,
  ): Promise<import('./chat.ts').Reply<WorkResult>>;
  reviewMyWork(
    context: import('./accounts.ts').ContextStamp,
    review: WorkReview,
  ): Promise<import('./chat.ts').Reply<void>>;
  followUpMyWork(
    context: import('./accounts.ts').ContextStamp,
    followUp: WorkFollowUp,
  ): Promise<import('./chat.ts').Reply<void>>;
};
