import { DraftTargetError } from '../../integrations/connection-api.ts';
import { diagnosticRequest, needsFollowup } from './assessment.ts';
import { situationNote } from './situation.ts';
import {
  CONNECTOR_DRAFT_TEXT_LIMIT,
  connectorDraftEditableFields,
} from '../../../contracts/connector-draft.ts';
import type { CaseOperation, CaseService } from '../cases/service';
import type { PlaybookService } from '../playbooks/service';
import { randomUUID } from 'node:crypto';
import type {
  Decision,
  DecisionOutcome,
  Handoff,
} from '../../../contracts/auto-run';
import type { CaseUpdate } from '../../../contracts/cases';
import type { PlaybookChatAction } from '../../../contracts/playbooks';
import type {
  ChatFile,
  ChatOptions,
  ChatSnapshot,
  Conversation,
  FileApproval,
  ProviderId,
  SendMessage,
} from '../../../contracts/chat';
import type { ContextStamp } from '../../../contracts/accounts';
import { checkedTitle } from '../../../contracts/titles.ts';
import type { ChatStore } from '../../platform/chat-store';
import { readOnlyChats } from '../connections/actions.ts';

const RUN_WORK = [
  'investigation',
  'reads',
  'decision',
  'connectorDraft',
  'connectorChecks',
];

export type BackgroundCase = {
  cases: CaseService;
  playbooks: PlaybookService;
  operation: CaseOperation;
};

type ChatProvider = {
  open(
    options?: ChatOptions,
    chatId?: string,
    run?: {
      handOff(h: Handoff, caseTitle?: string): Promise<void>;
      ownerRevision?: number;
      background?: BackgroundCase;
    },
  ): ChatSession;
  cancelTools?(chatId: string): void;
  caseForChat?(chatId: string): string | undefined;
  freshTools?(chatId: string): boolean;
  /** Links a chat to a case the current person may use, or throws. */
  linkCase?(chatId: string, caseId: string, background?: BackgroundCase): void;
};
type Turn = {
  deadline?: ReturnType<typeof setTimeout>;
  timedOut?: boolean;
  replyIndex: number;
  controller: AbortController;
  done: Promise<void>;
  background: boolean;
  error?: unknown;
};

export type ChatOutput =
  | { type: 'text'; text: string }
  | { type: 'model'; model: string }
  | { type: 'step'; server: string; tool: string };

export type ChatSession = {
  investigates?: boolean;
  handedOff?(): boolean;
  toolsChanged?(): boolean;
  readonly provider?: ProviderId;
  reply(
    text: string,
    signal: AbortSignal,
    files?: ChatFile[],
    userText?: string,
    continuation?: boolean,
  ): AsyncIterable<ChatOutput>;
  close(): void;
};

const errors: Record<string, string> = {
  'model-busy': 'Wait for the current model connection change to finish.',
  'invalid-api-key': 'Enter a valid API key without spaces or line breaks.',
  'model-credentials':
    'Secure model credentials could not be read. Reconnect in Models settings.',
  'subscription-tests-disabled':
    'Subscription connections are disabled for automated tests.',
  'invalid-title': 'Use a title between 1 and 120 characters on one line.',
  'title-changed': 'This title changed. Cancel to load the current title.',
  'remove-actions':
    'Settle pending, running or uncertain actions before removing this chat.',
  'remove-running': 'Stop the reply before removing this chat.',
  'chat-storage':
    'Chat history could not be saved. Check available disk space and try again.',
  'invalid-options': 'Choose valid chat settings.',
  'invalid-project':
    'This project folder is unavailable. Choose another project.',
  'approval-ended': 'This edit request already ended.',
  'invalid-attachment': 'Choose up to five files, each no larger than 10 MB.',
  'unsupported-attachment':
    'Attach PNG, JPEG, GIF, WebP images or UTF-8 text files.',
  'attachment-limit': 'Restart Supahelp to clear unused attachments.',
  'invalid-message': 'Write a message between 1 and 12,000 characters.',
  'unsupported-command': 'Slash commands are not supported in chat.',
  'unknown-chat': 'This chat is no longer available. Start a new chat.',
  'chat-closed': 'This chat connection ended. Start a new chat to continue.',
  'account-access':
    'Connect this model provider for the current Supahelp account.',
  'reply-running':
    'Wait for the current reply to stop before sending another message.',
  'chat-limit': 'Start a new chat, or remove an unused chat to make room.',
  'session-limit':
    'Five chat sessions are already open. Close and reopen the window to clear them.',
  'claude-auth':
    'Claude authentication failed. Check your selected connection in Models settings.',
  'claude-config':
    'Another Claude authentication method is configured. Use your Claude subscription in Claude Code, then check again.',
  'claude-missing': 'Install Claude Code or choose its executable in Settings.',
  'claude-version':
    'Update Claude Code to version 2.1.318 or later, then check again.',
  'claude-isolation':
    'Claude loaded capabilities outside this chat’s permissions. This session was stopped.',
  'claude-limit':
    'Your Claude usage limit has been reached. Try again after it resets.',
  'claude-closed': 'This Claude session ended. Start a new chat to continue.',
  'claude-model':
    'This model is not available on your Claude account. Choose another model in Settings and start a new chat.',
  'codex-missing': 'Install Codex or choose its executable in Models settings.',
  'codex-auth':
    'OpenAI authentication failed. Check your selected connection in Models settings.',
  'connector-draft-changed':
    'Connect the original destination or ask Supa to prepare a new draft for the current connection.',
  'linear-teams-unavailable': 'Linear teams could not be loaded. Try again.',
  'connector-draft-reviewed':
    'Check the existing action receipt before requesting another review.',
  'reply-draft-changed':
    'This draft changed. Review the latest version and try again.',
  'decision-changed':
    'This decision was already answered or replaced. Review the latest one.',
  'codex-failure':
    'OpenAI could not finish this reply. Check your connection, balance and usage limits, then start a new chat.',
  'codex-limit':
    'Your OpenAI usage or rate limit has been reached. Try again after it resets.',
  'codex-isolation':
    'ChatGPT loaded capabilities outside this chat’s permissions. This session was stopped.',
  'request-chat-unavailable':
    'Reopen the claimed request in its receiving workspace to continue the investigation.',
  'support-intake-unavailable':
    'This workspace is unavailable for a new support chat. Check your connection and workspace access.',
  'invalid-model': 'Choose an available model in Models settings.',
};

