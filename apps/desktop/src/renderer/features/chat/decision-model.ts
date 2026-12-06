import type {
  Decision,
  DecisionOption,
  DecisionOutcome,
  RequestType,
} from '@supahelp/contracts/auto-run';
import type {
  ConnectorDraft,
  InvestigationStep,
} from '../../../contracts/chat.ts';

/** The recommended option first, then the rest in the order Supa gave them. */
export const orderedOptions = (d: Pick<Decision, 'options'>) => [
  ...d.options.filter((o) => o.recommended),
  ...d.options.filter((o) => !o.recommended),
];

/** The option's prepared action is exactly this saved draft. */
export const usesDraft = (
  o: DecisionOption,
  draft?: Pick<ConnectorDraft, 'connection' | 'operation' | 'version'>,
) =>
  !!draft &&
  o.action?.connection === draft.connection &&
  o.action.operation === draft.operation &&
  o.action.draftVersion === draft.version;

/** An option's action can only be confirmed on the draft it was made on. */
export const canConfirm = (
  o: DecisionOption | undefined,
  draft?: Pick<ConnectorDraft, 'connection' | 'operation' | 'version'>,
) => !!o && (!o.action || usesDraft(o, draft));

/** A step left active when the chat stopped is unfinished, not in progress. */
export const shownStep = (
  status: InvestigationStep['status'],
  running: boolean,
): InvestigationStep['status'] | 'unfinished' =>
  status === 'active' && !running ? 'unfinished' : status;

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
