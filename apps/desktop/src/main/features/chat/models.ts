import { connectorDraftEditableFields } from '../../../contracts/connector-draft.ts';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { InvestigationBudget, reviewFinding } from './review.ts';
import { chatWorkAgent } from './chat-work.ts';
import type { BackgroundCase } from './service';
import type { Handoff } from '../../../contracts/auto-run';
import type { CaseUpdate } from '../../../contracts/cases';
import type {
  ChatOptions,
  Effort,
  ModelSelection,
  ModelsSettings,
  ProviderId,
  EvidenceRead,
  ConnectorDraft,
} from '../../../contracts/chat';
import type { ClaudeCode } from '../../integrations/claude-code';
import type { Codex } from '../../integrations/codex';
import {
  connectorAgent,
  type AgentConnection,
  type AgentTools,
} from '../../integrations/connector-agent.ts';
import type { ModelCredentials } from '../../platform/model-credentials';
import { assertSubscriptionEnabled } from '../../platform/model-credentials.ts';
import {
  isModelSelection,
  readModelPreferences,
  writeModelPreferences,
  type ModelPreferences,
} from '../../platform/model-settings.ts';
import { caseAgent } from '../cases/agent.ts';
import type { ResolveService } from '../cases/resolve';
import type { CaseService } from '../cases/service';
import { modelCall } from '../connections/actions.ts';
import type { Connections } from '../connections/service';
import type { LinearConnector } from '../linear/service';
import { playbookAgent } from '../playbooks/agent.ts';
import type { PlaybookService } from '../playbooks/service';
import type { ZendeskConnector } from '../zendesk/service';
import { DocumentInference } from './document-inference.ts';
import { observeReads, readLabel } from './evidence.ts';
import { PROJECT_TOOL_SERVER, projectAgent } from './project-agent.ts';
import type { ChatService, ChatSession } from './service';

export class ChatModels {
  private file: string;
  readonly claude: ClaudeCode;
  readonly codex: Codex;
  private preferences: ModelPreferences = { defaults: {} };
  private saving = Promise.resolve();
  private loaded: Promise<void>;
  private credentials?: ModelCredentials;
  private changingAuthentication = false;

  private async changeAuthentication(
    run: (guard: () => void) => Promise<void>,
  ) {
    if (this.changingAuthentication) throw Error('model-busy');
    this.changingAuthentication = true;
    const generation = () =>
      this.accountContext?.authenticationGeneration?.() ??
      this.accountContext?.generation();
    const started = generation();
    const guard = () => {
      if (started !== generation()) throw Error('account-access');
    };
    try {
      await this.loaded;
      guard();
      await run(guard);
      guard();
    } finally {
      this.changingAuthentication = false;
    }
  }
  private linear?: LinearConnector;
  private zendesk?: ZendeskConnector;
  private connections?: Connections;
  private documents: DocumentInference;
  private cases?: CaseService;
  private resolution?: {
    resolve: ResolveService;
    chats: Pick<ChatService, 'offerResolutionReview'> &
      Partial<Pick<ChatService, 'caseUndone'>>;
  };
  configureResolution(
    resolve: ResolveService,
    chats: NonNullable<ChatModels['resolution']>['chats'],
  ) {
    this.resolution = { resolve, chats };
  }
  private work?: {
    chats: Pick<ChatService, 'chatWork' | 'activeReplyIndex'>;
    receipts(id: string): Promise<unknown>;
  };
  configureChatWork(
    chats: Pick<ChatService, 'chatWork' | 'activeReplyIndex'>,
    receipts: (id: string) => Promise<unknown>,
  ) {
    this.work = { chats, receipts };
  }

  private reviewingConnectorDrafts = new Set<string>();

  async connectorDraftTeams(
    chatId: string,
    read: () => ConnectorDraft,
    guard: () => void,
  ) {
    const draft = read();
    if (
      !connectorDraftEditableFields(draft).team ||
      !(await this.canUse('linear', false))
    )
      return [];
    const check = () => {
      guard();
      if (read() !== draft) throw Error('reply-draft-changed');
    };
    check();
    this.linear?.resumeChat(chatId);
    return (
      (await this.linear?.draftTeams(
        chatId,
        draft.binding,
        draft.operation,
        check,
      )) ?? []
    );
  }

