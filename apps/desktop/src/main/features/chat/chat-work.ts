import { randomUUID } from 'node:crypto';
import { checkedDecision } from '@supahelp/contracts/auto-run';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type {
  Conversation,
  EvidenceRead,
  Investigation,
  InvestigationStep,
} from '../../../contracts/chat.ts';
import type { AgentTools } from '../../integrations/connector-agent.ts';
import { ConnectionActionError } from '../connections/actions.ts';
import { DraftTargetError } from '../../integrations/connection-api.ts';
import { assessmentFor, outcomes } from './assessment.ts';
import { guideFor, guideText, SCENARIO_GUIDES } from './investigation.ts';

const ticket = {
  type: 'integer',
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
};
const version = { type: 'integer', minimum: 0 };
const text = { type: 'string', minLength: 1 };
// Mirrors RequestType in @supahelp/contracts/auto-run, which does not export its list.
const REQUEST_TYPES = [
  'question',
  'billing',
  'account-change',
  'access',
  'bug',
  'needs-info',
  'other',
];
const DECISION_RULES =
  'Use 2–4 options with unique ids, exactly one with recommended: true and the others omitting recommended (do not send false); evidence and notChecked up to 10 items each; text limits: conclusion and rootCause 500, reason/risk and each notChecked item 300, label 80, reply 4000.';
const STATUSES = ['pending', 'active', 'done', 'skipped'];
const RUN_TOOLS = new Set([
  'get_chat_work',
  'start_investigation',
  'update_plan',
  'finish_investigation',
  'save_connector_draft',
  'propose_decision',
]);
type ChatWork = Pick<
  Conversation,
  | 'customerReply'
  | 'clarification'
  | 'connectorDraft'
  | 'investigation'
  | 'reads'
  | 'decision'
>;

function tool(
  name: string,
  description: string,
  properties: NonNullable<Tool['inputSchema']['properties']> = {},
): Tool {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties,
      required: Object.keys(properties).filter(
        (key) => key !== 'presentation' && key !== 'rootCause',
      ),
      additionalProperties: false,
    },
  };
}

