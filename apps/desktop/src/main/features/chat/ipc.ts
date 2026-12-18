import type { BrowserWindow, IpcMain } from 'electron';
import type { Decision } from '../../../contracts/auto-run';
import type { Reply, SendMessage } from '../../../contracts/chat';
import type { TitleEdit } from '../../../contracts/titles';
import type { ClaudeCode } from '../../integrations/claude-code';
import { isTrustedSender } from '../../ipc/trusted-sender.ts';
import type { ChatResources } from '../../platform/chat-resources';
import { isClaudeModel } from '../../platform/claude-settings.ts';
import { isModelSelection, isProvider } from '../../platform/model-settings.ts';
import {
  ConnectionActionError,
  verifiedWrites,
} from '../connections/actions.ts';
import type { ChatModels } from './models';
import type { ChatService } from './service';
import { publicChatError } from './service.ts';
import { providerApiKey } from './validation.ts';

export function registerChatIpc({
  ipcMain,
  getWindow,
  location,
  provider,
  chats,
  chooseExecutable,
  openInstall,
  models,
  openExternal,
  resources,
  choosePaths,
  removalBlocked,
  assertSupportIntake,
  requestContext,
  visibleChats,
  sent,
  decided,
}: {
  ipcMain: Pick<IpcMain, 'handle'>;
  getWindow: () => BrowserWindow | undefined;
  location: string;
  provider: ClaudeCode;
  chats: ChatService;
  chooseExecutable: (
    provider?: 'claude' | 'chatgpt',
  ) => Promise<string | undefined>;
  openInstall: (provider?: 'claude' | 'chatgpt') => Promise<void>;
  models: ChatModels;
  resources: ChatResources;
  choosePaths: (kind: 'project' | 'files') => Promise<string[]>;
  openExternal: (url: string) => Promise<void>;
  assertSupportIntake?: (input: unknown) => Promise<void>;
  requestContext?: (chatId: string) => Promise<string | undefined>;
  visibleChats?: () => ReturnType<ChatService['snapshot']>;
  removalBlocked?: (chatId: string) => boolean;
  /** A person sent a message; background runs do not pass through here. */
  sent?: (chatId: string) => void;
  /** A person answered a decision; the case keeps the outcome. */
  decided?: (chatId: string, decision: Decision) => Promise<void>;
}) {
  const handle = (
    name: string,
    run: (input: unknown, guard: () => void) => unknown,
  ) => {
    ipcMain.handle(
      name,
      async (event, input, guard = () => {}): Promise<Reply<unknown>> => {
        if (!isTrustedSender(event, getWindow()?.webContents, location))
          return { ok: false, error: 'This window cannot access chat.' };
        try {
          return {
            ok: true,
            value: await run(
              input && typeof input === 'object' && 'input' in input
                ? input.input
                : input,
              guard,
            ),
          };
        } catch (error) {
          return { ok: false, error: publicChatError(error) };
        }
      },
    );
  };
  handle('claude:status', () => provider.status());
  handle('models:settings', () => models.settings());
  handle('models:connect', (id) => {
    if (!isProvider(id)) throw Error('invalid-model');
    chats.refreshTools();
    return models.connect(id, openExternal);
  });
  handle('models:api-key', async (input) => {
    const { provider: id, key } = providerApiKey(input);
    chats.refreshTools();
    await models.setApiKey(id, key);
  });
  handle('models:disconnect', async (id) => {
    if (!isProvider(id)) throw Error('invalid-model');
    chats.refreshTools();
    await models.disconnect(id);
  });
  handle('models:choose', async (id, guard) => {
    if (!isProvider(id)) throw Error('invalid-model');
    const executable = await chooseExecutable(id);
    guard();
    if (executable) {
      chats.refreshTools();
      await models.chooseExecutable(id, executable);
    }
  });
  handle('models:install', (id) => {
    if (!isProvider(id)) throw Error('invalid-model');
    return openInstall(id);
  });
  handle('models:select', (selection, guard) => {
    if (!isModelSelection(selection)) throw Error('invalid-model');
    return models.select(selection, guard);
  });
  handle('claude:sign-in', () => provider.signIn());
  handle('claude:install', () => openInstall());
  handle('claude:choose', async (_input, guard) => {
    const executable = await chooseExecutable();
    guard();
    return executable ? provider.configure({ executable }) : provider.status();
  });
  handle('claude:model', (model) => {
    if (!isClaudeModel(model)) throw Error('invalid-message');
    return provider.configure({ model });
  });
  handle('chat:list', () => visibleChats?.() ?? chats.snapshot());
  handle('chat:remove', (value) => {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'chatId,context'
    )
      throw Error('unknown-chat');
    const { chatId } = value as { chatId: unknown };
    if (typeof chatId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(chatId))
      throw Error('unknown-chat');
    if (removalBlocked?.(chatId)) throw Error('remove-actions');
    chats.remove(chatId);
    models.attachPlaybooks(chatId, []);
  });
  handle('chat:rename', (value) => {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).sort().join(',') !==
        'chatId,context,expectedTitle,title'
    )
      throw Error('invalid-title');
    const args = value as TitleEdit & { chatId: string };
    if (
      typeof args.chatId !== 'string' ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(args.chatId) ||
      typeof args.expectedTitle !== 'string' ||
      args.expectedTitle.length > 120
    )
      throw Error('invalid-title');
    return chats.rename(args.chatId, args.title, args.expectedTitle);
  });
  handle('chat:projects', (_input, guard) => resources.list(guard));
  handle('chat:choose-project', async (_input, guard) => {
    const paths = await choosePaths('project');
    guard();
    return paths[0] ? resources.connect(paths[0], guard) : undefined;
  });
  handle('chat:discard-attachments', (ids) => {
    if (
      !Array.isArray(ids) ||
      ids.length > 5 ||
      ids.some((id) => typeof id !== 'string')
    )
      throw Error('invalid-attachment');
    resources.consume(ids);
  });
  handle('chat:attachments', async (_input, guard) => {
    const paths = await choosePaths('files');
    guard();
    return resources.attach(paths, guard);
  });
  handle('chat:send', async (input, guard) => {
    if (!input || typeof input !== 'object') throw Error('invalid-message');
    const message = input as SendMessage;
    const files = resources.resolve(message.attachments ?? []);
    if (message.options?.project !== undefined) {
      if (typeof message.options.project !== 'string')
        throw Error('invalid-project');
      await resources.validateProject(message.options.project);
    }
    if (message.supportIntake !== undefined) {
      if (!assertSupportIntake) throw Error('support-intake-unavailable');
      await assertSupportIntake(message.supportIntake);
    }
    const request =
      requestContext && message.chatId && chats.requestForChat(message.chatId)
        ? await requestContext(message.chatId)
        : undefined;
    guard();
    const id = chats.send(message, files, false, request);
    resources.consume(message.attachments ?? []);
    sent?.(id);
    return id;
  });
  const draftRef = (input: unknown) => {
    const { chatId, version } = (input ?? {}) as Record<string, unknown>;
    if (
      typeof chatId !== 'string' ||
      typeof version !== 'number' ||
      !Number.isSafeInteger(version)
    )
      throw Error('invalid-message');
    return { chatId, version };
  };
  handle('chat:edit-connector-draft', async (input, guard) => {
    const { chatId, version } = draftRef(input);
    const { changes } = input as { changes?: Record<string, unknown> };
    if (!changes || typeof changes !== 'object' || Array.isArray(changes))
      throw Error('invalid-message');
    const teams =
      typeof changes.team === 'string'
        ? await models.connectorDraftTeams(
            chatId,
            () => chats.readConnectorDraft(chatId, version),
            guard,
          )
        : [];
    guard();
    chats.editConnectorDraft(
      chatId,
      version,
      changes,
      teams.map((team) => team.value),
    );
  });
  handle('chat:connector-draft-teams', (input, guard) => {
    const { chatId, version } = draftRef(input);
    return models.connectorDraftTeams(
      chatId,
      () => chats.readConnectorDraft(chatId, version),
      guard,
    );
  });
  handle('chat:review-connector-draft', async (input, guard) => {
    const { chatId, version } = draftRef(input);
    try {
      await models.reviewConnectorDraft(
        chatId,
        () => chats.readConnectorDraft(chatId, version),
        guard,
      );
    } catch (error) {
      if (
        !(error instanceof ConnectionActionError) ||
        error.receipt.status !== 'cancelled'
      )
        throw error;
    }
  });
  // Every approved write that its provider verified carries the chat on,
  // whichever card approved it. A running reply sees the result itself.
  // ponytail: receipt IDs kept for the app's lifetime; tiny, one per write.
  const continued = new Set<string>();
  verifiedWrites.listener = (chatId, receipt) => {
    if (continued.has(receipt.id)) return;
    continued.add(receipt.id);
    if (
      receipt.operation !== 'reply_to_ticket' &&
      chats.activeReplyIndex(chatId) !== undefined
    ) {
      chats.requireVerification(chatId);
      return;
    }
    const decision = chats.decision(chatId);
    const outcome = decision?.outcome;
    const option =
      outcome && outcome.kind !== 'declined'
        ? decision.options.find((item) => item.id === outcome.optionId)
        : undefined;
    // Name the decision only for the write its chosen option prepared.
    const chosen =
      decision && option?.action?.operation === receipt.operation
        ? ` Decision: ${decision.conclusion} Chosen: ${option.label} (${option.reason}).`
        : '';
    const next =
      receipt.operation === 'reply_to_ticket'
        ? 'record on the case that the customer reply was sent, then propose Ready to confirm or say what is still open.'
        : 'record the result on the case, draft the customer reply with the real result, and propose Ready to confirm.';
    try {
      chats.send(
        {
          chatId,
          text: `Approved ${receipt.operation} verified (receipt ${receipt.id}).${chosen} Continue: ${next}`,
        },
        [],
        receipt.operation === 'reply_to_ticket' ? true : 'verify',
      );
    } catch {
      // A running reply or a full chat: the receipt card shows the result.
      return;
    }
    sent?.(chatId);
  };
  // Exactly these keys, with a chat ID and a decision ID.
  const decisionInput = (input: unknown, keys: string[]) => {
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).sort().join(',') !==
        ['chatId', 'decisionId', ...keys].sort().join(',')
    )
      throw Error('invalid-message');
    const value = input as Record<string, unknown>;
    if (
      typeof value.chatId !== 'string' ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(value.chatId) ||
      typeof value.decisionId !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(value.decisionId)
    )
      throw Error('invalid-message');
    return value as { chatId: string; decisionId: string } & Record<
      string,
      unknown
    >;
  };
  handle('chat:decision-confirm', async (input, guard) => {
    const { chatId, decisionId, optionId } = decisionInput(input, ['optionId']);
    if (typeof optionId !== 'string' || !/^[a-z0-9-]{1,40}$/.test(optionId))
      throw Error('invalid-message');
    const recommended = chats
      .decision(chatId)
      ?.options.find((item) => item.id === optionId)?.recommended;
    const decision = chats.decide(chatId, decisionId, {
      kind: recommended ? 'accepted' : 'other',
      optionId,
    });
    chats.takeBack(chatId);
    const option = decision.options.find((item) => item.id === optionId)!;
    const action = option.action;
    // The next session sees only text history, so both turns name the decision.
    if (!action) {
      chats.carryOut(
        chatId,
        [
          'Carry out the option the person chose on the decision card.',
          `Chosen: ${option.label} (${option.reason})`,
          `Decision: ${decision.conclusion}`,
          ...(option.reply ? [`Reply: ${option.reply.slice(0, 2000)}`] : []),
          'Do every read and draft this option needs now. Save each outgoing write (a message to a team, an internal note, a change in another system) with save_connector_draft, and update the customer reply with save_zendesk_reply. A person approves each on its card: do not send anything. If the connected tools cannot carry out this option, say exactly what is missing and what you can do instead. Never reply with only an acknowledgement.',
        ].join('\n'),
      );
      sent?.(chatId);
      await decided?.(chatId, decision);
      return;
    }
    // The case records the outcome only once the approval opens; a review
    // refused before that leaves the decision unanswered.
    let opened = false;
    let recorded: Promise<void> | undefined;
    const record = () => {
      if (opened) return recorded;
      opened = true;
      return (recorded = decided?.(chatId, decision));
    };
    try {
      // Nothing awaits between the checks and here: the approval reads the
      // reviewed draft before a person can send or edit.
      await models.reviewConnectorDraft(
        chatId,
        () => chats.readConnectorDraft(chatId, action.draftVersion),
        guard,
        () => void record(),
        decisionId,
      );
    } catch (error) {
      if (opened) await recorded;
      else chats.undecide(chatId, decisionId);
      throw error;
    }
    await record();
    // A verified write continues through verifiedWrites.listener.
  });
  handle('chat:decision-decline', async (input) => {
    const { chatId, decisionId, reason } = decisionInput(input, ['reason']);
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 500)
      throw Error('invalid-message');
    const decision = chats.decide(chatId, decisionId, {
      kind: 'declined',
      reason,
    });
    chats.takeBack(chatId);
    // Supa re-plans from the reason in a turn the chat does not show.
    try {
      chats.send(
        {
          chatId,
          text: [
            'The person declined the proposed decision.',
            `Reason: ${reason}`,
            `Decision: ${decision.conclusion}`,
            'Take the reason into account and work out what to do instead: read what you need, then call propose_decision with new options, or ask one question if only the person can answer. Do not send anything.',
          ].join('\n'),
        },
        [],
        'decision',
      );
      sent?.(chatId);
    } catch {
      // A full chat: the decline is still recorded on the case.
    }
    await decided?.(chatId, decision);
  });
  handle('chat:decision-dig', async (input) => {
    const { chatId, decisionId } = decisionInput(input, []);
    await decided?.(chatId, chats.markDug(chatId, decisionId));
  });
  handle('chat:edit-customer-reply', (input) => {
    const { chatId, version, body } = (input ?? {}) as Record<string, unknown>;
    if (
      typeof chatId !== 'string' ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(chatId) ||
      typeof version !== 'number' ||
      !Number.isSafeInteger(version) ||
      typeof body !== 'string' ||
      !body.trim() ||
      body.length > 12000
    )
      throw Error('invalid-message');
    chats.editCustomerReply(chatId, version, body);
  });
  handle('chat:stop', (id) => {
    if (typeof id !== 'string' || id.length > 100) throw Error('unknown-chat');
    chats.stop(id);
  });
  handle('chat:fileApproval', (input) => {
    const { chatId, requestId, approved } = (input ?? {}) as Record<
      string,
      unknown
    >;
    if (
      typeof chatId !== 'string' ||
      chatId.length > 100 ||
      typeof requestId !== 'string' ||
      requestId.length > 100 ||
      typeof approved !== 'boolean'
    )
      throw Error('approval-ended');
    chats.answerFileApproval(chatId, requestId, approved);
  });
}
