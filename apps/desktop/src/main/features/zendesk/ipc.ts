import type { ZendeskDecision } from '../../../contracts/connections.ts';
import type { BrowserWindow, IpcMain } from 'electron';
import type { Reply } from '../../../contracts/chat';
import { isTrustedSender } from '../../ipc/trusted-sender.ts';
import { proposeZendeskReply } from '../chat/chat-work.ts';
import { ConnectionActionError } from '../connections/actions.ts';
import type { ChatService } from '../chat/service';
import type { ZendeskConnector } from './service';
import { zendeskSetup } from './validation.ts';

export function registerZendeskIpc(
  ipc: Pick<IpcMain, 'handle'>,
  getWindow: () => BrowserWindow | undefined,
  location: string,
  zendesk: ZendeskConnector,
  chats: ChatService,
  openExternal?: (url: string) => Promise<void>,
) {
  const handle = (
    channel: string,
    run: (input: unknown, guard?: () => void) => unknown,
  ) =>
    ipc.handle(
      channel,
      async (event, input, guard): Promise<Reply<unknown>> => {
        if (!isTrustedSender(event, getWindow()?.webContents, location))
          return { ok: false, error: 'This window cannot access connections.' };
        try {
          return { ok: true, value: await run(input, guard) };
        } catch {
          return {
            ok: false,
            error:
              'Zendesk could not complete this request. Check its connection and action status.',
          };
        }
      },
    );
  handle('zendesk:open-chat-evidence', (input, guard) => {
    const { chatId, ticketId } = (input ?? {}) as Record<string, unknown>;
    if (
      typeof chatId !== 'string' ||
      typeof ticketId !== 'number' ||
      !Number.isSafeInteger(ticketId) ||
      ticketId < 1
    )
      throw Error('Evidence unavailable.');
    const snapshot = zendesk.snapshot();
    const record = chats.readChatEvidence(chatId, ticketId, snapshot.site);
    guard?.();
    if (
      !openExternal ||
      !record ||
      snapshot.state !== 'connected' ||
      snapshot.site !== record.site ||
      !/^https:\/\/[a-z0-9-]+\.zendesk\.com$/.test(record.site)
    )
      throw Error('Evidence unavailable.');
    return openExternal(`${record.site}/agent/tickets/${record.ticketId}`);
  });
  handle('zendesk:status', () => zendesk.status());
  handle('zendesk:connect', (input, guard) => {
    const value = zendeskSetup(input);
    chats.refreshTools();
    return zendesk.connect(value, guard);
  });
  // The stored site and access; main checks they are this account's.
  handle('zendesk:reconnect', (_, guard) => {
    chats.refreshTools();
    return zendesk.reconnect(guard);
  });
  handle('zendesk:disconnect', async (_, guard) => {
    chats.refreshTools();
    await zendesk.disconnect(guard);
  });
  handle('chat:review-customer-reply', async (input, guard) => {
    const { chatId, version } = (input ?? {}) as Record<string, unknown>;
    if (
      typeof chatId !== 'string' ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(chatId) ||
      typeof version !== 'number' ||
      !Number.isSafeInteger(version)
    )
      throw Error('Invalid draft.');
    const draft = chats.readCustomerReply(chatId, version);
    const check = () => {
      guard?.();
      chats.readCustomerReply(chatId, version);
      if (zendesk.snapshot().site !== draft.site)
        throw Error('Connect the Zendesk workspace for this draft.');
    };
    check();
    zendesk.resumeChat(chatId);
    const agent = await zendesk.agent(
      chatId,
      undefined,
      check,
      undefined,
      () => draft.replyIndex,
    );
    if (!agent?.tools.some((tool) => tool.name === 'reply_to_ticket'))
      throw Error('Zendesk reply access is unavailable.');
    try {
      await proposeZendeskReply(agent, draft);
    } catch (error) {
      if (
        !(error instanceof ConnectionActionError) ||
        error.receipt.status !== 'cancelled'
      )
        throw error;
    }
  });
  handle('zendesk:decide', (input) => {
    const value = input as { id?: unknown; decision?: unknown } | null;
    if (
      !value ||
      typeof value.id !== 'string' ||
      value.id.length > 100 ||
      ![
        'approve',
        'deny',
        'checked',
        'reply-found',
        'reply-not-found',
      ].includes(String(value.decision))
    )
      throw Error('Invalid approval.');
    return zendesk.decide(value.id, value.decision as ZendeskDecision);
  });
}
