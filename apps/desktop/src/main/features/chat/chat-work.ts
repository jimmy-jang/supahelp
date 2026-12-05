import { randomUUID } from 'node:crypto';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type {
  Conversation,
  Investigation,
  InvestigationStep,
} from '../../../contracts/chat.ts';
import type { AgentTools } from '../../integrations/connector-agent.ts';
import { ConnectionActionError } from '../connections/actions.ts';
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
const STATUSES = ['pending', 'active', 'done', 'skipped'];
const RUN_TOOLS = new Set([
  'get_chat_work',
  'start_investigation',
  'update_plan',
  'save_connector_draft',
]);
type ChatWork = Pick<
  Conversation,
  'customerReply' | 'clarification' | 'connectorDraft' | 'investigation'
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
      required: Object.keys(properties).filter((key) => key !== 'presentation'),
      additionalProperties: false,
    },
  };
}

export function chatWorkAgent(input: {
  current(): ChatWork;
  save(work: Partial<ChatWork>): void;
  receipts(): Promise<unknown>;
  destinations?: Map<
    string,
    { binding: string; destination: string; tools: Tool[] }
  >;
  zendesk?: { site: string; agent: AgentTools };
  // An Auto run: plan and prepare only, never ask or reply.
  run?: boolean;
}): AgentTools {
  const zen = input.run ? undefined : input.zendesk;
  let proposing = false;
  const validator = new AjvJsonSchemaValidator();
  const result = (value: unknown, isError = false) => ({
    ...(isError ? { isError } : {}),
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  });
  const tools = [
    tool(
      'get_chat_work',
      'Read the current customer reply draft and authoritative action receipts for this chat.',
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
    ...(input.destinations?.size
      ? [
          tool(
            'save_connector_draft',
            'Save the exact parameters for a connected destination write for review in chat. This does not execute it. Use the connector tool schema and pass the current connector draft version or 0. Available destinations: ' +
              [...input.destinations.keys()].join(', '),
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
            'Save or revise the full public customer reply. Pass the current draft version, or 0 when no draft exists. This does not send.',
            {
              ticket_id: ticket,
              body: { ...text, maxLength: 12000 },
              version,
            },
          ),
          tool(
            'propose_zendesk_reply',
            'Open send approval for the exact saved reply. Call when the user asks to send.',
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
          return result({ error: 'Auto run can only plan and prepare.' }, true);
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
          const guide = guideFor(requestType, goal);
          const steps: InvestigationStep[] = guide
            ? (SCENARIO_GUIDES[guide]?.checks ?? []).map((check) => ({
                text: check.fact,
                status: 'pending',
              }))
            : [];
          input.save({ investigation: { requestType, goal, steps } });
          return result({
            guide: guide ? guideText(guide) : null,
            steps,
            playbooks:
              "Call search_saved_work with the problem summary. A matching published Playbook's steps take priority over this checklist.",
          });
        }
        if (name === 'update_plan') {
          if (!work.investigation)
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
          if (
            work.clarification ||
            args.version !== (work.connectorDraft?.version ?? 0) ||
            !destination ||
            !operation ||
            !parameters ||
            typeof parameters !== 'object' ||
            Array.isArray(parameters) ||
            JSON.stringify(parameters).length > 48000 ||
            !validator.getValidator(operation.inputSchema)(parameters).valid
          )
            return result(
              {
                error:
                  'Use the current draft version and valid inputs for an available write tool.',
              },
              true,
            );
          input.save({
            connectorDraft: {
              connection: args.connection as string,
              destination: destination.destination,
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
          return await proposeZendeskReply(zen.agent, draft, signal);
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
  );
}