  async reviewConnectorDraft(
    chatId: string,
    read: () => ConnectorDraft,
    guard: () => void,
    // Runs once every check passed, as the approval opens. A throw before it
    // means no approval was shown.
    opened?: () => void,
    decisionId?: string,
  ) {
    if (this.reviewingConnectorDrafts.has(chatId)) throw Error('reply-running');
    const draft = read();
    const check = () => {
      guard();
      if (read() !== draft) throw Error('reply-draft-changed');
    };
    this.reviewingConnectorDrafts.add(chatId);
    try {
      const linear = draft.connection === 'linear';
      if (
        !(await this.canUse(
          linear ? 'linear' : `catalog:${draft.connection}`,
          false,
        ))
      )
        throw Error('account-access');
      check();
      const connector = linear ? this.linear : this.connections;
      connector?.resumeChat(chatId);
      const linearAgent = linear
        ? await this.linear?.agent(chatId, check, () => draft.replyIndex)
        : undefined;
      const destination = linear
        ? linearAgent && { binding: linearAgent.binding, agent: linearAgent }
        : (
            await this.connections?.agents(
              chatId,
              check,
              () => draft.replyIndex,
            )
          )?.find((item) => item.id === draft.connection);
      check();
      if (
        !destination ||
        destination.binding !== draft.binding ||
        !destination.agent.tools.some(
          (item) =>
            item.name === draft.operation &&
            item.annotations?.readOnlyHint !== true,
        )
      )
        throw Error('connector-draft-changed');
      // Newest first: ConnectionActions adds each receipt at the front.
      const receipts = () =>
        (
          (linear
            ? this.linear?.snapshot().actions
            : this.connections
                ?.snapshot()
                .connections.find((item) => item.id === draft.connection)
                ?.actions) ?? []
        ).filter(
          (item) =>
            item.chatId === chatId &&
            item.tool === draft.operation &&
            Object.entries(draft.parameters).every(([key, value]) =>
              isDeepStrictEqual(item.arguments[key], value),
            ),
        );
      if (
        receipts().some(
          (item) => !['cancelled', 'failed'].includes(item.status),
        )
      )
        throw Error('connector-draft-reviewed');
      opened?.();
      const result = await destination.agent.call(
        draft.operation,
        draft.parameters,
        undefined,
        { version: draft.version, decisionId },
      );
      if (result.isError) throw Error('connector-draft-reviewed');
      return receipts()[0];
    } finally {
      this.reviewingConnectorDrafts.delete(chatId);
    }
  }

  private playbooks?: PlaybookService;
  private attachedPlaybooks = new Map<string, string[]>();
  freshTools(chatId: string) {
    return !!(
      this.attachedPlaybooks.get(chatId)?.length ||
      this.playbookChats?.publicationForChat(chatId)
    );
  }
  private playbookChats?: Pick<
    ChatService,
    | 'playbookFocus'
    | 'offerPlaybookAction'
    | 'requestFileApproval'
    | 'publicationForChat'
    | 'requestForChat'
  >;
  configurePlaybooks(
    books: PlaybookService,
    chats?: ChatModels['playbookChats'],
  ) {
    this.playbooks = books;
    this.playbookChats = chats;
  }
  attachPlaybooks(chatId: string, ids: string[]) {
    if (ids.length) this.attachedPlaybooks.set(chatId, [...ids]);
    else this.attachedPlaybooks.delete(chatId);
  }
  private caseUpdated?: (chatId: string, update: CaseUpdate) => void;
  private accountContext?: {
    generation(): number;
    authenticationGeneration?(): number;
    canUse(capability: string): Promise<boolean>;
    canUseModel?(provider: ProviderId, ready: boolean): Promise<boolean>;
    canUseInBackground?(capability: string): Promise<boolean>;
  };

  constructor(
    file: string,
    claude: ClaudeCode,
    codex: Codex,
    linear?: LinearConnector,
    zendesk?: ZendeskConnector,
    connections?: Connections,
    accountContext?: ChatModels['accountContext'],
    cases?: CaseService,
    caseUpdated?: (chatId: string, update: CaseUpdate) => void,
    credentials?: ModelCredentials,
  ) {
    this.credentials = credentials;
    this.cases = cases;
    this.caseUpdated = caseUpdated;
    this.accountContext = accountContext;
    this.file = file;
    this.claude = claude;
    this.codex = codex;
    this.linear = linear;
    this.zendesk = zendesk;
    this.connections = connections;
    this.loaded = this.load();
    this.documents = new DocumentInference(
      claude,
      codex,
      () => this.settings(),
      accountContext,
    );
  }

  private async load() {
    this.preferences = await readModelPreferences(this.file);
    if (this.preferences.codexExecutable)
      this.codex.useExecutable(this.preferences.codexExecutable);
  }

  private save(update: (current: ModelPreferences) => ModelPreferences) {
    const saving = this.saving.then(async () => {
      const next = update(this.preferences);
      await writeModelPreferences(this.file, next);
      this.preferences = next;
    });
    this.saving = saving.catch(() => {});
    return saving;
  }

