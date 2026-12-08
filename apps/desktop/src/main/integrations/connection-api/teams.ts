import { type AuthEndpoints, type CatalogRecord } from '../connection-oauth.ts';
import { id, operation, scope, string, type Operation } from './operations.ts';

export function configureTeams(record: CatalogRecord) {
  const v = record.values;
  const headers: Record<string, string> = {};
  let endpoints: AuthEndpoints | undefined;

  v.tenant ||= 'organizations';
  if (!/^[a-zA-Z0-9.-]{1,150}$/.test(v.tenant) || !v.teamId || !v.channelId)
    throw Error('Select your tenant, team and channel.');
  const base = 'https://graph.microsoft.com/v1.0';
  endpoints = {
    authorize: `https://login.microsoftonline.com/${v.tenant}/oauth2/v2.0/authorize`,
    token: `https://login.microsoftonline.com/${v.tenant}/oauth2/v2.0/token`,
    scopes: scope(
      record,
      'offline_access User.Read ChannelMessage.Read.All Channel.ReadBasic.All',
      'ChannelMessage.Send',
    ),
  };
  const channelPath = `/teams/${encodeURIComponent(v.teamId)}/channels/${encodeURIComponent(v.channelId)}`;
  const path = `${channelPath}/messages`;
  const operations: Operation[] = [
    operation(
      'channel_info',
      'Get the name and ID of the one configured Teams channel. Check it before preparing a post.',
      'GET',
      channelPath,
    ),
    operation(
      'read_channel',
      'Read messages in the selected Teams channel',
      'GET',
      path,
    ),
    operation(
      'read_thread',
      'Read replies to a channel message',
      'GET',
      `${path}/{id}/replies`,
      id,
    ),
    operation(
      'post_message',
      'Post to the configured channel. Pass the channel name supplied by the user or the confirmed configured channel ID.',
      'POST',
      path,
      { text: string, channel: string },
      {
        inputSchema: {
          type: 'object',
          properties: { text: string, channel: string },
          required: ['text'],
          additionalProperties: false,
        },
        body: (a) => ({ body: { contentType: 'text', content: a.text } }),
      },
    ),
  ];

  return { base, headers, operations, endpoints };
}