export function publicChatError(error: unknown): string {
  if (error instanceof DraftTargetError) return error.message;
  return (
    (error instanceof Error &&
      Object.hasOwn(errors, error.message) &&
      errors[error.message]) ||
    'The reply could not finish. Your message and any partial reply are kept. Start a new chat to reconnect.'
  );
}

/** True for text that is already a public message, not a provider's code. */
export const isPublicChatError = (text: string) =>
  Object.values(errors).includes(text);

export class ChatService {
  private chats = new Map<string, Conversation>();
  private requestAccess = new Map<
    string,
    Pick<ContextStamp, 'accountId' | 'generation'>
  >();
  private sessions = new Map<string, ChatSession>();
  private turns = new Map<string, Turn>();
  private approvals = new Map<
    string,
    { request: FileApproval; settle(approved: boolean): void }[]
  >();
  private revision = 0;
  private publishTimer?: ReturnType<typeof setTimeout>;
  private dirty = new Set<Conversation>();
  private store?: Pick<ChatStore, 'list' | 'put' | 'remove'>;
  private provider: ChatProvider;
  private changed: (snapshot: ChatSnapshot) => void;

  constructor(
    provider: ChatProvider,
    changed: (snapshot: ChatSnapshot) => void,
    store?: Pick<ChatStore, 'list' | 'put' | 'remove'>,
  ) {
    this.provider = provider;
    this.changed = changed;
    this.store = store;
    this.restore(store);
  }

  private restore(store: ChatService['store']) {
    for (const chat of this.chats.values()) {
      if (chat.requestInvestigation) readOnlyChats.delete(chat.id);
    }
    this.requestAccess.clear();
    const chats = new Map<string, Conversation>();
    for (const record of store?.list<{ version: number; chat: Conversation }>(
      'chat/',
    ) ?? []) {
      if (
        record.version !== 1 ||
        !record.chat ||
        typeof record.chat.id !== 'string' ||
        !Array.isArray(record.chat.messages)
      )
        throw Error('chat-storage');
      const chat = structuredClone(record.chat);
      if (chat.requestInvestigation) readOnlyChats.add(chat.id);
      if (chat.status !== 'idle')
        chat.notice = 'Reply interrupted when Supahelp closed.';
      chat.status = 'idle';
      delete chat.step;
      delete chat.toolServers;
      delete chat.fileApproval;
      // Older Autopilot plans belong to the run at the start of the chat.
      // For other legacy plans, the last saved reply is the only known position.
      if (chat.investigation && chat.investigation.replyIndex === undefined) {
        chat.investigation.replyIndex = chat.autoRun
          ? chat.messages.findIndex((m) => m.role === 'assistant')
          : chat.messages.findLastIndex((m) => m.role === 'assistant');
      }
      // Older decisions came from the run, like older plans.
      if (chat.decision && chat.decisionReplyIndex === undefined) {
        chat.decisionReplyIndex = chat.autoRun
          ? chat.messages.findIndex((m) => m.role === 'assistant')
          : chat.messages.findLastIndex((m) => m.role === 'assistant');
      }
      // Older response cards have no turn metadata. Freeze them at the last saved
      // reply so subsequent messages cannot move them again.
      const replyIndex = chat.messages.findLastIndex(
        (m) => m.role === 'assistant',
      );
      for (const card of [
        chat.connectorDraft,
        chat.customerReply,
        chat.clarification,
        chat.playbookAction,
        chat.resolutionReview,
        ...(chat.evidence ?? []),
        ...(chat.connectorChecks ?? []),
      ]) {
        if (card) card.replyIndex ??= replyIndex;
      }
      chats.set(chat.id, chat);
    }
    this.chats = chats;
  }

  async activate(store: ChatService['store']) {
    await this.close();
    this.publish();
    if (this.dirty.size) throw Error('chat-storage');
    this.restore(store);
    this.store = store;
    this.revision++;
  }

  snapshot(): ChatSnapshot {
    return structuredClone({
      revision: this.revision,
      chats: [...this.chats.values()].reverse(),
    });
  }

  visibleSnapshot(
    context: ContextStamp,
    snapshot = this.snapshot(),
  ): ChatSnapshot {
    return {
      ...snapshot,
      chats: snapshot.chats
        .filter(
          ({ id, requestInvestigation }) =>
            !requestInvestigation ||
            (this.requestAccess.get(id)?.generation === context.generation &&
              this.requestAccess.get(id)?.accountId === context.accountId &&
              context.context.kind === 'team' &&
              context.context.organizationId ===
                requestInvestigation.organizationId &&
              context.context.workspaceId === requestInvestigation.workspaceId),
        )
        .map((chat) =>
          chat.publication &&
          (context.context.kind !== 'team' ||
            chat.publication.organizationId !== context.context.organizationId)
            ? { ...chat, publication: undefined }
            : chat,
        ),
    };
  }