  async settings(
    background = false,
    canUseReadyProvider?: (provider: ProviderId) => Promise<boolean>,
  ): Promise<ModelsSettings> {
    await this.loaded;
    const [claude, chatgpt] = await Promise.all([
      this.claude.status(),
      this.codex.status(),
    ]);
    const models: ModelsSettings['models'] = [];
    if (claude.state === 'ready') {
      const catalog = await this.claude.models().catch(() => []);
      for (const model of catalog) {
        if (
          /^[a-zA-Z0-9._-]{1,120}$/.test(model.value) &&
          model.value !== 'default'
        )
          models.push({
            provider: 'claude',
            model: model.value,
            label: model.displayName,
            efforts: model.supportedEffortLevels,
          });
      }
      if (!catalog.length)
        for (const model of ['sonnet', 'opus', 'haiku'])
          models.push({
            provider: 'claude',
            model,
            label: `Claude ${model[0].toUpperCase()}${model.slice(1)}`,
          });
    }
    let codexDefault: string | undefined;
    if (chatgpt.state === 'ready') {
      for (const model of await this.codex.models().catch(() => []))
        if (
          model.model !== 'default' &&
          isModelSelection({ provider: 'chatgpt', model: model.model })
        ) {
          if (model.isDefault) codexDefault = model.model;
          models.push({
            provider: 'chatgpt',
            model: model.model,
            label: model.displayName,
            efforts: model.supportedReasoningEfforts
              ?.map((item) => item.reasoningEffort)
              .filter((value): value is Effort =>
                ['low', 'medium', 'high', 'xhigh', 'max'].includes(value),
              ),
          });
        }
    }
    // Document drafting runs with this selection, so prefer a provider the
    // current account may use; the saved choice can belong to another account.
    const defaults: ModelsSettings['defaults'] = {};
    const account = this.accountContext;
    for (const provider of ['claude', 'chatgpt'] as const) {
      const candidates = models.filter((model) => model.provider === provider);
      if (!candidates.length) continue;
      const allowed = await (canUseReadyProvider?.(provider) ??
        (background ? undefined : account?.canUseModel?.(provider, true)) ??
        this.canUse(`model:${provider}`, background));
      if (!allowed) continue;
      const saved = this.preferences.defaults[provider];
      const preferred = provider === 'claude' ? claude.model : codexDefault;
      const chosen =
        candidates.find((model) => model.model === saved?.model) ??
        candidates.find((model) => model.model === preferred) ??
        (provider === 'claude'
          ? (candidates.find((model) => model.model === 'sonnet') ??
            candidates.find((model) =>
              model.model.startsWith('claude-sonnet-'),
            ))
          : undefined) ??
        candidates[0];
      defaults[provider] = { provider, model: chosen.model };
    }
    const selected = defaults.claude ??
      defaults.chatgpt ?? { provider: 'claude', model: 'sonnet' };
    return {
      providers: [
        {
          ...claude,
          id: 'claude',
          authentication: (await this.credentials?.get('claude'))?.mode,
        },
        {
          ...chatgpt,
          authentication: (await this.credentials?.get('chatgpt'))?.mode,
        },
      ],
      models,
      defaults,
      selected,
    };
  }

  async select(selection: ModelSelection, guard?: () => void) {
    const settings = await this.settings();
    if (
      this.accountContext &&
      !(await this.accountContext.canUse(`model:${selection.provider}`))
    )
      throw Error('account-access');
    if (
      !settings.models.some(
        (model) =>
          model.provider === selection.provider &&
          model.model === selection.model,
      ) ||
      !settings.providers.some(
        (provider) =>
          provider.id === selection.provider && provider.state === 'ready',
      )
    )
      throw Error('invalid-model');
    await this.save((current) => {
      guard?.();
      return {
        ...current,
        defaults: { ...current.defaults, [selection.provider]: selection },
      };
    });
  }

  async connect(
    provider: ProviderId,
    openExternal: (url: string) => Promise<void>,
  ) {
    return this.changeAuthentication(async (guard) => {
      assertSubscriptionEnabled();
      this.cancelDocumentDrafts(provider);
      if (this.credentials) {
        if (provider === 'chatgpt') await this.codex.disconnect();
        else this.claude.close();
        guard();
        await this.credentials.set(provider, 'subscription');
        guard();
      }
      if (provider === 'chatgpt') {
        const url = await this.codex.signIn();
        guard();
        try {
          await openExternal(url);
          guard();
        } catch (error) {
          await this.codex.disconnect();
          throw error;
        }
      } else {
        await this.claude.configure({ enabled: true });
        guard();
        await this.claude.signIn();
      }
    });
  }

