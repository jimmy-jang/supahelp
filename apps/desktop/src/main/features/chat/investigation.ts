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
  'When a person picks an option, carry it out: prepare its writes as drafts and end at the approval cards, or say what is missing. ' +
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
  bug: {
    title: 'Bug report',
    checks: [
      {
        fact: 'Exact symptom, steps and when it started',
        sources: 'Ticket',
      },
      {
        fact: 'Errors around the reported time',
        sources: 'Sentry, New Relic or Datadog',
      },
      {
        fact: 'Recent deploys or incidents',
        sources: 'PagerDuty, incident.io, Rootly; GitHub or Linear',
      },
      {
        fact: 'How many customers are affected',
        sources: 'search_references, search_saved_work',
      },
      {
        fact: 'A known issue already filed',
        sources: 'Linear, Jira or GitHub issues',
      },
      {
        fact: 'A workaround',
        sources: 'Playbooks',
      },
      {
        fact: 'Prepared action: file an engineering issue with steps, evidence and what was ruled out',
        sources: 'save_connector_draft',
      },
    ],
  },
  access: {
    title: 'Access or sign-in problem',
    checks: [
      {
        fact: 'The requester matches the account',
        sources: 'Ticket, find_case_customers',
      },
      {
        fact: 'What the sign-in records show: logins, lockouts, SSO and 2FA errors',
        sources: 'The connected logs',
      },
      {
        fact: 'Whether the plan or seat status blocks access',
        sources: 'Stripe subscription',
      },
      {
        fact: 'A recent change to the account or the domain',
        sources: 'Ticket history',
      },
      {
        fact: 'Prepared action: the reply with exact steps, or an account change, as a draft only',
        sources: 'save_zendesk_reply, save_connector_draft',
      },
    ],
  },
  'plan-question': {
    title: 'Plan, price or limit question',
    checks: [
      {
        fact: 'Who is asking',
        sources: 'Customer',
      },
      {
        fact: 'The current plan and price',
        sources: 'Stripe get_subscription, get_price',
      },
      {
        fact: 'What the policy or docs say for that plan',
        sources: 'Playbooks, Notion or Confluence',
      },
      {
        fact: 'Whether it is really a bug rather than a plan limit',
        sources: 'The connected logs',
      },
      {
        fact: 'A reply that cites the source',
        sources: 'save_zendesk_reply',
      },
    ],
  },
  'data-export': {
    title: 'Export or data problem',
    checks: [
      {
        fact: 'Which export, format and workspace, and when it started',
        sources: 'Ticket',
      },
      {
        fact: 'Errors for that job',
        sources: 'The connected logs',
      },
      {
        fact: 'Size or limit causes',
        sources: 'The connected logs; plan',
      },
      {
        fact: 'Other customers affected',
        sources: 'search_saved_work',
      },
      {
        fact: 'A workaround or engineering issue',
        sources: 'save_connector_draft',
      },
    ],
  },
};

export function guideFor(type: RequestType, goal: string): GuideId | undefined {
  if (
    type === 'billing' &&
    /\b(?:refund|(?:over)?charg(?:e|ing)|chargeback|duplicate|double|twice)(?:s|d|es|ed|ing)?\b/i.test(
      goal,
    )
  )
    return 'refund';
  if (
    (type === 'other' || type === 'bug') &&
    /\b(?:export|import|csv|download|sync)(?:s|es|ed|ing)?\b|\bmissing data\b/i.test(
      goal,
    )
  )
    return 'data-export';
  if (type === 'bug') return 'bug';
  if (type === 'access') return 'access';
  if (
    type === 'question' &&
    /\b(?:plan|pric(?:e|ing)|billing|invoice|feature|limit)(?:s|es|ed|ing)?\b/i.test(
      goal,
    )
  )
    return 'plan-question';
  return undefined;
}

export function guideText(id: GuideId): string {
  const guide = SCENARIO_GUIDES[id];
  if (!guide) return '';
  return [
    `Checklist: ${guide.title}`,
    ...guide.checks.map((c, i) => `${i + 1}. ${c.fact} — ${c.sources}`),
  ].join('\n');
}