export function chatWorkAgent(input: {
  current(): ChatWork;
  activeIndex?(): number | undefined;
  review?(
    plan: Investigation,
    assessment: NonNullable<Investigation['assessment']>,
    reads: EvidenceRead[],
    signal?: AbortSignal,
  ): Promise<string | undefined>;
  save(work: Partial<ChatWork>): void;
  receipts(): Promise<unknown>;
  destinations?: Map<
    string,
    {
      binding: string;
      destination: string;
      tools: Tool[];
      draftTarget?: (
        operation: string,
        parameters: Record<string, unknown>,
        signal?: AbortSignal,
      ) => Promise<string | undefined>;
    }
  >;
  zendesk?: {
    site: string;
    agent: AgentTools;
    // Its approval re-reads this draft version before sending.
    approvalAgent?: (version: number) => Promise<AgentTools | undefined>;
  };
  // An Autopilot: plan and prepare only, never ask or reply.
  run?: boolean;
  // A read's evidence label (`readLabel` with the connector's display name).
  labelOf(read: EvidenceRead): string;
}): AgentTools {
  const zen = input.run ? undefined : input.zendesk;
  const writable = [...(input.destinations ?? [])].filter(([, destination]) =>
    destination.tools.some((tool) => tool.annotations?.readOnlyHint !== true),
  );
  let proposing = false;
  const validator = new AjvJsonSchemaValidator();
  const result = (value: unknown, isError = false) => ({
    ...(isError ? { isError } : {}),
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  });
  const tools = [
    tool(
      'get_chat_work',
      'Read the current customer reply draft, authoritative action receipts, investigation plan, recorded reads and decision for this chat.',
    ),
    tool(
      'start_investigation',
      'Start the investigation plan with the request type and what done means. Returns the checklist to follow.',
      {
        requestType: { type: 'string', enum: REQUEST_TYPES },
        goal: { ...text, maxLength: 200 },
      },
    ),
    tool(
      'update_plan',
      'Replace the plan steps. At most one step is active; a skipped step needs a note.',
      {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { ...text, maxLength: 120 },
              status: { type: 'string', enum: STATUSES },
              note: { ...text, maxLength: 200 },
            },
            required: ['text', 'status'],
            additionalProperties: false,
          },
          minItems: 1,
          maxItems: 12,
        },
      },
    ),
    tool(
      'finish_investigation',
      'Check the findings before answering or proposing a decision. Include an alternative tested, unique evidence IDs from this turn, and remaining blockers or exhausted leads (empty string if none). Use resolved only after reading back the original outcome. This does not close a case.',
      {
        outcome: { type: 'string', enum: [...outcomes] },
        finding: { ...text, maxLength: 500 },
        alternative: { ...text, maxLength: 300 },
        evidence: { type: 'array', items: text, maxItems: 10 },
        remaining: { type: 'string', maxLength: 300 },
      },
    ),
    tool(
      'ask_chat_question',
      'Ask for a required fact that needs a typed answer. End your turn after asking.',
      {
        question: { ...text, maxLength: 200 },
      },
    ),
    tool(
      'ask_chat_choice',
      'Offer choices when context leaves a meaningful ambiguity. End your turn after offering them.',
      {
        question: { ...text, maxLength: 200 },
        presentation: { type: 'string', enum: ['choices', 'records'] },
        options: {
          type: 'array',
          items: {
            anyOf: [
              { ...text, maxLength: 80 },
              {
                type: 'object',
                properties: {
                  label: { ...text, maxLength: 80 },
                  detail: { ...text, maxLength: 160 },
                },
                required: ['label', 'detail'],
                additionalProperties: false,
              },
            ],
          },
          minItems: 2,
          maxItems: 3,
        },
      },
    ),
    tool(
      'propose_decision',
      'Propose the decision for this request: the conclusion, evidence IDs returned by reads in this chat, what was not checked, and two to four options with exactly one recommended. An option that writes cites the saved connector draft by connection, operation and draftVersion; a person confirms it later. This does not execute anything.',
      {
        requestType: { type: 'string', enum: REQUEST_TYPES },
        conclusion: { ...text, maxLength: 500 },
        rootCause: { ...text, maxLength: 500 },
        confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
        evidence: { type: 'array', items: text, maxItems: 10 },
        notChecked: {
          type: 'array',
          items: { ...text, maxLength: 300 },
          maxItems: 10,
        },
        options: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^[a-z0-9-]{1,40}$' },
              label: { ...text, maxLength: 80 },
              reason: { ...text, maxLength: 300 },
              risk: { ...text, maxLength: 300 },
              recommended: { type: 'boolean', enum: [true] },
              action: {
                type: 'object',
                properties: {
                  connection: text,
                  operation: text,
                  draftVersion: { type: 'integer', minimum: 1 },
                },
                required: ['connection', 'operation', 'draftVersion'],
                additionalProperties: false,
              },
              reply: { ...text, maxLength: 4000 },
            },
            required: ['id', 'label', 'reason'],
            additionalProperties: false,
          },
          minItems: 2,
          maxItems: 4,
        },
      },
    ),
    ...(writable.length
      ? [
          tool(
            'save_connector_draft',
            'Save the exact parameters for a connected destination write for review in chat. This does not execute it. The user sees it on its draft card: never repeat its text in your reply. Use the connector tool schema and pass the current connector draft version or 0. Available destinations: ' +
              writable.map(([id]) => id).join(', '),
            {
              connection: text,
              operation: text,
              parameters: { type: 'object' },
              version,
            },
          ),
        ]
      : []),
    ...(zen
      ? [
          tool(
            'save_zendesk_reply',
            'Save or revise the full public customer reply. Pass the current draft version, or 0 when no draft exists. This does not send. The user sees the saved text on its draft card: never repeat it in your reply.',
            {
              ticket_id: ticket,
              body: { ...text, maxLength: 12000 },
              version,
            },
          ),
          tool(
            'propose_zendesk_reply',
            'Open send approval for the exact saved reply on its card. Call when the user asks to send. It returns once the approval is open; the person approves on the card, so end your turn.',
            { version },
          ),
        ]
      : []),
  ].filter((item) => !input.run || RUN_TOOLS.has(item.name));
  return {
    tools,
    async call(name, args, signal) {
      try {
        signal?.throwIfAborted();
        // connectorAgent forwards any name, so a run refuses unlisted tools here.
        if (input.run && !tools.some((item) => item.name === name))
          return result(
            { error: 'Autopilot can only plan and prepare.' },
            true,
          );
        const work = input.current();
        const draft = work.customerReply;
        if (name === 'get_chat_work')
          return result({
            draft,
            connectorDraft: work.connectorDraft && {
              connection: work.connectorDraft.connection,
              operation: work.connectorDraft.operation,
              parameters: work.connectorDraft.parameters,
              version: work.connectorDraft.version,
            },
            receipts: await input.receipts(),
            // Sessions restart with text history only: restate the method.
            investigation: work.investigation,
            reads: (work.reads ?? []).map((read) => ({
              id: read.id,
              label: input.labelOf(read),
            })),
            decision: work.decision,
          });
        if (name === 'start_investigation') {
          const goal = typeof args.goal === 'string' ? args.goal.trim() : '';
          if (
            !REQUEST_TYPES.includes(args.requestType as string) ||
            !goal ||
            goal.length > 200
          )
            return result(
              { error: 'Use a known request type and a short goal.' },
              true,
            );
          const requestType = args.requestType as Investigation['requestType'];
          const id = guideFor(requestType, goal);
          const entry = id ? SCENARIO_GUIDES[id] : undefined;
          const steps: InvestigationStep[] = entry
            ? entry.checks.map((check) => ({
                text: check.fact,
                status: 'pending',
              }))
            : [];
          if (
            work.investigation &&
            input.activeIndex &&
            work.investigation.replyIndex === input.activeIndex()
          )
            return result({
              investigation: work.investigation,
              message: 'Continue the current investigation with update_plan.',
            });
          input.save({ investigation: { requestType, goal, steps } });
          return result({
            guide: id && entry ? guideText(id) : null,
            steps,
            playbooks:
              "Call search_saved_work with the problem summary. A matching published Playbook's steps take priority over this checklist.",
          });
        }
        if (name === 'finish_investigation') {
          const plan = work.investigation;
          if (
            !plan ||
            (input.activeIndex && plan.replyIndex !== input.activeIndex())
          )
            return result(
              { error: 'Call start_investigation for this request first.' },
              true,
            );
          const reads = work.reads ?? [];
          const assessment = assessmentFor(
            args,
            plan,
            reads,
            !!(
              (work.connectorDraft &&
                work.connectorDraft.replyIndex === plan.replyIndex) ||
              (work.customerReply &&
                work.customerReply.replyIndex === plan.replyIndex)
            ),
          );
          if (typeof assessment === 'string')
            return result({ error: assessment }, true);
          if (input.review) {
            const issue = await input.review(
              plan,
              assessment,
              reads.filter((r) => assessment.evidence.includes(r.id)),
              signal,
            );
            signal?.throwIfAborted();
            if (issue) return result({ error: issue }, true);
            if (input.current().investigation !== plan)
              return result(
                { error: 'Evidence changed. Recheck the plan.' },
                true,
              );
          }
          input.save({ investigation: { ...plan, assessment } });
          return result({ saved: true, outcome: assessment.outcome });
        }
        if (name === 'update_plan') {
          if (
            !work.investigation ||
            (input.activeIndex &&
              work.investigation.replyIndex !== input.activeIndex())
          )
            return result({ error: 'Call start_investigation first.' }, true);
          const items = Array.isArray(args.steps) ? args.steps : [];
          const steps = items.map((value): InvestigationStep | undefined => {
            const item =
              value && typeof value === 'object'
                ? (value as Record<string, unknown>)
                : {};
            const text = typeof item.text === 'string' ? item.text.trim() : '';
            const note =
              typeof item.note === 'string' ? item.note.trim() : undefined;
            const status = item.status as InvestigationStep['status'];
            if (
              !text ||
              text.length > 120 ||
              !STATUSES.includes(status) ||
              (note !== undefined && (!note || note.length > 200)) ||
              (status === 'skipped' && !note)
            )
              return undefined;
            return { text, status, ...(note ? { note } : {}) };
          });
          if (
            !steps.length ||
            steps.length > 12 ||
            steps.some((step) => !step) ||
            steps.filter((step) => step?.status === 'active').length > 1
          )
            return result(
              {
                error:
                  'Use 1 to 12 steps of up to 120 characters, at most one active, and a note on each skipped step.',
              },
              true,
            );
          input.save({
            investigation: {
              ...work.investigation,
              ...(work.investigation.assessment
                ? { assessment: undefined }
                : {}),
              steps: steps as InvestigationStep[],
            },
          });
          return result({ saved: true });
        }
        if (name === 'save_connector_draft') {
          const destination =
            typeof args.connection === 'string'
              ? input.destinations?.get(args.connection)
              : undefined;
          const operation = destination?.tools.find(
            (item) =>
              item.name === args.operation &&
              item.annotations?.readOnlyHint !== true,
          );
          const parameters = args.parameters;
          if (work.clarification)
            return result(
              { error: 'Wait for the user’s answer before saving this draft.' },
              true,
            );
          if (args.version !== (work.connectorDraft?.version ?? 0))
            return result(
              {
                error:
                  'This draft changed. Read get_chat_work and use the current draft version.',
              },
              true,
            );
          if (!destination)
            return result(
              { error: 'This connection is unavailable in this chat.' },
              true,
            );
          if (!operation)
            return result(
              {
                error:
                  'This connection does not offer that write action. Check its available tools and access.',
              },
              true,
            );
          if (
            !parameters ||
            typeof parameters !== 'object' ||
            Array.isArray(parameters) ||
            JSON.stringify(parameters).length > 48000
          )
            return result(
              {
                error:
                  'Use an object with the exact inputs for the selected write tool.',
              },
              true,
            );
          const validation = validator.getValidator(operation.inputSchema)(
            parameters,
          );
          if (!validation.valid)
            return result(
              {
                error: 'The draft inputs do not match the selected write tool.',
                details: validation.errorMessage,
              },
              true,
            );
          let target: string | undefined;
          try {
            target = await destination.draftTarget?.(
              operation.name,
              parameters as Record<string, unknown>,
              signal,
            );
          } catch (error) {
            return result(
              {
                error:
                  error instanceof DraftTargetError
                    ? error.message
                    : 'The connection could not verify the draft target. Check access and try the lookup again.',
              },
              true,
            );
          }
          signal?.throwIfAborted();
          const latest = input.current();
          if (
            latest.clarification ||
            args.version !== (latest.connectorDraft?.version ?? 0)
          )
            return result(
              {
                error:
                  'Chat work changed during the lookup. Read get_chat_work and try again.',
              },
              true,
            );
          input.save({
            connectorDraft: {
              connection: args.connection as string,
              destination: target
                ? `${destination.destination} · ${target}`
                : destination.destination,
              binding: destination.binding,
              operation: operation.name,
              parameters: structuredClone(parameters) as Record<
                string,
                unknown
              >,
              version: (work.connectorDraft?.version ?? 0) + 1,
            },
          });
          return result({ saved: true });
        }
        if (name === 'propose_decision') {
          if (
            input.activeIndex &&
            work.investigation &&
            work.investigation.replyIndex === input.activeIndex() &&
            !work.investigation.assessment
          )
            return result(
              {
                error:
                  'Call finish_investigation before proposing the decision.',
              },
              true,
            );
          const reads = work.reads ?? [];
          const evidence: unknown[] = [];
          for (const id of Array.isArray(args.evidence) ? args.evidence : []) {
            const read = reads.find((item) => item.id === id);
            if (!read)
              return result(
                {
                  error: `Unknown evidence ID ${String(id)}. Cite only IDs returned by reads in this chat.`,
                },
                true,
              );
            evidence.push(input.labelOf(read));
          }
          const saved = work.connectorDraft;
          const actions = (Array.isArray(args.options) ? args.options : [])
            .map((option) => (option as Record<string, unknown> | null)?.action)
            .filter((action) => action !== undefined);
          if (
            actions.some((action) => {
              const value = action as Record<string, unknown> | null;
              return (
                !saved ||
                value?.connection !== saved.connection ||
                value.operation !== saved.operation ||
                value.draftVersion !== saved.version
              );
            })
          )
            return result(
              {
                error:
                  'The prepared action does not match the saved draft. Save it again.',
              },
              true,
            );
          if (saved && actions.length)
            for (const [key, target] of Object.entries(saved.parameters))
              if (
                (key === 'id' || /(?:_id|[a-z]Id)$/.test(key)) &&
                (typeof target === 'string' || typeof target === 'number') &&
                !reads.some(
                  (read) =>
                    read.connector === saved.connection &&
                    (!read.binding || read.binding === saved.binding) &&
                    (read.record === String(target) ||
                      read.ids?.includes(String(target))),
                )
              )
                return result(
                  {
                    error: `The prepared action targets ${target}, which no read in this chat returned.`,
                  },
                  true,
                );
          let decision;
          try {
            decision = checkedDecision({
              ...args,
              id: randomUUID(),
              evidence: Array.isArray(args.evidence) ? evidence : args.evidence,
              outcome: undefined,
            });
          } catch {
            return result(
              {
                error: DECISION_RULES,
              },
              true,
            );
          }
          input.save({ decision });
          return result({ decisionId: decision.id });
        }
        if (name === 'ask_chat_choice' || name === 'ask_chat_question') {
          const question =
            typeof args.question === 'string' ? args.question.trim() : '';
          const choices =
            name === 'ask_chat_choice' && Array.isArray(args.options)
              ? args.options
              : [];
          const trim = (value: unknown) =>
            typeof value === 'string' ? value.trim() : '';
          const fields = (value: unknown) =>
            value && typeof value === 'object'
              ? (value as Record<string, unknown>)
              : {};
          const options = choices.map((value) =>
            trim(typeof value === 'string' ? value : fields(value).label),
          );
          const details = choices.map((value) => trim(fields(value).detail));
          if (
            !question ||
            question.length > 200 ||
            (name === 'ask_chat_choice' && options.length < 2) ||
            details.some((detail) => detail.length > 160) ||
            options.length > 3 ||
            options.some(
              (option) =>
                !option || option.length > 80 || option.startsWith('/'),
            ) ||
            new Set(options.map((option) => option.toLowerCase())).size !==
              options.length
          )
            return result(
              {
                error:
                  'Use a short question. For choices, provide two or three distinct labels.',
              },
              true,
            );
          const clarification = work.clarification ?? {
            id: randomUUID(),
            question,
            options,
            ...(args.presentation === 'records' && options.length >= 2
              ? { kind: 'record' as const }
              : {}),
            ...(details.some(Boolean) ? { details } : {}),
          };
          if (!work.clarification) input.save({ clarification });
          return result({ clarification });
        }
        if (!zen || proposing || work.clarification)
          return result(
            { error: 'Finish the pending chat action first.' },
            true,
          );
        if (args.version !== (draft?.version ?? 0))
          return result(
            { error: 'Read the current version with get_chat_work.' },
            true,
          );
        if (name === 'save_zendesk_reply') {
          if (
            typeof args.ticket_id !== 'number' ||
            !Number.isSafeInteger(args.ticket_id) ||
            args.ticket_id < 1 ||
            typeof args.body !== 'string' ||
            !args.body.trim() ||
            args.body.length > 12000
          )
            return result(
              { error: 'A valid ticket ID and reply body are required.' },
              true,
            );
          const updated = {
            site: zen.site,
            ticketId: args.ticket_id,
            body: args.body,
            version: (draft?.version ?? 0) + 1,
          };
          input.save({ customerReply: updated });
          return result(updated);
        }
        if (
          name !== 'propose_zendesk_reply' ||
          !draft ||
          draft.site !== zen.site
        )
          return result(
            {
              error:
                'A reply draft for the current Zendesk connection is required.',
            },
            true,
          );
        proposing = true;
        try {
          // The approval outlives this turn, so the person can edit the
          // draft meanwhile; a changed draft cancels it at send time.
          const agent = zen.approvalAgent
            ? await zen.approvalAgent(draft.version)
            : zen.agent;
          if (!agent)
            return result(
              { error: 'Zendesk reply access is unavailable.' },
              true,
            );
          return await proposeZendeskReply(agent, draft, signal);
        } finally {
          proposing = false;
        }
      } catch (error) {
        if (error instanceof ConnectionActionError) throw error;
        return result(
          {
            error:
              'The chat action could not be completed. Check the current draft and action receipts.',
          },
          true,
        );
      }
    },
  };
}

export async function proposeZendeskReply(
  agent: AgentTools,
  draft: NonNullable<Conversation['customerReply']>,
  signal?: AbortSignal,
) {
  const read = await agent.call(
    'get_ticket',
    { ticket_id: draft.ticketId },
    signal,
  );
  const payload = read.content.find((part) => part.type === 'text');
  const record = payload?.type === 'text' ? JSON.parse(payload.text) : null;
  if (record?.id !== draft.ticketId || typeof record.updated_at !== 'string')
    throw Error('Zendesk ticket could not be verified.');
  return await agent.call(
    'reply_to_ticket',
    {
      ticket_id: draft.ticketId,
      body: draft.body,
      updated_stamp: record.updated_at,
    },
    signal,
    { version: draft.version },
  );
}
