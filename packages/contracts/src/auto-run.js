// Auto run request keys, settings and hand-offs. Pure validation only.
// The server refuses shared text holding one of these; the desktop replaces
// what its masking left before a team send. Not global: `test` keeps no state.
export const EMAIL_SHAPED = /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;
const SUBDOMAIN = /^[a-z0-9-]{1,63}$/;
const SLACK_ID = /^[A-Z0-9]{5,30}$/;
const SLACK_TS = /^\d{10}\.\d{6}$/;
const MAILBOX = /^[a-f0-9]{64}$/;
const MAIL_ID = /^[A-Za-z0-9_+=/-]{1,512}$/;
const STOP_REASONS = [
  'no-detail',
  'missing-tool',
  'time-limit',
  'provider-error',
  'closed',
  'stopped',
];

const fail = () => {
  throw Error('invalid-input');
};
const matches = (value, pattern) =>
  typeof value === 'string' && pattern.test(value);
const text = (value, max) =>
  typeof value === 'string' && value.length <= max ? value : fail();
const list = (value, max, item) =>
  Array.isArray(value) && value.length <= max
    ? Array.from(value, item)
    : fail();
// A plain object with no keys beyond the ones listed.
const only = (value, keys) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => keys.includes(key))
    ? value
    : fail();

export function parseRequestKey(key) {
  if (typeof key !== 'string') return;
  const [prefix, ...parts] = key.split(':');
  if (prefix === 'zd' && parts.length === 2) {
    const [subdomain, id] = parts;
    const ticketId = Number(id);
    if (
      SUBDOMAIN.test(subdomain) &&
      /^[1-9]\d*$/.test(id) &&
      Number.isSafeInteger(ticketId)
    )
      return { kind: 'zendesk', subdomain, ticketId };
  }
  if (prefix === 'sl' && parts.length === 3) {
    const [team, channel, ts] = parts;
    if (SLACK_ID.test(team) && SLACK_ID.test(channel) && SLACK_TS.test(ts))
      return { kind: 'slack', team, channel, ts };
  }
  if ((prefix === 'gmail' || prefix === 'outlook') && parts.length === 2) {
    const [mailbox, messageId] = parts;
    if (MAILBOX.test(mailbox) && MAIL_ID.test(messageId))
      return { kind: prefix, mailbox, messageId };
  }
}

export function formatRequestKey(request) {
  let key;
  switch (request?.kind) {
    case 'zendesk':
      key = `zd:${request.subdomain}:${request.ticketId}`;
      break;
    case 'slack':
      key = `sl:${request.team}:${request.channel}:${request.ts}`;
      break;
    case 'gmail':
    case 'outlook':
      if (
        !matches(request.mailbox, MAILBOX) ||
        !matches(request.messageId, MAIL_ID)
      )
        fail();
      key = `${request.kind}:${request.mailbox}:${request.messageId}`;
      break;
    default:
      fail();
  }
  return parseRequestKey(key) ? key : fail();
}

export function checkedHandoff(input) {
  const value = only(input, [
    'found',
    'notDone',
    'next',
    'draftReply',
    'stoppedReason',
    'stoppedDetail',
  ]);
  const { draftReply, stoppedReason, stoppedDetail } = value;
  const line = (item) => text(item, 500);
  return {
    found: list(value.found, 10, line),
    notDone: list(value.notDone, 10, line),
    next: text(value.next, 1000),
    ...(draftReply === undefined ? {} : { draftReply: text(draftReply, 4000) }),
    ...(stoppedReason === undefined
      ? {}
      : {
          stoppedReason: STOP_REASONS.includes(stoppedReason)
            ? stoppedReason
            : fail(),
        }),
    ...(stoppedDetail === undefined
      ? {}
      : { stoppedDetail: text(stoppedDetail, 500) }),
  };
}

function checkedSource(input) {
  if (input?.kind === 'zendesk-view') {
    const { kind, site, id, name } = only(input, [
      'kind',
      'site',
      'id',
      'name',
    ]);
    if (!Number.isSafeInteger(id) || id <= 0) fail();
    if (!matches(site, SUBDOMAIN)) fail();
    return { kind, site, id, name: text(name, 200) };
  }
  if (input?.kind === 'slack-channel') {
    const { kind, team, id, name } = only(input, [
      'kind',
      'team',
      'id',
      'name',
    ]);
    if (!matches(team, SLACK_ID) || !matches(id, SLACK_ID)) fail();
    return { kind, team, id, name: text(name, 200) };
  }
  if (input?.kind === 'gmail-label' || input?.kind === 'outlook-folder') {
    const { kind, mailbox, id, name, since } = only(input, [
      'kind',
      'mailbox',
      'id',
      'name',
      'since',
    ]);
    if (!matches(mailbox, MAILBOX) || !matches(id, MAIL_ID)) fail();
    if (
      since !== undefined &&
      (!Number.isSafeInteger(since) || since < 0 || since > 8640000000000000)
    )
      fail();
    return {
      kind,
      mailbox,
      id,
      name: text(name, 200),
      ...(since === undefined ? {} : { since }),
    };
  }
  return fail();
}

export function checkedAutoRunSettings(input) {
  const { model, sources, version } = only(input, [
    'model',
    'sources',
    'version',
  ]);
  const selection = only(model, ['provider', 'model']);
  if (
    !['claude', 'chatgpt'].includes(selection.provider) ||
    !matches(selection.model, /^[a-zA-Z0-9._-]{1,120}$/) ||
    !Number.isSafeInteger(version) ||
    version < 0
  )
    fail();
  return {
    model: { provider: selection.provider, model: selection.model },
    sources: list(sources, 20, checkedSource),
    version,
  };
}
