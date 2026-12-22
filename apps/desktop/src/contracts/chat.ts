import type { Decision, RequestType } from '@supahelp/contracts/auto-run';
import type {
  AccountSnapshot,
  ActiveContext,
  ContextStamp,
  InvitationView,
  MemberView,
  Scoped,
  WorkspaceRole,
} from './accounts.ts';
import type {
  CaseEditRequest,
  CaseSnapshot,
  CaseUpdate,
  CustomerDirectory,
  CaseCustomerSelection,
  CaseRequester,
} from './cases.ts';
import type {
  ApiSpecPreview,
  ApiSpecRequest,
  CatalogSetup,
  CatalogSnapshot,
} from './catalog.ts';
import type { LinearAccess, LinearSnapshot } from './linear.ts';
import type { ZendeskSetup, ZendeskSnapshot } from './zendesk.ts';
export type ClaudeModel = 'default' | 'sonnet' | 'opus' | 'haiku';

export type ClaudeStatus = {
  state:
    | 'ready'
    | 'missing'
    | 'signed-out'
    | 'unsupported'
    | 'error'
    | 'disconnected';
  message: string;
  model: ClaudeModel;
  executable?: string;
  version?: string;
  email?: string;
  plan?: string;
};

export type ProviderId = 'claude' | 'chatgpt';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ModelSelection = { provider: ProviderId; model: string };
export type ChatOptions = {
  selection?: ModelSelection;
  effort?: Effort;
  confirmation?: 'ask' | 'skip';
  project?: string;
};
export type Attachment = { id: string; name: string; size: number };
export type ChatFile = Attachment & { mime: string; data: string };
export type Project = { path: string; name: string };
export type ProviderStatus = {
  id: ProviderId;
  authentication?: 'subscription' | 'api-key' | 'disconnected';
  state: ClaudeStatus['state'];
  message: string;
  email?: string;
  plan?: string;
  executable?: string;
  version?: string;
};
export type ModelsSettings = {
  providers: ProviderStatus[];
  models: (ModelSelection & { label: string; efforts?: Effort[] })[];
  defaults: Partial<Record<ProviderId, ModelSelection>>;
  selected: ModelSelection;
};

export type ChatMessage =
  | {
      role: 'user';
      text: string;
      question?: string;
      // true: Supa's follow-up after a verified action; 'decision': the hidden
      // turn that carries out a chosen decision option.
      auto?: true | 'decision';
    }
  | { role: 'assistant'; text: string }
  | (CaseUpdate & { role: 'case'; note?: string });
