import type { RequestType } from '../../../contracts/auto-run.ts';

export const INVESTIGATION_METHOD =
  'Investigation method. ' +
  'Use this method only when a case or ticket is in context and the user asks why something happened, how to fix it, for a refund, or for a change to an external record. Answer anything else directly, including case edits, lookups and drafts, with the tools described above. When the method applies, call start_investigation first with the request type and what done means. ' +
  'Call update_plan as each step starts and as it finishes. ' +
  'Read with the available tools before you conclude anything. ' +
  'Name the hypotheses, and mark each one Confirmed or Ruled out, citing the evidence ID that a read returned. ' +
  'Find the root cause, not only the symptom. ' +
  'Do not stop until every step of the checklist start_investigation returned is done, or skipped with "couldn\'t check: <reason>". ' +
  'If the recommended option needs a write, prepare it with save_connector_draft and never execute it. Customer replies use save_zendesk_reply. ' +
  'Then call propose_decision with two to four options, exactly one of them recommended. ' +
  'In an Auto run (the request says so), never ask questions: put what you could not answer in notChecked. ' +
  'End with a summary of what was done, what was verified, what is still open, and who acts next.';

export type GuideId =
  | 'refund'
  | 'bug'
  | 'access'
  | 'plan-question'
  | 'data-export';
export type Guide = {
  title: string;
  checks: { fact: string; sources: string }[];
};

// Task 11 adds the other guides.
export const SCENARIO_GUIDES: Partial<Record<GuideId, Guide>> = {
  refund: {
    title: 'Duplicate or wrong charge / refund',
    checks: [
      {
        fact: 'The requester matches one billing customer',
        sources: 'Stripe find_customer; ticket requester',
      },
      {
        fact: 'The charges in question: amount, time, card, status',
        sources: 'Stripe list_charges, get_charge',
      },
      {
        fact: 'Duplicate or wrong amount: same amount and card within minutes, or amount differs from the plan price',
        sources: 'Stripe list_charges, get_subscription, get_price',
      },
      {
        fact: 'Why it happened: errors, retries or deploys around the charge times',
        sources: 'Sentry, New Relic or Datadog; ticket and Slack history',
      },
      {
        fact: 'Already handled: refunds and disputes on those charges',
        sources: 'Stripe get_charge (amount_refunded), list_disputes',
      },
      {
        fact: 'What the refund policy or a matching Playbook allows',
        sources: 'search_saved_work; attached Playbook',
      },
      {
        fact: 'Prepared action: refund_charge for the exact charge and refundable amount',
        sources: 'save_connector_draft (prepare only)',
      },
    ],
  },
};

export function guideFor(type: RequestType, goal: string): GuideId | undefined {
  return type === 'billing' &&
    /refund|charge|charged|duplicate|double|twice/i.test(goal)
    ? 'refund'
    : undefined;
}

export function guideText(id: GuideId): string {
  const guide = SCENARIO_GUIDES[id];
  if (!guide) return '';
  return [
    `Checklist: ${guide.title}`,
    ...guide.checks.map((c, i) => `${i + 1}. ${c.fact} — ${c.sources}`),
  ].join('\n');
}