  async disconnect(provider: ProviderId) {
    return this.changeAuthentication(async (guard) => {
      this.cancelDocumentDrafts(provider);
      // Remove the durable key even if a provider process no longer responds.
      await this.credentials?.set(provider, 'disconnected');
      guard();
      if (provider === 'chatgpt') await this.codex.disconnect();
      else await this.claude.configure({ enabled: false });
    });
  }

  async setApiKey(provider: ProviderId, key: string) {
    return this.changeAuthentication(async (guard) => {
      if (!this.credentials) throw Error('model-credentials');
      this.cancelDocumentDrafts(provider);
      if (provider === 'chatgpt') {
        await this.codex.disconnect();
        guard();
      }
      await this.credentials.set(provider, 'api-key', key);
      guard();
      if (provider === 'claude') await this.claude.configure({ enabled: true });
    });
  }

  async chooseExecutable(provider: ProviderId, executable: string) {
    this.cancelDocumentDrafts(provider);
    await this.loaded;
    if (provider === 'claude') await this.claude.configure({ executable });
    else {
      await this.save((current) => ({
        ...current,
        codexExecutable: executable,
      }));
      this.codex.useExecutable(executable);
    }
  }

  cancelTools(chatId: string) {
    this.linear?.cancelChat(chatId);
    this.zendesk?.cancelChat(chatId);
    this.connections?.cancelChat(chatId);
  }
  caseForChat(chatId: string) {
    return this.cases?.caseForChat(chatId);
  }
  /** linkChat reads the case first, so only a case this person may use links. */
  private canUse(capability: string, background: boolean) {
    const account = this.accountContext;
    return background && account?.canUseInBackground
      ? account.canUseInBackground(capability)
      : (account?.canUse(capability) ?? Promise.resolve(true));
  }

  linkCase(chatId: string, caseId: string, background?: BackgroundCase) {
    const cases = background?.cases ?? this.cases;
    if (!cases) throw Error('unknown-case');
    cases.linkChat(
      caseId,
      chatId,
      background?.operation ?? {
        context: cases.context(),
        signal: cases.operationSignal(),
      },
    );
  }

