export const CASE_STATUS_LABELS = Object.freeze({
  new: 'New',
  inv: 'In progress',
  wcust: 'Waiting on customer',
  weng: 'Waiting on engineering',
  fix: 'Fix in progress',
  verify: 'Verifying fix',
  ready: 'Ready to resolve',
  done: 'Resolved',
  run: 'Running',
  appr: 'Needs approval',
  unk: 'Outcome unknown',
  fail: 'Failed',
  queued: 'Queued',
  running: 'Investigating',
  resume: 'Resume required',
  handoff: 'Handed off',
  dismissed: 'Dismissed',
});

export const MANUAL_CASE_STATUSES = Object.freeze([
  'new',
  'inv',
  'wcust',
  'weng',
  'fix',
  'verify',
  'ready',
]);

export function isManualCaseStatus(status) {
  return MANUAL_CASE_STATUSES.includes(status);
}

export function customerEmailKey(value) {
  const email = value?.trim();
  if (email && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return email.toLowerCase();
}

export function customerUsernameKey({ username, usernameScope }) {
  if (!username || !usernameScope) return;
  const scope = usernameScope
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\s*\/\s*/g, '/');
  return JSON.stringify([scope, username.normalize('NFC')]);
}

export function checkedCustomerSelection(value) {
  const invalid = () => {
    throw Error('invalid-customer');
  };
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === 'customerId') {
    if (
      typeof value.customerId !== 'string' ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(value.customerId)
    )
      invalid();
    return { customerId: value.customerId };
  }
  if (
    keys.some(
      (key) =>
        !['name', 'reference', 'email', 'username', 'usernameScope'].includes(
          key,
        ),
    )
  )
    invalid();
  const field = (text, max = 120) => {
    if (text === undefined) return;
    if (
      typeof text !== 'string' ||
      /[\u0000-\u001f\u007f]/u.test(text) ||
      text.trim().length > max
    )
      invalid();
    return text.trim() || undefined;
  };
  const name = field(value.name);
  const reference = field(value.reference);
  const email = field(value.email, 254);
  const handle = field(value.username);
  const username = handle?.replace(/^@/, '');
  const usernameScope = field(value.usernameScope);
  if (
    !name ||
    (email && !customerEmailKey(email)) ||
    !!handle !== !!usernameScope ||
    (handle && (!username || /[\s@]/u.test(username)))
  )
    invalid();
  return {
    name,
    ...(reference ? { reference } : {}),
    ...(email ? { email } : {}),
    ...(username && usernameScope ? { username, usernameScope } : {}),
  };
}
