import {
  connectionUrl,
  type AuthEndpoints,
  type CatalogRecord,
} from '../connection-oauth.ts';
import {
  asQuery,
  operation,
  scope,
  string,
  type Operation,
} from './operations.ts';

export function configureSlack(record: CatalogRecord) {
  const v = record.values;
  const headers: Record<string, string> = {};
  let endpoints: AuthEndpoints | undefined;

  const base = 'https://slack.com/api';
  const channels = v.channels.split(',').map((x) => x.trim());
  v.channels = [...new Set(channels)].sort().join(',');
  if (!channels.length || channels.some((x) => !/^[CG][A-Z0-9]{5,30}$/.test(x)))
    throw Error('Enter allowed Slack channel IDs.');
  const channel = { type: 'string', enum: channels };
  // This is a build-time, operator-owned origin. Never take it from connection form data.
  const origin =
    typeof __SUPAHELP_OAUTH_CONFIG__ === 'undefined'
      ? process.env.SUPAHELP_SLACK_CALLBACK_ORIGIN
      : __SUPAHELP_OAUTH_CONFIG__.slackCallbackOrigin;
  let providerRedirectUri: string | undefined;
  if (origin && !v.clientId) {
    const relay = connectionUrl(origin);
    if (
      relay.port ||
      (origin !== relay.origin && origin !== relay.origin + '/')
    )
      throw Error('Configure a plain HTTPS origin for the Slack callback.');
    providerRedirectUri = relay.origin + '/oauth/slack/desktop-callback';
  }
  endpoints = {
    providerRedirectUri,
    authorize: 'https://slack.com/oauth/v2/authorize',
    token: 'https://slack.com/api/oauth.v2.access',
    scopes: '',
    extra: {
      // Channel and user metadata scopes support name lookups in chat and Autopilot.
      user_scope: scope(
        record,
        'channels:history,groups:history,channels:read,groups:read,users:read',
        'chat:write',
      ).replace(' ', ','),
    },
  };
  const ts = { type: 'string', pattern: '^\\d{10}(\\.\\d{1,6})?$' };
  const history = { channel, oldest: ts, latest: ts };
  const operations: Operation[] = [
    operation(
      'find_channel',
      'Find the exact name of a configured Slack channel, with or without #. Use this before drafting or posting to a named channel. Returns matching channel IDs and any configured IDs whose name could not be checked.',
      'GET',
      '/conversations.info',
      { name: { type: 'string', minLength: 1, maxLength: 81 } },
    ),
    operation(
      'read_channel',
      'Read recent messages in a selected channel, optionally only those after `oldest` or before `latest` (Slack ts)',
      'GET',
      '/conversations.history',
      history,
      {
        query: asQuery,
        inputSchema: {
          type: 'object',
          properties: history,
          required: ['channel'],
          additionalProperties: false,
        },
      },
    ),
    operation(
      'channel_info',
      'Read the name and type of a selected channel',
      'GET',
      '/conversations.info',
      { channel },
      { query: asQuery },
    ),
    operation(
      'user_info',
      'Read a Slack user by ID, such as the author of a message',
      'GET',
      '/users.info',
      { user: { type: 'string', pattern: '^[UW][A-Z0-9]{4,29}$' } },
      { query: asQuery },
    ),
    operation(
      'read_thread',
      'Read a thread in a selected channel',
      'GET',
      '/conversations.replies',
      { channel, ts: string },
      { query: asQuery },
    ),
    operation(
      'post_message',
      'Post the exact message in a selected channel',
      'POST',
      '/chat.postMessage',
      { channel, text: string },
    ),
  ];

  return { base, headers, operations, endpoints };
}
