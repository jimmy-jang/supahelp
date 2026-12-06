import type {
  Decision,
  DecisionOption,
  DecisionOutcome,
  RequestType,
} from '@supahelp/contracts/auto-run';

/** The recommended option first, then the rest in the order Supa gave them. */
export const orderedOptions = (d: Pick<Decision, 'options'>) => [
  ...d.options.filter((o) => o.recommended),
  ...d.options.filter((o) => !o.recommended),
];

export const confirmLabel = (o: DecisionOption, operationLabel?: string) =>
  o.action
    ? `Review ${operationLabel ?? 'action'}`
    : o.reply
      ? 'Use this reply'
      : 'Go with this';

export const outcomeText = (o: DecisionOutcome, option?: DecisionOption) =>
  o.kind === 'declined'
    ? `Declined: ${o.reason ?? ''}`
    : `${o.kind === 'accepted' ? 'Confirmed' : 'Chose'}: ${option?.label ?? ''}`;

export const REQUEST_TYPE: Record<RequestType, string> = {
  question: 'Question',
  billing: 'Billing',
  'account-change': 'Account change',
  access: 'Access',
  bug: 'Bug',
  'needs-info': 'Needs info',
  other: 'Other',
};