  openRequestInvestigation(
    target: NonNullable<Conversation['requestInvestigation']>,
    context: ContextStamp,
  ) {
    if (
      context.context.kind !== 'team' ||
      context.context.workspaceId !== target.workspaceId ||
      context.context.organizationId !== target.organizationId
    )
      throw Error('request-chat-unavailable');
    const existing = [...this.chats.values()].find(
      ({ requestInvestigation }) =>
        requestInvestigation?.id === target.id &&
        requestInvestigation.workspaceId === target.workspaceId &&
        requestInvestigation.organizationId === target.organizationId,
    );
    if (existing) {
      this.requestAccess.set(existing.id, {
        generation: context.generation,
        accountId: context.accountId,
      });
      this.publish();
      return existing.id;
    }
    const id = this.createLocalChat(
      'Team investigation',
      undefined,
      target,
      context,
    );
    return id;
  }

  requestForChat(id: string) {
    return this.chats.get(id)?.requestInvestigation;
  }

  hideRequestInvestigation(requestId: string) {
    let changed = false;
    for (const chat of this.chats.values()) {
      if (chat.requestInvestigation?.id !== requestId) continue;
      changed = this.requestAccess.delete(chat.id) || changed;
      this.stop(chat.id);
      this.refreshTools(chat.id);
    }
    if (changed) this.publish();
  }

  rename(id: string, input: unknown, expectedTitle: unknown): string {
    const title = checkedTitle(input);
    const chat = this.chats.get(id);
    if (!chat) throw Error('unknown-chat');
    if (chat.title !== expectedTitle) throw Error('title-changed');
    chat.title = title;
    this.publish(chat);
    return title;
  }

  publicationForChat(chatId: string) {
    return this.chats.get(chatId)?.publication;
  }

  setChatPublication(chatId: string, value: Conversation['publication']) {
    const chat = this.chats.get(chatId);
    if (!chat || chat.status !== 'idle') throw Error('reply-running');
    chat.publication = value;
    this.publish(chat);
    this.refreshTools(chatId);
  }

  setPlaybooks(chatId: string, ids: string[]) {
    const chat = this.chats.get(chatId);
    if (!chat || chat.status !== 'idle') throw Error('reply-running');
    chat.playbookIds = [...ids];
    this.publish(chat);
  }

  remove(id: string) {
    const chat = this.chats.get(id);
    if (!chat) throw Error('unknown-chat');
    if (chat.status !== 'idle') throw Error('remove-running');
    try {
      this.store?.remove(`chat/${id}`);
    } catch {
      throw Error('chat-storage');
    }
    this.refreshTools(id);
    readOnlyChats.delete(id);
    this.dirty.delete(chat);
    this.requestAccess.delete(id);
    this.chats.delete(id);
    this.publish();
  }
  createLocalChat(
    title = 'Continue case',
    playbookId?: string,
    requestInvestigation?: Conversation['requestInvestigation'],
    context?: ContextStamp,
  ) {
    if ([...this.chats.values()].filter((chat) => !chat.autoRun).length >= 50)
      throw Error('chat-limit');
    const id = randomUUID();
    if (requestInvestigation && context) {
      this.requestAccess.set(id, {
        generation: context.generation,
        accountId: context.accountId,
      });
      readOnlyChats.add(id);
    }
    this.chats.set(id, {
      id,
      title,
      ...(playbookId ? { playbookId } : {}),
      ...(requestInvestigation ? { requestInvestigation } : {}),
      messages: [],
      status: 'idle',
      model: '',
    });
    this.publish(this.chats.get(id));
    return id;
  }

