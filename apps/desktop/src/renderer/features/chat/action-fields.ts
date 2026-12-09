// Turns a connection action's raw tool name and JSON arguments into
// plain-language labels and values for the approval/receipt card.
import { formatDate, formatDateTime } from '../../app/formatDate.ts';

export type ActionField = {
  key: string;
  label: string;
  text?: string;
  long?: boolean;
  items?: string[];
  fields?: ActionField[];
};

const WORDS: Record<string, string> = { id: 'ID', url: 'URL', api: 'API' };

const words = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_.-]+/)
    .filter(Boolean);

// "create_google_doc" -> "Create Google Doc"
export const toolTitle = (tool: string) =>
  words(tool)
    .map((w) => WORDS[w.toLowerCase()] ?? w[0].toUpperCase() + w.slice(1))
    .join(' ');

// Per-tool wording where the generic label would mislead.
const LABELS: Record<string, Record<string, string>> = {
  create_google_doc: { name: 'Title', text: 'Content' },
  send_mail: { cc: 'Cc', bcc: 'Bcc', body: 'Message' },
  reply_to_mail: { body: 'Message', cc: 'Cc', bcc: 'Bcc' },
  send_message: { body: 'Message', cc: 'Cc', bcc: 'Bcc' },
};

// "file_id" -> "File ID"
const fieldLabel = (tool: string, key: string) =>
  LABELS[tool]?.[key] ??
  words(key)
    .map(
      (w, i) =>
        WORDS[w.toLowerCase()] ??
        (i ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1)),
    )
    .join(' ');

// Only these Stripe actions are known to send minor units. Another connector's
// "amount" may already be in whole units, even under the same tool name.
const MONEY: Record<string, string> = {
  refund_charge: 'amount',
  add_credit: 'amount',
  change_plan: 'new_price_amount',
};
// Stripe's decimal places, which differ from Intl's for some currencies.
const ZERO_DECIMAL =
  'BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF'.split(' ');
const THREE_DECIMAL = 'BHD JOD KWD OMR TND'.split(' ');

const money = (value: unknown, currency: unknown) => {
  if (!Number.isSafeInteger(value) || typeof currency !== 'string') return;
  const code = currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return;
  const digits = ZERO_DECIMAL.includes(code)
    ? 0
    : THREE_DECIMAL.includes(code)
      ? 3
      : 2;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: code,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format((value as number) / 10 ** digits);
};

const DATE_KEY = /date|time|_at$|[a-z]At$|^(start|end|due)$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

const date = (key: string, value: unknown) => {
  if (typeof value !== 'string' || !DATE_KEY.test(key)) return;
  if (!ISO_DATE.test(value) || Number.isNaN(Date.parse(value))) return;
  return value.includes('T') ? formatDateTime(value) : formatDate(value);
};

const MAX_DEPTH = 3;
const isPlain = (v: unknown): v is string | number | boolean =>
  ['string', 'number', 'boolean'].includes(typeof v);
const plain = (v: string | number | boolean) =>
  typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v);

function field(
  tool: string,
  key: string,
  value: unknown,
  depth: number,
  showEmpty = false,
): ActionField | undefined {
  const label = fieldLabel(tool, key);
  if (value == null || (value === '' && !showEmpty)) return undefined;
  if (isPlain(value)) {
    const text = date(key, value) ?? plain(value);
    const mailBody =
      key === 'body' &&
      ['send_mail', 'reply_to_mail', 'send_message'].includes(tool);
    return {
      key,
      label,
      text,
      long: mailBody || text.includes('\n') || text.length > 80,
    };
  }
  if (Array.isArray(value) && value.every(isPlain))
    return { key, label, items: value.map(plain) };
  if (depth >= MAX_DEPTH)
    return { key, label, text: JSON.stringify(value), long: true };
  const entries = Array.isArray(value)
    ? value.map((v, i) => [String(i + 1), v] as const)
    : Object.entries(value as Record<string, unknown>);
  const fields = entries.flatMap(
    ([k, v]) => field(tool, k, v, depth + 1) ?? [],
  );
  return fields.length ? { key, label, fields } : undefined;
}

export const actionFields = (
  tool: string,
  args: Record<string, unknown>,
  editable?: Record<string, string>,
  connection?: string,
) => {
  let entries = Object.entries(args);
  if (tool === 'send_mail' || tool === 'reply_to_mail') {
    const mail = { ...args, from: args.from ?? args.mailbox };
    entries = ['from', 'to', 'cc', 'bcc', 'subject', 'body'].map((key) => [
      key,
      (mail as Record<string, unknown>)[key],
    ]);
    if (args.messageId && !args.subject)
      entries.unshift(['messageId', args.messageId]);
  } else if (
    tool === 'send_message' &&
    args._review &&
    typeof args._review === 'object'
  ) {
    const review = args._review as Record<string, unknown>;
    const recipients = Array.isArray(review.recipients)
      ? review.recipients
      : [];
    const handles = (role: string) =>
      recipients.flatMap((recipient) =>
        typeof recipient?.handle === 'string' &&
        String(recipient.role).toLowerCase() === role
          ? [recipient.handle]
          : [],
      );
    const other = recipients.filter(
      (recipient) =>
        !['to', 'cc', 'bcc'].includes(String(recipient?.role).toLowerCase()),
    );
    entries = [
      ['to', handles('to')],
      ['cc', handles('cc')],
      ['bcc', handles('bcc')],
      ['recipients', other],
      ['subject', review.subject],
      ['body', review.body],
      ['draftId', args.draftId],
    ];
  }
  const fields = entries.flatMap(([key, value]) =>
    Array.isArray(value) && value.length === 0
      ? []
      : (field(tool, key, value, 1, editable && Object.hasOwn(editable, key)) ??
        []),
  );
  const amountKey = connection === 'stripe' ? MONEY[tool] : undefined;
  const amount = amountKey && money(args[amountKey], args.currency);
  if (!amount) return fields;
  return fields.map((f) =>
    f.key === amountKey
      ? { ...f, text: amount }
      : f.key === 'currency'
        ? { ...f, text: f.text?.toUpperCase() }
        : f,
  );
};