  cancelDocumentDrafts(provider?: ProviderId) {
    this.documents.cancel(provider);
  }
  draftDocument(data: unknown, selection: ModelSelection, signal: AbortSignal) {
    return this.documents.draftDocument(data, selection, signal);
  }
  /**
   * `run` marks an Autopilot session: read tools only, no resolution offer, no
   * Playbook management, no file approvals and no project folder.
   */
  open(
    options: ChatOptions = {},
    chatId?: string,
    run?: {
      handOff(h: Handoff, caseTitle?: string): Promise<void>;
      ownerRevision?: number;
      background?: BackgroundCase;
    },
  ): ChatSession {
    if (run)
      options = {
        ...(options.selection ? { selection: options.selection } : {}),
        ...(options.effort ? { effort: options.effort } : {}),
      };
    const accountContext = this.accountContext,
      originGeneration = accountContext?.generation(),
      contextAbort = new AbortController();
    const background = run?.background;
    const cases = background?.cases ?? this.cases,
      playbooks = background?.playbooks ?? this.playbooks,
      updated = this.caseUpdated,
      originContext = cases?.context();
    let budget = new InvestigationBudget();
    let handedOff = false;
    const activeIndex = () =>
      chatId ? this.work?.chats.activeReplyIndex(chatId) : undefined;
    let currentTurn:
      | {
          controller: AbortController;
          signal: AbortSignal;
          userText: string;
          continuation: boolean;
        }
      | undefined;
    let selectedCapability: string | undefined;
    const check = () => {
      contextAbort.signal.throwIfAborted();
      if (background) {
        background.operation.signal.throwIfAborted();
        background.cases.assertContext(background.operation.context);
        background.cases.team?.guard(background.operation, true);
      } else if (
        accountContext &&
        originGeneration !== accountContext.generation()
      )
        throw Error('chat-closed');
    };
    const guard = async (capability: string) => {
      check();
      if (!(await this.canUse(capability, !!background)))
        throw Error('account-access');
      check();
    };
    const secured = (
      capability: string,
      agent: AgentTools,
      local: 'chat' | 'case' | 'other' = 'other',
    ): AgentTools => ({
      tools: agent.tools,
      call: async (name, args, signal, draftReview) => {
        await guard(capability);
        check();
        const current = modelCall(
          AbortSignal.any([
            contextAbort.signal,
            ...(currentTurn ? [currentTurn.signal] : []),
            ...(signal ? [signal] : []),
          ]),
        );
        current.throwIfAborted();
        const read = agent.tools.some(
          (t) => t.name === name && t.annotations?.readOnlyHint === true,
        );
        const refuse = (text: string) => ({
          isError: true,
          content: [{ type: 'text' as const, text }],
        });
        if (
          currentTurn?.continuation &&
          !read &&
          !(
            local === 'chat' &&
            [
              'get_chat_work',
              'start_investigation',
              'update_plan',
              'finish_investigation',
              'ask_chat_choice',
              'ask_chat_question',
              'save_connector_draft',
              'save_zendesk_reply',
              'propose_decision',
            ].includes(name)
          ) &&
          !(local === 'case' && run && name === 'hand_off')
        )
          return refuse(
            'Follow-up checks cannot execute changes or request approval.',
          );
        const handoff = local === 'case' && run && name === 'hand_off';
        if (handoff && chatId && this.work) {
          const work = this.work.chats.chatWork(chatId);
          if (!work.investigation?.assessment || !work.decision)
            return refuse(
              'Call finish_investigation and propose_decision before hand_off.',
            );
        }
        if (read && chatId && this.work && currentTurn) {
          const plan = this.work.chats.chatWork(chatId).investigation;
          if (plan && plan.replyIndex === activeIndex()) {
            const issue = budget.read(
              capability,
              name,
              args,
              plan.verification,
            );
            if (issue) return refuse(issue);
          }
        }
        const result = await agent.call(name, args, current, draftReview);
        if (handoff && !result.isError) handedOff = true;
        if (background) check();
        return result;
      },
    });
    let session: ChatSession | undefined;
    const connections: AgentConnection[] = [];
    const connectors = [
      {
        name: 'linear' as const,
        service: this.linear,
        agent: (id: string, replyIndex: () => number | undefined) =>
          this.linear?.agent(id, undefined, replyIndex),
      },
      {
        name: 'zendesk' as const,
        service: this.zendesk,
        agent: (id: string, replyIndex: () => number | undefined) =>
          this.zendesk?.agent(id, undefined, undefined, undefined, replyIndex),
      },
    ];
    let closed = false;
    const load = async () => {
      await this.loaded;
      if (session) return session;
      const catalog = await this.settings(!!background);
      const selected = options.selection ?? catalog.selected;
      selectedCapability = `model:${selected.provider}`;
      await guard(selectedCapability);
      const model = catalog.models.find(
        (item) =>
          item.provider === selected.provider && item.model === selected.model,
      );
      if (
        !model ||
        (options.effort && !model.efforts?.includes(options.effort))
      )
        throw Error('invalid-model');
      if (chatId) {
        try {
          // The session (and these tools) outlive one turn, so read the
          // active turn at call time instead of capturing the first one.
          const turnSignal = () => {
            if (!currentTurn) throw Error('case-turn-ended');
            return currentTurn.signal;
          };
          if (selected.provider === 'chatgpt' && options.project) {
            const chats = this.playbookChats;
            connections.push(
              await connectorAgent(
                PROJECT_TOOL_SERVER,
                secured(
                  selectedCapability,
                  projectAgent(
                    options.project,
                    turnSignal,
                    chats &&
                      ((request) => chats.requestFileApproval(chatId, request)),
                  ),
                ),
              ),
            );
          }
          // Display names for evidence labels; catalog names are added below.
          const names = new Map([
            ['linear', 'Linear'],
            ['zendesk', 'Zendesk'],
          ]);
          const named = (name?: string) =>
            name && /^[A-Za-z][\w .-]{0,30}$/.test(name) ? name : undefined;
          const labelOf = (read: EvidenceRead) =>
            readLabel(
              read,
              named(names.get(read.connector)) ??
                named(
                  read.connector[0].toUpperCase() + read.connector.slice(1),
                ) ??
                'Connector',
            );
          // Runs cite reads too, so use the run-capable work handle.
          const reads = () => this.work?.chats.chatWork(chatId).reads ?? [];
          if (cases && originContext && currentTurn) {
            const resolution = run ? undefined : this.resolution;
            const agent = caseAgent(
              cases,
              chatId,
              {
                context: originContext,
                get signal() {
                  return turnSignal();
                },
                guard: () => {
                  check();
                  turnSignal().throwIfAborted();
                },
                committed: (update) => updated?.(chatId, update),
                undone: (caseId, changeId) =>
                  resolution?.chats.caseUndone?.(caseId, changeId),
              },
              resolution && {
                resolve: resolution.resolve,
                offer: (draft) =>
                  resolution.chats.offerResolutionReview(chatId, draft),
              },
              run,
              (id) => {
                const read = reads().find((item) => item.id === id);
                return read && { label: labelOf(read) };
              },
              (label) => reads().some((read) => labelOf(read) === label),
            );
            if (agent)
              connections.push(
                await connectorAgent(
                  'supahelp-case',
                  secured(selectedCapability, agent, 'case'),
                ),
              );
          }
          if (playbooks && originContext && currentTurn) {
            const publication = this.playbookChats?.publicationForChat(chatId);
            const agent = playbookAgent(
              playbooks,
              this.attachedPlaybooks.get(chatId) ?? [],
              {
                context: originContext,
                get signal() {
                  return turnSignal();
                },
                guard: check,
              },
              run || !this.playbookChats
                ? undefined
                : {
                    focus: () => this.playbookChats?.playbookFocus(chatId),
                    caseId: () => cases?.caseForChat(chatId),
                    userText: () => currentTurn?.userText ?? '',
                    offer: (action) =>
                      this.playbookChats!.offerPlaybookAction(chatId, action),
                  },
              !!run,
              !run && this.work
                ? (kind, matches) => {
                    check();
                    turnSignal().throwIfAborted();
                    const chat = this.work!.chats;
                    if (chat.chatWork(chatId).clarification) return;
                    const title =
                      kind === 'playbook_title' ? 'Playbook' : 'case';
                    chat.chatWork(chatId, {
                      clarification: {
                        id: randomUUID(),
                        kind: 'record',
                        question: `Choose a ${title}`,
                        options: matches.map(
                          (match) =>
                            `Use ${title} ${match.number ? '#' + match.number + ' · ' : ''}${match.id}`,
                        ),
                        details: matches.map((match) =>
                          match.title.slice(0, 160),
                        ),
                      },
                    });
                  }
                : undefined,
              !run && this.playbookChats
                ? {
                    ref:
                      originContext.context.kind === 'team' &&
                      publication?.organizationId ===
                        originContext.context.organizationId
                        ? { id: publication.id, version: publication.version }
                        : undefined,
                    target: () => {
                      const request =
                        this.playbookChats?.requestForChat(chatId);
                      if (request) return { kind: 'request', id: request.id };
                      const id = cases?.caseForChat(chatId);
                      return id ? { kind: 'case', id } : undefined;
                    },
                  }
                : undefined,
            );
            if (agent)
              connections.push(
                await connectorAgent(
                  'supahelp-playbooks',
                  secured(selectedCapability, agent),
                ),
              );
          }
          const work = run ? undefined : this.work;
          // Runs get supahelp-chat too, to plan and prepare a write.
          const chatWork = this.work;
          const destinations: NonNullable<
            Parameters<typeof chatWorkAgent>[0]['destinations']
          > = new Map();
          // Runs record reads too: reads and connectorChecks are run work.
          const observe = (
            connector: string,
            agent: AgentTools,
            binding?: string,
          ) =>
            observeReads(
              connector,
              agent,
              () => {
                const turn = currentTurn;
                if (!chatWork || !turn) return undefined;
                return (update) => {
                  if (currentTurn !== turn) return undefined;
                  check();
                  turn.signal.throwIfAborted();
                  return chatWork.chats.chatWork(chatId, update);
                };
              },
              binding,
              activeIndex,
            );
          let draftZendesk: Parameters<typeof chatWorkAgent>[0]['zendesk'];
          const replyIndex = () => work?.chats.activeReplyIndex(chatId);
          for (const connector of connectors) {
            if (
              accountContext &&
              !(await this.canUse(connector.name, !!background))
            )
              continue;
            const agent = await connector.agent(chatId, replyIndex);
            if (agent) {
              const site =
                connector.name === 'zendesk'
                  ? this.zendesk?.snapshot().site
                  : undefined;
              const write =
                work &&
                site &&
                agent.tools.some((tool) => tool.name === 'reply_to_ticket');
              if (
                chatWork &&
                connector.name === 'linear' &&
                'binding' in agent &&
                typeof agent.binding === 'string'
              )
                destinations.set('linear', {
                  binding: agent.binding,
                  destination: this.linear?.snapshot().account || 'Linear',
                  tools: agent.tools,
                });
              const scoped = secured(connector.name, agent);
              const wrapped = observe(
                connector.name,
                scoped,
                'binding' in agent && typeof agent.binding === 'string'
                  ? agent.binding
                  : undefined,
              );
              const call: AgentTools['call'] = async (
                name,
                args,
                signal,
                draftReview,
              ) => {
                const turn = currentTurn;
                const choose =
                  work && site && name === 'search_tickets'
                    ? args.choose
                    : undefined;
                const inputs = { ...args };
                if (choose !== undefined) {
                  if (typeof choose !== 'boolean')
                    throw Error('Invalid choice flag.');
                  delete inputs.choose;
                }
                const result = await wrapped.call(
                  name,
                  inputs,
                  signal,
                  draftReview,
                );
                if (
                  !work ||
                  !site ||
                  !turn ||
                  currentTurn !== turn ||
                  result.isError ||
                  (name !== 'get_ticket' && choose !== true)
                )
                  return result;
                check();
                turn.signal.throwIfAborted();
                const part = result.content.find(
                  (entry) => entry.type === 'text',
                );
                const data =
                  part?.type === 'text' ? JSON.parse(part.text) : undefined;
                const current = work.chats.chatWork(chatId);
                if (
                  name === 'get_ticket' &&
                  Number.isSafeInteger(data?.id) &&
                  data.id === inputs.ticket_id
                ) {
                  work.chats.chatWork(chatId, {
                    ticketRead: {
                      site,
                      ticketId: data.id,
                      checkedAt: new Date().toISOString(),
                    },
                  });
                }
                if (
                  choose === true &&
                  data?.page === 1 &&
                  Array.isArray(data.tickets) &&
                  data.count === data.tickets.length &&
                  data.tickets.length >= 2 &&
                  data.tickets.length <= 10 &&
                  !current.clarification
                ) {
                  const tickets = data.tickets as {
                    id: number;
                    subject?: string;
                  }[];
                  if (
                    tickets.every(
                      (ticket) =>
                        Number.isSafeInteger(ticket.id) && ticket.id > 0,
                    )
                  ) {
                    work.chats.chatWork(chatId, {
                      clarification: {
                        kind: 'record',
                        id: randomUUID(),
                        question: 'Choose a Zendesk ticket',
                        options: tickets.map(
                          (ticket) => `Use Zendesk #${ticket.id} at ${site}`,
                        ),
                        details: tickets.map((ticket) =>
                          typeof ticket.subject === 'string'
                            ? ticket.subject.slice(0, 160)
                            : '',
                        ),
                      },
                    });
                    return {
                      content: [
                        {
                          type: 'text',
                          text: 'A ticket picker is shown. Wait for selection.',
                        },
                      ],
                    };
                  }
                }
                return result;
              };
              const tools = agent.tools
                .filter((tool) => !write || tool.name !== 'reply_to_ticket')
                .map((tool) =>
                  work && site && tool.name === 'search_tickets'
                    ? {
                        ...tool,
                        description:
                          tool.description +
                          ' Pass choose=true when the request needs one target, then wait if a ticket picker is shown.',
                        inputSchema: {
                          ...tool.inputSchema,
                          properties: {
                            ...tool.inputSchema.properties,
                            choose: { type: 'boolean' },
                          },
                        },
                      }
                    : tool,
                );
              if (write)
                draftZendesk = {
                  site,
                  agent: { ...wrapped, call },
                  approvalAgent: async (version) => {
                    await guard(connector.name);
                    return this.zendesk?.agent(
                      chatId,
                      undefined,
                      () => {
                        if (
                          work.chats.chatWork(chatId).customerReply?.version !==
                          version
                        )
                          throw Error('reply-draft-changed');
                      },
                      undefined,
                      replyIndex,
                    );
                  },
                };
              connections.push(
                await connectorAgent(connector.name, {
                  tools,
                  call: (name, args, signal) => {
                    if (write && name === 'reply_to_ticket')
                      throw Error('Use the saved draft.');
                    return call(name, args, signal);
                  },
                }),
              );
            }
          }

          for (const connection of (await this.connections?.agents(
            chatId,
            undefined,
            replyIndex,
          )) ?? []) {
            if (
              (background && connection.foregroundOnly) ||
              (accountContext &&
                !(await this.canUse(`catalog:${connection.id}`, !!background)))
            )
              continue;
            names.set(connection.id, connection.destination.split(' · ')[0]);
            if (chatWork)
              destinations.set(connection.id, {
                binding: connection.binding,
                destination: connection.destination,
                tools: connection.agent.tools,
                draftTarget: async (name, args, signal) => {
                  const turn = turnSignal();
                  if (
                    !(await this.canUse(
                      `catalog:${connection.id}`,
                      !!background,
                    ))
                  )
                    throw Error('account-access');
                  check();
                  return connection.draftTarget(
                    name,
                    args,
                    signal ? AbortSignal.any([turn, signal]) : turn,
                  );
                },
              });
            connections.push(
              await connectorAgent(
                connection.name,
                observe(
                  connection.id,
                  secured(`catalog:${connection.id}`, connection.agent),
                  connection.binding,
                ),
              ),
            );
          }
          if (chatWork)
            connections.push(
              await connectorAgent(
                'supahelp-chat',
                secured(
                  selectedCapability,
                  chatWorkAgent({
                    activeIndex,
                    review: async (plan, assessment, reads, signal) => {
                      if (
                        assessment.outcome !== 'resolved' &&
                        !(
                          assessment.outcome === 'diagnosed' &&
                          (plan.attempts?.length ?? 0) >= 3
                        )
                      )
                        return;
                      if (budget.reviewCount >= 2)
                        return 'Review limit reached. Report the uncertainty as inconclusive.';
                      budget.reviewCount++;
                      const current = signal ?? turnSignal();
                      try {
                        await guard(`model:${selected.provider}`);
                        const issue = await reviewFinding(
                          selected.provider === 'chatgpt'
                            ? this.codex
                            : this.claude,
                          selected.model,
                          plan,
                          assessment,
                          reads,
                          current,
                        );
                        await guard(`model:${selected.provider}`);
                        return issue;
                      } catch {
                        current.throwIfAborted();
                        return 'Independent review unavailable. Report as inconclusive and explain the verification limit.';
                      }
                    },
                    current: () => {
                      turnSignal().throwIfAborted();
                      return chatWork.chats.chatWork(chatId);
                    },
                    save: (update) => {
                      turnSignal().throwIfAborted();
                      chatWork.chats.chatWork(chatId, update);
                    },
                    receipts: () => chatWork.receipts(chatId),
                    destinations,
                    zendesk: draftZendesk,
                    run: !!run,
                    labelOf,
                  }),
                  'chat',
                ),
              ),
            );
          check();
        } catch (error) {
          connections.forEach((connection) => connection.close());
          throw error;
        }
      }
      await guard(selectedCapability);
      check();
      if (closed) throw Error('chat-closed');
      session ??=
        selected?.provider === 'chatgpt'
          ? this.codex.open(selected.model, options, connections)
          : this.claude.open(
              selected.model,
              options,
              connections,
              undefined,
              chatId && this.playbookChats && !run
                ? (request) =>
                    currentTurn?.continuation
                      ? Promise.resolve(false)
                      : this.playbookChats!.requestFileApproval(chatId, request)
                : undefined,
            );
      if (closed) {
        session.close();
        connections.forEach((connection) => connection.close());
      }
      return session;
    };
    const catalogConnections = this.connections;
    const toolGeneration = catalogConnections?.toolsGeneration?.();
    return {
      investigates: !!(chatId && this.work),
      handedOff: () => handedOff,
      toolsChanged: () =>
        catalogConnections?.toolsGeneration?.() !== toolGeneration,
      get provider() {
        return session?.provider;
      },
      async *reply(text, signal, files, userText = text, continuation = false) {
        if (!continuation) budget = new InvestigationBudget();
        if (signal.aborted) return;
        if (closed) throw Error('chat-closed');
        const controller = new AbortController();
        currentTurn = {
          continuation,
          controller,
          userText,
          signal: AbortSignal.any([
            signal,
            controller.signal,
            contextAbort.signal,
          ]),
        };
        const turn = currentTurn;
        const active = await load();
        if (selectedCapability) await guard(selectedCapability);
        check();
        if (signal.aborted) return;
        if (closed) throw Error('chat-closed');
        if (chatId)
          connectors.forEach((connector) =>
            connector.service?.resumeChat(chatId),
          );
        if (chatId) catalogConnections?.resumeChat(chatId);
        try {
          yield* active.reply(text, turn.signal, files);
        } finally {
          turn.controller.abort();
          if (chatId && !closed) {
            catalogConnections?.cancelChat(chatId);
            connectors.forEach((connector) =>
              connector.service?.cancelChat(chatId),
            );
          }
        }
      },
      close() {
        contextAbort.abort();
        currentTurn?.controller.abort();
        if (chatId) catalogConnections?.cancelChat(chatId);
        closed = true;
        session?.close();
        connections.forEach((connection) => connection.close());
        if (chatId)
          connectors.forEach((connector) =>
            connector.service?.cancelChat(chatId),
          );
      },
    };
  }

  resetWorkspace() {
    this.close();
    this.attachedPlaybooks.clear();
  }

  close(keepModelLogin = false) {
    this.cancelDocumentDrafts();
    this.claude.close?.();
    this.codex.close(keepModelLogin);
  }
}