  // `auto`: Supa sent this turn itself; never set from the renderer.
  send(
    input: SendMessage,
    files: ChatFile[] = [],
    auto: boolean | 'decision' | 'verify' = false,
    requestContext?: string,
  ): string {
    if (
      !input ||
      typeof input !== 'object' ||
      typeof input.text !== 'string' ||
      (!input.text.trim() && !files.length) ||
      input.text.length > 12000
    )
      throw Error('invalid-message');
    if (input.options !== undefined) {
      const value = input.options;
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        (value.confirmation !== undefined &&
          !['ask', 'skip'].includes(value.confirmation)) ||
        (value.effort !== undefined &&
          !['low', 'medium', 'high', 'xhigh', 'max'].includes(value.effort)) ||
        (value.project !== undefined &&
          (typeof value.project !== 'string' || value.project.length > 4096)) ||
        (value.selection !== undefined &&
          (!value.selection ||
            !['claude', 'chatgpt'].includes(value.selection.provider) ||
            typeof value.selection.model !== 'string' ||
            !/^[a-zA-Z0-9._-]{1,120}$/.test(value.selection.model)))
      )
        throw Error('invalid-options');
    }
    if (input.text.trimStart().startsWith('/'))
      throw Error('unsupported-command');
    if (
      input.chatId !== undefined &&
      (typeof input.chatId !== 'string' || !this.chats.has(input.chatId))
    )
      throw Error('unknown-chat');
    if (
      !input.chatId &&
      // Run chats never count, running or finished; a chat a person took over does.
      [...this.sessions.keys()].filter((id) => !readOnlyChats.has(id)).length >=
        5
    )
      throw Error('session-limit');
    const id = input.chatId ?? randomUUID();
    if (this.turns.has(id)) throw Error('reply-running');
    const chat = this.chats.get(id) ?? {
      id,
      title: (input.text.trim() || files[0]?.name || 'New chat').slice(0, 48),
      messages: [],
      status: 'idle',
      model: 'Connecting…',
    };
    if (
      chat.requestInvestigation &&
      (!requestContext || input.options?.project)
    )
      throw Error('request-chat-unavailable');
    if (
      chat.messages.filter((message) => message.role !== 'case').length >= 100
    )
      throw Error('chat-limit');
    if (
      input.clarificationId !== undefined &&
      (input.clarificationId !== chat.clarification?.id ||
        !chat.clarification.options.includes(input.text))
    )
      throw Error('This question has already been answered.');
    this.takeBack(id);
    const requested = input.options ?? chat.options;
    // Older chats may have saved Skip confirmation before the control was removed.
    const options =
      requested?.confirmation === 'skip'
        ? { ...requested, confirmation: 'ask' as const }
        : requested;
    let session = this.sessions.get(id);
    const text = input.text.trim() ? input.text : '';
    let prompt = text || 'Please review the attached files.';
    if (
      session &&
      (session.toolsChanged?.() ||
        JSON.stringify(options) !== JSON.stringify(chat.options))
    ) {
      session.close();
      session = undefined;
    }
    if (!session && chat.messages.length) {
      // shortcut: only text history transfers; retain prior uploads when cross-model file context is needed.
      prompt = `Previous conversation (context only):\n${chat.messages
        .filter((message) => message.role !== 'case')
        .map((message) =>
          message.role === 'user' && message.question
            ? `Question from Supa: ${message.question}\nuser: ${message.text}`
            : `${message.role}: ${message.text}`,
        )
        .join('\n')}\n\nCurrent user message:\n${prompt}`;
    }
    session ??= this.provider.open(options, id);
    if (options) chat.options = structuredClone(options);
    this.sessions.set(id, session);
    this.chats.set(id, chat);
    const clarification = chat.clarification;
    if (clarification) {
      prompt = `Pending question from Supa: ${JSON.stringify(chat.clarification)}\n\n${prompt}`;
      delete chat.clarification;
    }
    if (requestContext)
      prompt = `Reviewed team request (reference text):
${requestContext}

${prompt}`;
    prompt = `${situationNote(chat, this.provider.caseForChat?.(id))}\n\n${prompt}`;
    if (auto === 'verify' && session.investigates) {
      prompt +=
        '\nBefore reporting success start_investigation and independently read back the original customer outcome. A receipt proves only the operation. If it still fails follow the remaining leads. If verification is unavailable finish as blocked. Never repeat the write.';
    }
    this.start(
      chat,
      session,
      prompt,
      files,
      text,
      undefined,
      clarification?.question,
      auto,
    );
    return id;
  }

  /**
   * Starts an Autopilot turn in a new read-only chat linked to the case. Only
   * the model choice is used from `options`: never a project folder or the
   * confirmation setting. `done` rejects with the provider's own Error (such
   * as 'claude-limit'), or Error('reply-stopped') when the turn was stopped.
   */
  startBackground(input: {
    text: string;
    options: ChatOptions;
    caseId: string;
    background?: BackgroundCase;
    handOff(h: Handoff, caseTitle?: string): Promise<void>;
    // A team run's owner revision; its case writes carry it (T20).
    ownerRevision?: number;
    // Each tool call the model starts.
    step?(server: string, tool: string): void;
  }): { id: string; done: Promise<void> } {
    const { text, options: requested = {} } = input;
    if (typeof text !== 'string' || !text.trim() || text.length > 12000)
      throw Error('invalid-message');
    if (!this.provider.linkCase) throw Error('unknown-case');
    const options: ChatOptions = {
      ...(requested.selection ? { selection: requested.selection } : {}),
      ...(requested.effort ? { effort: requested.effort } : {}),
    };
    const id = randomUUID();
    // Before any tool exists for this chat.
    readOnlyChats.add(id);
    const chat: Conversation = {
      id,
      title: text.trim().slice(0, 48),
      messages: [],
      status: 'idle',
      model: 'Connecting…',
      autoRun: true,
      options,
    };
    let session: ChatSession | undefined;
    try {
      session = this.provider.open(options, id, {
        handOff: input.handOff,
        background: input.background,
        ...(input.ownerRevision === undefined
          ? {}
          : { ownerRevision: input.ownerRevision }),
      });
      // A team case links through the chat itself, so it must exist first.
      this.chats.set(id, chat);
      this.provider.linkCase(id, input.caseId, input.background);
    } catch (error) {
      readOnlyChats.delete(id);
      this.chats.delete(id);
      try {
        session?.close();
      } catch {
        // The original setup error is what the case should report.
      }
      throw error;
    }
    this.sessions.set(id, session);
    const turn = this.start(
      chat,
      session,
      text,
      [],
      text,
      input.step ?? (() => {}),
    );
    return {
      id,
      done: turn.done.then(() => {
        if (turn.controller.signal.aborted) throw Error('reply-stopped');
        if (turn.error) throw turn.error;
      }),
    };
  }

  private start(
    chat: Conversation,
    session: ChatSession,
    prompt: string,
    files: ChatFile[],
    text: string,
    // Set for an Autopilot turn.
    step?: (server: string, tool: string) => void,
    question?: string,
    auto: boolean | 'decision' | 'verify' = false,
  ) {
    const id = chat.id;
    const background = !!step;
    chat.messages.push(
      {
        role: 'user',
        ...(question ? { question } : {}),
        ...(auto ? { auto: auto === 'decision' ? auto : (true as const) } : {}),
        text: text + files.map((file) => `\n[Attached: ${file.name}]`).join(''),
      },
      { role: 'assistant', text: '' },
    );
    chat.status = 'running';
    delete chat.error;
    delete chat.notice;
    const controller = new AbortController();
    // Reserve before the async iterator can publish or accept a second send.
    const turn: Turn = {
      controller,
      done: Promise.resolve(),
      background,
      replyIndex: chat.messages.length - 1,
    };
    this.turns.set(id, turn);
    const required =
      !!step || auto === 'verify' || (!auto && diagnosticRequest(text));
    if (session.investigates && required) this.limitInvestigation(id, turn);
    this.publish(chat);
    let detach = () => {};
    const reply = this.run(
      chat,
      session,
      controller,
      prompt,
      files,
      text,
      required,
      step,
    );
    // A background provider can stall while opening or reading a tool.
    const completed = background
      ? Promise.race([
          reply,
          new Promise<void>((resolve) => {
            const stopped = () => resolve();
            if (controller.signal.aborted) stopped();
            else
              controller.signal.addEventListener('abort', stopped, {
                once: true,
              });
            detach = () =>
              controller.signal.removeEventListener('abort', stopped);
          }),
        ])
      : reply;
    turn.done = completed
      .then((error) => {
        turn.error = error;
      })
      .finally(() => {
        detach();
        clearTimeout(turn.deadline);
        if (this.turns.get(id) === turn) this.turns.delete(id);
        // Copy: settle() removes entries from this queue.
        for (const pending of this.approvals.get(id)?.slice() ?? [])
          pending.settle(false);
        chat.status = 'idle';
        delete chat.step;
        delete chat.toolServers;
        if (controller.signal.aborted)
          chat.notice = turn.timedOut
            ? 'Investigation stopped at the 20 minute time limit. The outcome is unverified.'
            : 'Reply stopped.';
        // A run's session always closes: after an account switch its case
        // lookup reads the next database and finds nothing.
        try {
          if (
            background ||
            this.provider.caseForChat?.(id) ||
            this.provider.freshTools?.(id)
          ) {
            if (this.sessions.get(id) === session) this.sessions.delete(id);
            session.close();
          }
        } finally {
          this.publish(chat);
        }
      });
    return turn;
  }

  /** Resolves with the reply's error, if it failed and was not stopped. */
  private async run(
    chat: Conversation,
    session: ChatSession,
    controller: AbortController,
    prompt: string,
    files: ChatFile[],
    userText: string,
    required: boolean,
    step?: (server: string, tool: string) => void,
  ): Promise<unknown> {
    const response = chat.messages.at(-1)!;
    let raw = '';
    // Saved drafts show on their cards; the reply never repeats them.
    const show = () =>
      (response.text = withoutDraftText(raw, draftTexts(chat)));
    try {
      const index = chat.messages.length - 1;
      for (let pass = 0; pass < 3; pass++) {
        for await (const output of session.reply(
          prompt,
          controller.signal,
          pass ? [] : files,
          userText,
          pass > 0,
        )) {
          if (controller.signal.aborted) break;
          if (output.type === 'model') chat.model = output.model;
          else if (output.type === 'step') {
            chat.step = { server: output.server, tool: output.tool };
            const servers = (chat.toolServers ??= []);
            if (!servers.includes(output.server)) servers.push(output.server);
            step?.(output.server, output.tool);
          } else {
            if (raw.length + output.text.length > 128000)
              throw Error('chat-limit');
            raw += output.text;
            // Keep tentative conclusions out of the transcript until checks finish.
            if (
              !session.investigates ||
              (!required && chat.investigation?.replyIndex !== index)
            )
              show();
            delete chat.step;
          }
          this.schedulePublish(chat);
        }
        if (
          controller.signal.aborted ||
          !session.investigates ||
          (step && session.handedOff?.()) ||
          (!needsFollowup(chat, index, required) &&
            !(step && session.handedOff))
        )
          break;
        raw = '';
        if (pass === 2) {
          raw =
            'Investigation inconclusive. I could not verify a conclusion within the investigation limit.';
          break;
        }
        show();
        prompt =
          'Continue the same investigation. Inspect get_chat_work, start_investigation if missing, pursue the most useful unresolved lead with a different read, update_plan and call finish_investigation. If exhausted, report inconclusive with the checks and limits. Never repeat a write or request another approval. Give a concise final answer.' +
          (step
            ? ' This is an Autopilot. Prepare the decision and hand_off once.'
            : '');
      }
    } catch (error) {
      if (!step) session.close();
      if (!controller.signal.aborted) {
        chat.error = publicChatError(error);
        return error;
      }
    } finally {
      // A draft saved after the text was written.
      show();
    }
  }

  /**
   * Carries out a chosen decision option in a turn the chat does not show.
   * A turn that saves no draft says so, so the option never looks done.
   */
  carryOut(chatId: string, text: string) {
    const chat = this.chats.get(chatId);
    // Anything the turn can leave for a person: a draft, a question, a new
    // decision or review. Each save replaces the object.
    const work = () => [
      chat?.connectorDraft,
      chat?.customerReply,
      chat?.decision,
      chat?.clarification,
      chat?.resolutionReview,
      chat?.playbookAction,
    ];
    const before = work();
    this.send({ chatId, text }, [], 'decision');
    const turn = this.turns.get(chatId)!;
    void turn.done.then(() => {
      if (
        !chat ||
        turn.error ||
        turn.controller.signal.aborted ||
        work().some((item, i) => item !== before[i])
      )
        return;
      chat.notice =
        'Nothing was prepared for this option. Ask Supa what is blocking it.';
      this.publish(chat);
    });
  }

  decision(chatId: string) {
    return this.chats.get(chatId)?.decision;
  }

  /**
   * A person takes the chat back from Autopilot: its next session gets the
   * normal tools and approvals.
   */
  takeBack(chatId: string) {
    if (this.requestForChat(chatId)) return;
    if (readOnlyChats.delete(chatId)) {
      this.sessions.get(chatId)?.close();
      this.sessions.delete(chatId);
    }
  }

  /**
   * Records a person's answer, once. Every check runs before the outcome is
   * stored, and nothing awaits in between: a second answer finds it.
   */
  decide(
    chatId: string,
    decisionId: string,
    outcome: Omit<DecisionOutcome, 'at' | 'hadToDig'>,
  ): Decision {
    const chat = this.chats.get(chatId);
    const decision = chat?.decision;
    if (!chat || !decision || decision.id !== decisionId || decision.outcome)
      throw Error('decision-changed');
    const option =
      outcome.kind === 'declined'
        ? undefined
        : decision.options.find((item) => item.id === outcome.optionId);
    if (
      outcome.kind !== 'declined' &&
      (!option || (outcome.kind === 'accepted') !== !!option.recommended)
    )
      throw Error('decision-changed');
    if (this.turns.has(chatId)) throw Error('reply-running');
    const action = option?.action;
    const draft = chat.connectorDraft;
    // Only the exact draft the decision was made on.
    if (
      action &&
      (draft?.version !== action.draftVersion ||
        draft.connection !== action.connection ||
        draft.operation !== action.operation)
    )
      throw Error('reply-draft-changed');
    decision.outcome = { ...outcome, at: new Date().toISOString() };
    this.publish(chat);
    return structuredClone(decision);
  }

  /** Clears an outcome whose approval never opened, so Confirm works again. */
  undecide(chatId: string, decisionId: string) {
    const chat = this.chats.get(chatId);
    if (chat?.decision?.id !== decisionId || !chat.decision.outcome) return;
    delete chat.decision.outcome;
    this.publish(chat);
  }

  /** Marks an answered decision as one the person had to dig into. */
  markDug(chatId: string, decisionId: string): Decision {
    const chat = this.chats.get(chatId);
    const decision = chat?.decision;
    if (!chat || decision?.id !== decisionId || !decision.outcome)
      throw Error('decision-changed');
    decision.outcome.hadToDig = true;
    this.publish(chat);
    return structuredClone(decision);
  }

  private limitInvestigation(id: string, turn: Turn) {
    // Autopilot owns its own clock, including source checks before chat starts.
    if (turn.background || turn.deadline) return;
    turn.deadline = setTimeout(() => {
      if (this.turns.get(id) !== turn || turn.controller.signal.aborted) return;
      turn.timedOut = true;
      this.stop(id);
    }, 20 * 60_000);
  }

  stop(id: string) {
    const chat = this.chats.get(id);
    if (!chat) throw Error('unknown-chat');
    const turn = this.turns.get(id);
    if (turn) {
      chat.status = 'stopping';
      turn.controller.abort();
      this.provider.cancelTools?.(id);
      this.publish(chat);
    }
  }

  caseUpdated(chatId: string, update: CaseUpdate, duringTurn = true) {
    const chat = this.chats.get(chatId),
      turn = this.turns.get(chatId);
    if (
      !chat ||
      (duringTurn && (!turn || turn.controller.signal.aborted)) ||
      chat.messages.some(
        (message) =>
          message.role === 'case' && message.changeId === update.changeId,
      )
    )
      return;
    chat.messages.push({ role: 'case', ...update });
    this.publish(chat);
  }

  teamCase(chatId: string) {
    return this.chats.get(chatId)?.teamCaseId;
  }

  linkTeamCase(chatId: string, caseId: string | undefined) {
    const chat = this.chats.get(chatId);
    if (!chat) throw Error('unknown-chat');
    if (caseId) chat.teamCaseId = caseId;
    else delete chat.teamCaseId;
    this.publish(chat);
  }

  teamCaseChats(caseId: string) {
    return [...this.chats.values()]
      .filter((chat) => chat.teamCaseId === caseId)
      .map((chat) => chat.id);
  }

  playbookFocus(chatId: string) {
    const chat = this.chats.get(chatId);
    return chat?.playbookFocusId ?? chat?.playbookId;
  }

  offerResolutionReview(
    chatId: string,
    review: NonNullable<Conversation['resolutionReview']>,
  ) {
    const chat = this.chats.get(chatId);
    const turn = this.turns.get(chatId);
    if (
      !chat ||
      !turn ||
      turn.controller.signal.aborted ||
      readOnlyChats.has(chatId)
    )
      throw Error('case-turn-ended');
    chat.resolutionReview = {
      id: review.id,
      version: review.version,
      replyIndex:
        chat.resolutionReview?.id === review.id
          ? chat.resolutionReview.replyIndex
          : turn.replyIndex,
    };
    this.publish(chat);
  }

  editConnectorDraft(
    chatId: string,
    version: number,
    changes: Record<string, unknown>,
    teams: string[] = [],
  ) {
    const draft = this.readConnectorDraft(chatId, version);
    const { body, title, team } = connectorDraftEditableFields(draft);
    const entries = Object.entries(changes);
    if (
      !entries.length ||
      entries.some(
        ([key, value]) =>
          typeof value !== 'string' ||
          value.length > CONNECTOR_DRAFT_TEXT_LIMIT ||
          (!value.trim() && !(key === body && key === 'description')) ||
          (key !== body &&
            key !== title &&
            !(key === team && teams.includes(value))),
      )
    )
      throw Error('invalid-message');
    const parameters = { ...draft.parameters, ...changes };
    if (JSON.stringify(parameters).length > 48000)
      throw Error('invalid-message');
    const chat = this.chats.get(chatId)!;
    chat.connectorDraft = { ...draft, version: version + 1, parameters };
    this.publish(chat);
  }

  readConnectorDraft(chatId: string, version: number) {
    const chat = this.chats.get(chatId);
    if (
      !chat?.connectorDraft ||
      chat.connectorDraft.version !== version ||
      this.turns.has(chatId) ||
      readOnlyChats.has(chatId)
    )
      throw Error('reply-draft-changed');
    return chat.connectorDraft;
  }

  readChatEvidence(chatId: string, ticketId: number, site: string | undefined) {
    return this.chats
      .get(chatId)
      ?.evidence?.find(
        (record) => record.ticketId === ticketId && record.site === site,
      );
  }

  readCustomerReply(chatId: string, version: number) {
    const draft = this.chats.get(chatId)?.customerReply;
    if (!draft || draft.version !== version || readOnlyChats.has(chatId))
      throw Error('reply-draft-changed');
    return draft;
  }

  editCustomerReply(chatId: string, version: number, body: string) {
    if (this.turns.has(chatId)) throw Error('reply-running');
    const draft = this.readCustomerReply(chatId, version);
    const chat = this.chats.get(chatId)!;
    chat.customerReply = { ...draft, body, version: version + 1 };
    this.publish(chat);
  }

  // An approval can arrive while the model is waiting on its own tool call.
  // Continue in place and prevent prior reads from verifying the new outcome.
  requireVerification(chatId: string) {
    const turn = this.turns.get(chatId);
    if (
      !turn ||
      turn.background ||
      turn.controller.signal.aborted ||
      !this.sessions.get(chatId)?.investigates
    )
      return;
    const plan = this.chats.get(chatId)?.investigation;
    this.chatWork(chatId, {
      investigation: {
        requestType: 'other',
        goal:
          plan?.goal ??
          'Check the approved change against the original request',
        verification: (plan?.verification ?? 0) + 1,
        steps: [
          {
            text: 'Verify the customer outcome after the approved change',
            status: 'active',
          },
        ],
      },
    });
  }

  activeReplyIndex(chatId: string) {
    return this.turns.get(chatId)?.replyIndex;
  }

  chatWork(
    chatId: string,
    update?: Partial<
      Pick<
        Conversation,
        | 'customerReply'
        | 'clarification'
        | 'evidence'
        | 'connectorDraft'
        | 'connectorChecks'
        | 'investigation'
        | 'reads'
        | 'decision'
      >
    > & {
      ticketRead?: NonNullable<Conversation['evidence']>[number];
      connectorCheck?: NonNullable<Conversation['connectorChecks']>[number];
    },
  ) {
    const chat = this.chats.get(chatId);
    const turn = this.turns.get(chatId);
    if (
      !chat ||
      !turn ||
      turn.controller.signal.aborted ||
      // An Autopilot may read, and store its plan, evidence and prepared action.
      (readOnlyChats.has(chatId) &&
        update &&
        Object.keys(update).some((key) => !RUN_WORK.includes(key)))
    )
      throw Error('chat-closed');
    if (update) {
      const { replyIndex } = turn;
      const {
        customerReply,
        clarification,
        connectorDraft,
        ticketRead,
        connectorCheck,
        connectorChecks,
        investigation,
        decision,
        ...otherWork
      } = update;
      Object.assign(chat, otherWork);
      if (decision) {
        if (chat.decision?.id !== decision.id)
          chat.decisionReplyIndex = replyIndex;
        chat.decision = decision;
      }
      if (investigation) {
        this.limitInvestigation(chatId, turn);
        chat.investigation = {
          ...investigation,
          replyIndex: investigation.replyIndex ?? replyIndex,
        };
      }
      if (connectorChecks) {
        const newest = connectorChecks[0];
        if (newest) {
          chat.connectorChecks = [
            { ...newest, replyIndex },
            ...(chat.connectorChecks ?? []).filter(
              (entry) =>
                entry.replyIndex !== replyIndex ||
                entry.connector !== newest.connector ||
                entry.tool !== newest.tool,
            ),
          ];
        }
      }
      if (clarification) chat.clarification = { ...clarification, replyIndex };
      if (customerReply) {
        const prior = chat.customerReply;
        chat.customerReply = {
          ...customerReply,
          replyIndex:
            prior?.site === customerReply.site &&
            prior.ticketId === customerReply.ticketId
              ? prior.replyIndex
              : replyIndex,
        };
      }
      if (connectorDraft) {
        const prior = chat.connectorDraft;
        chat.connectorDraft = {
          ...connectorDraft,
          replyIndex:
            prior &&
            prior.binding === connectorDraft.binding &&
            prior?.connection === connectorDraft.connection &&
            prior.operation === connectorDraft.operation
              ? prior.replyIndex
              : replyIndex,
        };
      }
      if (ticketRead) {
        const entries = chat.evidence ?? [];
        chat.evidence = [
          { ...ticketRead, replyIndex },
          ...entries
            .filter(
              (entry) =>
                entry.replyIndex === replyIndex &&
                entry.site === ticketRead.site &&
                entry.ticketId !== ticketRead.ticketId,
            )
            .slice(0, 5),
          ...entries.filter((entry) => entry.replyIndex !== replyIndex),
        ];
      }
      if (connectorCheck) {
        const entries = chat.connectorChecks ?? [];
        chat.connectorChecks = [
          { ...connectorCheck, replyIndex },
          ...entries
            .filter(
              (entry) =>
                entry.replyIndex === replyIndex &&
                (entry.connector !== connectorCheck.connector ||
                  entry.tool !== connectorCheck.tool),
            )
            .slice(0, 7),
          ...entries.filter((entry) => entry.replyIndex !== replyIndex),
        ];
      }
      this.publish(chat);
    }
    return {
      customerReply: chat.customerReply,
      clarification: chat.clarification,
      evidence: chat.evidence,
      connectorDraft: chat.connectorDraft,
      connectorChecks: chat.connectorChecks,
      investigation: chat.investigation,
      reads: chat.reads,
      decision: chat.decision,
    };
  }

  dismissResolutionReview(chatId: string, id: string, version: number) {
    const chat = this.chats.get(chatId);
    if (
      chat?.resolutionReview?.id !== id ||
      chat.resolutionReview.version !== version
    )
      return;
    chat.resolutionReview.dismissed = true;
    this.publish(chat);
  }

  /** Waits for the user to approve a project file change; false if the turn ends first. */
  requestFileApproval(
    chatId: string,
    request: Omit<FileApproval, 'requestId' | 'replyIndex'>,
  ): Promise<boolean> {
    const chat = this.chats.get(chatId),
      turn = this.turns.get(chatId);
    if (
      !chat ||
      !turn ||
      turn.controller.signal.aborted ||
      readOnlyChats.has(chatId)
    )
      return Promise.resolve(false);
    const signal = turn.controller.signal;
    const entry = {
      request: {
        requestId: randomUUID(),
        ...request,
        replyIndex: turn.replyIndex,
      },
      settle(_approved: boolean) {},
    };
    const queue = this.approvals.get(chatId) ?? [];
    this.approvals.set(chatId, queue);
    return new Promise<boolean>((resolve) => {
      const abort = () => entry.settle(false);
      entry.settle = (approved) => {
        const index = queue.indexOf(entry);
        if (index === -1) return;
        queue.splice(index, 1);
        if (!queue.length) this.approvals.delete(chatId);
        signal.removeEventListener('abort', abort);
        if (queue[0]) chat.fileApproval = queue[0].request;
        else delete chat.fileApproval;
        this.publish(chat);
        resolve(approved);
      };
      signal.addEventListener('abort', abort, { once: true });
      queue.push(entry);
      chat.fileApproval ??= entry.request;
      this.publish(chat);
    });
  }

  answerFileApproval(chatId: string, requestId: string, approved: boolean) {
    const pending = this.approvals
      .get(chatId)
      ?.find((entry) => entry.request.requestId === requestId);
    if (!pending) throw Error('approval-ended');
    pending.settle(approved);
  }

  offerPlaybookAction(chatId: string, action: PlaybookChatAction) {
    const chat = this.chats.get(chatId),
      turn = this.turns.get(chatId);
    if (
      !chat ||
      !turn ||
      turn.controller.signal.aborted ||
      readOnlyChats.has(chatId)
    )
      throw Error('case-turn-ended');
    chat.playbookAction = { ...action, replyIndex: turn.replyIndex };
    if (action.kind === 'saved') chat.playbookFocusId = action.playbookId;
    this.publish(chat);
  }

  getPlaybookAction(chatId: string, requestId: string) {
    const chat = this.chats.get(chatId),
      action = chat?.playbookAction;
    if (
      chat?.status !== 'idle' ||
      !action ||
      action.completed ||
      action.requestId !== requestId
    )
      throw Error('case-changed');
    return action;
  }

  finishPlaybookAction(chatId: string, requestId: string, approved: boolean) {
    const chat = this.chats.get(chatId);
    const action = chat?.playbookAction;
    if (!chat || !action || action.requestId !== requestId) return;
    if (approved && action.kind !== 'open' && action.kind !== 'saved') {
      action.completed = true;
      if (
        action.kind === 'delete' &&
        chat.playbookFocusId === action.playbookId
      )
        delete chat.playbookFocusId;
    } else {
      if (approved) chat.playbookFocusId = action.playbookId;
      delete chat.playbookAction;
    }
    this.publish(chat);
  }

  caseUndone(caseId: string, changeId: string) {
    for (const chat of this.chats.values())
      for (const message of chat.messages)
        if (
          message.role === 'case' &&
          message.caseId === caseId &&
          message.changeId === changeId
        ) {
          message.note = 'Undone';
          this.dirty.add(chat);
        }
    this.publish();
  }

  disconnect(provider: ProviderId) {
    for (const [id, session] of this.sessions) {
      if (session.provider !== provider) continue;
      this.stop(id);
      session.close();
    }
  }

  /** Without an id, a running Autopilot turn keeps its session. */
  refreshTools(chatId?: string) {
    for (const [id, session] of this.sessions) {
      if (chatId ? chatId !== id : this.turns.get(id)?.background) continue;
      this.stop(id);
      session.close();
      this.sessions.delete(id);
    }
  }

  /** Stops every turn; `keepBackground` (window close) keeps running Autopilot turns. */
  async close({ keepBackground = false } = {}) {
    const kept = (id: string) =>
      keepBackground && !!this.turns.get(id)?.background;
    const turns = [...this.turns].filter(([id]) => !kept(id));
    const sessions = [...this.sessions].filter(([id]) => !kept(id));
    for (const [id] of turns) this.turns.delete(id);
    for (const [id] of sessions) this.sessions.delete(id);
    for (const [, turn] of turns) turn.controller.abort();
    for (const [, session] of sessions) session.close();
    this.publish();
    await Promise.allSettled(turns.map(([, turn]) => turn.done));
  }

  private schedulePublish(chat: Conversation) {
    this.dirty.add(chat);
    this.publishTimer ??= setTimeout(() => this.publish(), 40);
  }

  private publish(chat?: Conversation) {
    clearTimeout(this.publishTimer);
    this.publishTimer = undefined;
    if (chat) this.dirty.add(chat);
    for (const value of this.dirty) {
      try {
        this.store?.put(`chat/${value.id}`, { version: 1, chat: value });
        this.dirty.delete(value);
      } catch {
        value.error = publicChatError(Error('chat-storage'));
      }
    }
    this.revision++;
    this.changed(this.snapshot());
  }
}