/** Index of the originating assistant message in the append-only chat log. */
export type ReplyAnchor = { replyIndex?: number };
export type ConnectorCheck = ReplyAnchor & {
  connector: string;
  tool: string;
  checkedAt: string;
};
/** A project file change the model is waiting for the user to approve. */
export type FileApproval = ReplyAnchor & {
  requestId: string;
  tool: 'Edit' | 'Write';
  /** Relative to the selected project folder. */
  path: string;
  /** Edit: the text being replaced. Truncated for display. */
  before?: string;
  /** Edit: the replacement. Write: the new file contents. Truncated for display. */
  after: string;
};
export type ZendeskEvidence = ReplyAnchor & {
  site: string;
  ticketId: number;
  checkedAt: string;
};
export type ConnectorDraft = ReplyAnchor & {
  connection: string;
  destination: string;
  binding: string;
  operation: string;
  parameters: Record<string, unknown>;
  version: number;
};
export type InvestigationStep = {
  text: string;
  status: 'pending' | 'active' | 'done' | 'skipped';
  note?: string;
};
export type Assessment = {
  outcome:
    | 'diagnosed'
    | 'resolved'
    | 'ready-for-approval'
    | 'blocked'
    | 'inconclusive';
  finding: string;
  alternative: string;
  evidence: string[];
  remaining: string;
};
export type Investigation = ReplyAnchor & {
  requestType: RequestType;
  goal: string;
  steps: InvestigationStep[];
  assessment?: Assessment;
  verification?: number;
  attempts?: {
    connector: string;
    tool: string;
    result: 'empty' | 'read' | 'failed';
    evidenceId?: string;
  }[];
};
export type EvidenceRead = {
  replyIndex?: number;
  empty?: boolean;
  id: string;
  connector: string;
  tool: string;
  binding?: string;
  record?: string;
  ids?: string[];
  summary: string;
  checkedAt: string;
};
export type Conversation = {
  investigation?: Investigation;
  reads?: EvidenceRead[];
  decision?: Decision;
  /** The reply that proposed `decision`; kept off the Decision wire type. */
  decisionReplyIndex?: number;
  connectorDraft?: ConnectorDraft;
  evidence?: ZendeskEvidence[];
  connectorChecks?: ConnectorCheck[];
  clarification?: ReplyAnchor & {
    id: string;
    question: string;
    options: string[];
    details?: string[];
    kind?: 'record';
  };
  customerReply?: ReplyAnchor & {
    site: string;
    ticketId: number;
    body: string;
    version: number;
  };
  fileApproval?: FileApproval;
  resolutionReview?: ReplyAnchor & {
    id: string;
    version: number;
    dismissed?: boolean;
  };
  playbookIds?: string[];
  publication?: import('@supahelp/contracts/playbooks').PublicationRef & {
    organizationId: string;
  };
  playbookFocusId?: string;
  playbookAction?: ReplyAnchor & import('./playbooks.ts').PlaybookChatAction;
  /** Team workspaces: the shared case this local chat works on. */
  teamCaseId?: string;
  /** Local investigation linkage. The request is reauthorized before a turn. */
  requestInvestigation?: {
    id: string;
    organizationId: string;
    workspaceId: string;
  };
  /** Set on the one chat that belongs to this Playbook. */
  playbookId?: string;
  /** Started by Autopilot; Home → Chats hides it. Stays set after a person writes. */
  autoRun?: true;
  id: string;
  title: string;
  messages: ChatMessage[];
  status: 'idle' | 'running' | 'stopping';
  /** The connected tool the running reply is calling now; cleared when text arrives or the turn ends. */
  step?: { server: string; tool: string };
  /** Distinct tool servers called during the active reply, in order of first use. */
  toolServers?: string[];
  model: string;
  options?: ChatOptions;
  error?: string;
  notice?: string;
};

export type ChatSnapshot = { revision: number; chats: Conversation[] };
export type SendMessage = {
  clarificationId?: string;
  supportIntake?: { organizationId: string; workspaceId: string };
  chatId?: string;
  text: string;
  options?: ChatOptions;
  attachments?: string[];
};
export type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

