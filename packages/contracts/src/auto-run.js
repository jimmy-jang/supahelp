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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/;
const REQUEST_TYPES = [
  'question',
  'billing',
  'account-change',
  'access',
  'bug',
  'needs-info',
  'other',
];
const OUTCOME_KINDS = ['accepted', 'other', 'declined'];
const token = (value, pattern) => (matches(value, pattern) ? value : fail());

function checkedAction(input) {
  const value = only(input, ['connection', 'operation', 'draftVersion']);
  if (!Number.isSafeInteger(value.draftVersion) || value.draftVersion < 1)
    fail();
  return {
    connection: token(value.connection, /^[a-z0-9-]{1,60}$/),
    operation: token(value.operation, /^[A-Za-z0-9_.-]{1,120}$/),
    draftVersion: value.draftVersion,
  };
}

function checkedOption(input) {
  const value = only(input, [
    'id',
    'label',
    'reason',
    'risk',
    'recommended',
    'action',
    'reply',
  ]);
  const { risk, recommended, action, reply } = value;
  if (recommended !== undefined && recommended !== true) fail();
  return {
    id: token(value.id, /^[a-z0-9-]{1,40}$/),
    label: text(value.label, 80),
    reason: text(value.reason, 300),
    ...(risk === undefined ? {} : { risk: text(risk, 300) }),
    ...(recommended ? { recommended } : {}),
    ...(action === undefined ? {} : { action: checkedAction(action) }),
    ...(reply === undefined ? {} : { reply: text(reply, 4000) }),
  };
}

function checkedOutcome(input) {
  const value = only(input, ['kind', 'optionId', 'reason', 'at', 'hadToDig']);
  const { optionId, reason, hadToDig } = value;
  if (hadToDig !== undefined && hadToDig !== true) fail();
  return {
    kind: OUTCOME_KINDS.includes(value.kind) ? value.kind : fail(),
    ...(optionId === undefined
      ? {}
      : { optionId: token(optionId, /^[a-z0-9-]{1,40}$/) }),
    ...(reason === undefined ? {} : { reason: text(reason, 500) }),
    at:
      matches(value.at, ISO_DATE) && !Number.isNaN(Date.parse(value.at))
        ? value.at
        : fail(),
    ...(hadToDig ? { hadToDig } : {}),
  };
}

export function checkedDecision(input) {
  const value = only(input, [
    'id',
    'requestType',
    'conclusion',
    'rootCause',
    'confidence',
    'evidence',
    'notChecked',
    'options',
    'outcome',
  ]);
  const { rootCause, outcome } = value;
  const options = list(value.options, 4, checkedOption);
  if (
    options.length < 2 ||
    options.filter((option) => option.recommended).length !== 1 ||
    new Set(options.map((option) => option.id)).size !== options.length
  )
    fail();
  return {
    id: token(value.id, UUID),
    requestType: REQUEST_TYPES.includes(value.requestType)
      ? value.requestType
      : fail(),
    conclusion: text(value.conclusion, 500),
    ...(rootCause === undefined ? {} : { rootCause: text(rootCause, 500) }),
    confidence: ['high', 'medium', 'low'].includes(value.confidence)
      ? value.confidence
      : fail(),
    evidence: list(value.evidence, 10, (item) => text(item, 300)),
    notChecked: list(value.notChecked, 10, (item) => text(item, 300)),
    options,
    ...(outcome === undefined ? {} : { outcome: checkedOutcome(outcome) }),
  };
}

export function checkedHandoff(input) {
  const value = only(input, [
    'found',
    'notDone',
    'next',
    'draftReply',
    'stoppedReason',
    'stoppedDetail',
    'decision',
  ]);
  const { draftReply, stoppedReason, stoppedDetail, decision } = value;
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
    ...(decision === undefined ? {} : { decision: checkedDecision(decision) }),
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