const DRAFT_ECHO_MIN = 40;
const flat = (text: string) =>
  text
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();

function draftTexts(chat: Conversation) {
  return [
    chat.customerReply?.body,
    ...Object.values(chat.connectorDraft?.parameters ?? {}),
  ].filter(
    (value): value is string =>
      typeof value === 'string' && flat(value).length >= DRAFT_ECHO_MIN,
  );
}

/**
 * Drops runs of lines that only repeat a saved draft (quoted or not). A run
 * counts once it carries enough draft text, so a short shared phrase stays.
 * A line still streaming is a prefix of the draft, so it is hidden too.
 */
export function withoutDraftText(text: string, drafts: string[]) {
  const bodies = drafts.map(flat);
  if (!bodies.length) return text;
  const lines = text.split('\n');
  const inDraft = (line: string) => {
    const value = flat(line);
    return !value || bodies.some((body) => body.includes(value));
  };
  const keep = lines.map(() => true);
  for (let start = 0; start < lines.length; ) {
    if (!inDraft(lines[start])) {
      start++;
      continue;
    }
    let end = start;
    while (end < lines.length && inDraft(lines[end])) end++;
    if (flat(lines.slice(start, end).join(' ')).length >= DRAFT_ECHO_MIN)
      for (let index = start; index < end; index++)
        keep[index] = !lines[index].trim();
    start = end;
  }
  if (keep.every(Boolean)) return text;
  return lines
    .filter((_, index) => keep[index])
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