export type SupahelpApi = import('./sync.ts').SyncApi &
  import('./sync.ts').CollaborationApi &
  import('./sync.ts').MyWorkApi &
  import('./playbooks.ts').DocumentApi &
  import('./pilot-metrics.ts').PilotMetricsApi &
  import('./auto-run.ts').AutoRunApi &
  import('./updates.ts').UpdatesApi & {
    onCloseRequested(listener: (id: string) => void): () => void;
    respondToClose(id: string, accepted: boolean): void;
    getQuickTour(): Promise<Reply<{ seen: boolean }>>;
    completeQuickTour(): Promise<Reply<{ seen: boolean }>>;
    getAccount(): Promise<Reply<AccountSnapshot>>;
    getPreviousWork(): Promise<Reply<{ available: boolean }>>;
    recoverPersonalWork(): Promise<Reply<void>>;
    signInAccount(): Promise<Reply<void>>;
    cancelAccountSignIn(): Promise<Reply<void>>;
    signOutAccount(): Promise<Reply<void>>;
    refreshAccount(): Promise<Reply<void>>;
    getBilling(
      organizationId: string,
      context?: ContextStamp,
    ): Promise<Reply<import('./accounts.ts').BillingView>>;
    previewBillingCapacity(
      organizationId: string,
      capacity: number,
      context?: ContextStamp,
    ): Promise<Reply<import('./accounts.ts').BillingPreview>>;
    changeIndividualBilling(
      action: import('./accounts.ts').IndividualBillingAction,
    ): Promise<Reply<{ opened: boolean }>>;
    exportPersonalWork(): Promise<Reply<{ saved: boolean }>>;
    changeBilling(
      input: import('./accounts.ts').BillingRequest & {
        context?: ContextStamp;
      },
    ): Promise<Reply<{ opened: boolean }>>;
    selectWorkspace(
      context: ActiveContext,
      stamp?: ContextStamp,
    ): Promise<Reply<void>>;
    completeOnboarding(): Promise<Reply<{ completed: true }>>;
    saveOnboarding(
      answers: import('./onboarding.ts').OnboardingAnswers,
    ): Promise<
      Reply<{ onboarding: import('./onboarding.ts').OnboardingAnswers }>
    >;
    createOrganization(input: {
      name: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<{ organizationId: string; workspaceId: string }>>;
    createWorkspace(input: {
      organizationId: string;
      name: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<{ workspaceId: string }>>;
    getWorkspaceMembers(
      workspaceId: string,
      context?: ContextStamp,
    ): Promise<Reply<{ members: MemberView[]; invitations: InvitationView[] }>>;
    getOrganizationMembers(
      organizationId: string,
      context?: ContextStamp,
    ): Promise<
      Reply<
        {
          account: import('./accounts.ts').PublicAccount;
          seated: boolean;
          workspaceCount: number;
        }[]
      >
    >;
    inviteWorkspaceMember(input: {
      workspaceId: string;
      email: string;
      role: WorkspaceRole;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<InvitationView>>;
    resendWorkspaceInvitation(input: {
      invitationId: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<InvitationView>>;
    revokeWorkspaceInvitation(input: {
      invitationId: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<void>>;
    acceptWorkspaceInvitation(
      pendingId: string,
      requestId: string,
    ): Promise<Reply<{ organizationId: string; workspaceId: string }>>;
    declineWorkspaceInvitation(
      pendingId: string,
      requestId: string,
    ): Promise<Reply<void>>;
    setWorkspaceRole(input: {
      workspaceId: string;
      accountId: string;
      role: WorkspaceRole;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<void>>;
    renameWorkspace(input: {
      workspaceId: string;
      name: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<{ workspaceId: string; name: string }>>;
    deleteWorkspace(input: {
      workspaceId: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<void>>;
    removeWorkspaceMember(input: {
      workspaceId: string;
      accountId: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<void>>;
    removeOrganizationMember(input: {
      organizationId: string;
      accountId: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<void>>;
    leaveOrganization(input: {
      organizationId: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<void>>;
    deleteOrganization(input: {
      organizationId: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<void>>;
    renameAccount(name: string): Promise<Reply<{ name: string }>>;
    setOrganizationIcon(input: {
      organizationId: string;
      icon: string | null;
      context?: ContextStamp;
    }): Promise<Reply<void>>;
    setSupportWorkspace(input: {
      organizationId: string;
      workspaceId: string | null;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<{ workspaceId: string | null }>>;
    renameOrganization(input: {
      organizationId: string;
      name: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<{ organizationId: string; name: string }>>;
    transferOrganizationOwner(input: {
      organizationId: string;
      accountId: string;
      requestId: string;
      context?: ContextStamp;
    }): Promise<Reply<void>>;
    exportOrganization(
      organizationId: string,
      context?: ContextStamp,
    ): Promise<Reply<{ saved: boolean }>>;
    onAccountChanged(listener: (snapshot: AccountSnapshot) => void): () => void;
    getConnections(): Promise<Reply<Scoped<CatalogSnapshot>>>;
    openConnectionGuide(id: string): Promise<Reply<void>>;
    previewApiSpec(request: ApiSpecRequest): Promise<Reply<ApiSpecPreview>>;
    testConnectionRead(
      id: string,
      tool: string,
      args: Record<string, unknown>,
    ): Promise<Reply<{ preview: string }>>;
    connectConnection(setup: CatalogSetup): Promise<Reply<CatalogSnapshot>>;
    disconnectConnection(id: string): Promise<Reply<void>>;
    removeConnection(id: string): Promise<Reply<void>>;
    finishConnectionSignIn(id: string, url: string): Promise<Reply<void>>;
    setPostgresScope(id: string, selected: string[]): Promise<Reply<void>>;
    reviewConnectionReads(
      id: string,
      tools: { name: string; fingerprint: string }[],
    ): Promise<Reply<void>>;
    decideConnectionAction(
      id: string,
      action: string,
      decision: 'approve' | 'deny' | 'checked',
    ): Promise<Reply<void>>;
    onConnectionsChanged(
      listener: (snapshot: Scoped<CatalogSnapshot>) => void,
    ): () => void;
    getZendesk(): Promise<Reply<Scoped<ZendeskSnapshot>>>;
    connectZendesk(setup: ZendeskSetup): Promise<Reply<ZendeskSnapshot>>;
    // Signs in again with the stored site and access of this account.
    reconnectZendesk(): Promise<Reply<ZendeskSnapshot>>;
    disconnectZendesk(): Promise<Reply<void>>;
    decideZendeskAction(
      id: string,
      decision: import('./connections.ts').ZendeskDecision,
    ): Promise<Reply<void>>;
    onZendeskChanged(
      listener: (snapshot: Scoped<ZendeskSnapshot>) => void,
    ): () => void;
    getLinear(): Promise<Reply<Scoped<LinearSnapshot>>>;
    connectLinear(access: LinearAccess): Promise<Reply<LinearSnapshot>>;
    disconnectLinear(): Promise<Reply<void>>;
    decideLinearAction(
      id: string,
      decision: 'approve' | 'deny' | 'checked',
    ): Promise<Reply<void>>;
    onLinearChanged(
      listener: (snapshot: Scoped<LinearSnapshot>) => void,
    ): () => void;
    getProjects(context?: ContextStamp): Promise<Reply<Project[]>>;
    chooseProject(context?: ContextStamp): Promise<Reply<Project | undefined>>;
    discardAttachments(
      ids: string[],
      context?: ContextStamp,
    ): Promise<Reply<void>>;
    chooseAttachments(context?: ContextStamp): Promise<Reply<Attachment[]>>;
    getModelsSettings(): Promise<Reply<Scoped<ModelsSettings>>>;
    connectProvider(provider: ProviderId): Promise<Reply<void>>;
    setProviderApiKey(provider: ProviderId, key: string): Promise<Reply<void>>;
    disconnectProvider(provider: ProviderId): Promise<Reply<void>>;
    chooseProviderExecutable(provider: ProviderId): Promise<Reply<void>>;
    openProviderInstall(provider: ProviderId): Promise<Reply<void>>;
    setDefaultModel(selection: ModelSelection): Promise<Reply<void>>;
    getClaudeStatus(): Promise<Reply<ClaudeStatus>>;
    openClaudeSignIn(): Promise<Reply<void>>;
    openClaudeInstall(): Promise<Reply<void>>;
    chooseClaudeExecutable(): Promise<Reply<ClaudeStatus>>;
    setClaudeModel(model: ClaudeModel): Promise<Reply<ClaudeStatus>>;
    getChats(context?: ContextStamp): Promise<Reply<Scoped<ChatSnapshot>>>;
    removeChat(input: {
      chatId: string;
      context: ContextStamp;
    }): Promise<Reply<void>>;
    removeCase(input: {
      caseId: string;
      context: ContextStamp;
    }): Promise<Reply<void>>;
    setCaseStatus(input: {
      caseId: string;
      status: import('./cases.ts').CaseStatus;
      context: ContextStamp;
    }): Promise<Reply<void>>;
    renameChat(
      input: import('./titles.ts').TitleEdit & {
        chatId: string;
        context: ContextStamp;
      },
    ): Promise<Reply<string>>;
    renameCase(
      input: import('./titles.ts').TitleEdit & {
        caseId: string;
        context: ContextStamp;
      },
    ): Promise<Reply<string>>;
    editConnectorDraft(input: {
      chatId: string;
      version: number;
      changes: Record<string, string>;
    }): Promise<Reply<void>>;
    getConnectorDraftTeams(input: {
      chatId: string;
      version: number;
    }): Promise<Reply<import('./connector-draft').ConnectorDraftTeam[]>>;
    reviewConnectorDraft(input: {
      chatId: string;
      version: number;
    }): Promise<Reply<void>>;
    /** Resolves after the approval it opens is answered and the write ends. */
    confirmDecision(input: {
      chatId: string;
      decisionId: string;
      optionId: string;
    }): Promise<Reply<void>>;
    declineDecision(input: {
      chatId: string;
      decisionId: string;
      reason: string;
    }): Promise<Reply<void>>;
    markHadToDig(input: {
      chatId: string;
      decisionId: string;
    }): Promise<Reply<void>>;
    openChatEvidence(input: {
      chatId: string;
      ticketId: number;
    }): Promise<Reply<void>>;
    editCustomerReply(input: {
      chatId: string;
      version: number;
      body: string;
    }): Promise<Reply<void>>;
    reviewCustomerReply(input: {
      chatId: string;
      version: number;
    }): Promise<Reply<void>>;
    sendMessage(
      message: SendMessage,
      context?: ContextStamp,
    ): Promise<Reply<string>>;
    stopReply(chatId: string, context?: ContextStamp): Promise<Reply<void>>;
    answerFileApproval(
      input: { chatId: string; requestId: string; approved: boolean },
      context?: ContextStamp,
    ): Promise<Reply<void>>;
    onChatsChanged(
      listener: (snapshot: Scoped<ChatSnapshot>) => void,
    ): () => void;
    getCases(context: ContextStamp): Promise<Reply<Scoped<CaseSnapshot>>>;
    getCustomers(
      context: ContextStamp,
      caseId?: string,
    ): Promise<Reply<CustomerDirectory>>;
    getLinkedCustomer(
      context: ContextStamp,
      caseId: string,
    ): Promise<Reply<CustomerDirectory>>;
    setCaseCustomer(
      caseId: string,
      selection: CaseCustomerSelection,
      context: ContextStamp,
    ): Promise<Reply<import('./cases').CustomerSave>>;
    getCaseRequester(
      caseId: string,
      context: ContextStamp,
      cachedOnly?: boolean,
    ): Promise<Reply<CaseRequester | undefined>>;
    openCaseRequester(
      caseId: string,
      context: ContextStamp,
    ): Promise<Reply<void>>;
    getCasePeople(input: {
      context: ContextStamp;
    }): Promise<Reply<import('./cases.ts').CasePerson[]>>;
    assignCase(
      input: import('./cases.ts').CaseAssignment,
    ): Promise<Reply<import('./cases.ts').CaseRecord>>;
    editCaseEntry(
      input: CaseEditRequest,
    ): Promise<Reply<CaseUpdate & { version: number }>>;
    cancelCaseEdit(input: {
      context: ContextStamp;
      requestId: string;
    }): Promise<Reply<void>>;
    // Returns the new (or already linked) case id.
    createCase(input: {
      chatId: string;
      context: ContextStamp;
    }): Promise<Reply<string>>;
    undoCaseChange(input: {
      caseId: string;
      changeId: string;
      context: ContextStamp;
    }): Promise<Reply<void>>;
    redoCaseChange(input: {
      caseId: string;
      changeId: string;
      context: ContextStamp;
    }): Promise<Reply<void>>;
    getCaseMarkdown(input: {
      caseId: string;
      context: ContextStamp;
    }): Promise<Reply<string>>;
    onCasesChanged(
      listener: (snapshot: Scoped<CaseSnapshot>) => void,
    ): () => void;
  };
