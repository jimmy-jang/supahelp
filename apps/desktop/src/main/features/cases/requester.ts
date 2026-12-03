import type { RequestRef } from '@supahelp/contracts/auto-run';
import type { Connections } from '../connections/service';
import type { ZendeskConnector } from '../zendesk/service';

export async function lookupRequester(
  request: RequestRef,
  signal: AbortSignal,
  zendesk: Pick<ZendeskConnector, 'requester'>,
  connections: Pick<
    Connections,
    'readForIntake' | 'slackSource' | 'mailSender'
  >,
) {
  if (request.kind === 'zendesk')
    return zendesk.requester(request.subdomain, request.ticketId, signal);

  if (request.kind === 'gmail' || request.kind === 'outlook') {
    const name = await connections.mailSender(
      request.kind,
      request.mailbox,
      request.messageId,
      signal,
    );
    return name ? { name } : undefined;
  }

  if (request.kind !== 'slack') return;

  const read = async (tool: string, args: Record<string, string>) => {
    signal.throwIfAborted();
    const source = connections.slackSource();
    if (
      source?.team !== request.team ||
      !source.channels.includes(request.channel)
    )
      return;
    const result = await connections.readForIntake(
      'slack',
      tool,
      args,
      signal,
      request.team,
    );
    const part = result.content.find((part) => part.type === 'text');
    if (!result.isError && part?.type === 'text') return JSON.parse(part.text);
  };
  const thread = await read('read_thread', {
    channel: request.channel,
    ts: request.ts,
  });
  if (!Array.isArray(thread?.messages)) return;
  const messages: ({ ts?: string; user?: string } | null)[] = thread.messages;
  const user = messages.find((message) => message?.ts === request.ts)?.user;
  if (typeof user !== 'string' || !/^[UW][A-Z0-9]{4,29}$/.test(user)) return;
  const profile = (await read('user_info', { user }))?.user;
  if (profile?.id !== user) return;
  const name = [
    profile.profile?.display_name,
    profile.real_name,
    profile.name,
  ].find((value) => typeof value === 'string' && value.trim());
  return typeof name === 'string' ? { name } : undefined;
}
