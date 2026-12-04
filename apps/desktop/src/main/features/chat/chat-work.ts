import { randomUUID } from 'node:crypto';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { Conversation } from '../../../contracts/chat.ts';
import type { AgentTools } from '../../integrations/connector-agent.ts';
import { ConnectionActionError } from '../connections/actions.ts';

const ticket = {
  type: 'integer',
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
};
const version = { type: 'integer', minimum: 0 };
const text = { type: 'string', minLength: 1 };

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
      required: Object.keys(properties),
      additionalProperties: false,
    },
  };
}

export function chatWorkAgent(input: {
  current(): Pick<Conversation, 'customerReply' | 'clarification'>;
  save(
    work: Partial<Pick<Conversation, 'customerReply' | 'clarification'>>,
  ): void;
  receipts(): Promise<unknown>;
  zendesk?: { site: string; agent: AgentTools };
}): AgentTools {
  const zen = input.zendesk;
  let proposing = false;
  const result = (value: unknown, isError = false) => ({
    ...(isError ? { isError } : {}),
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  });
  return {
    tools: [
      tool(
        'get_chat_work',
        'Read the current customer reply draft and authoritative action receipts for this chat.',
      ),
      tool(
        'ask_chat_choice',
        'Offer choices when context leaves a meaningful ambiguity. End your turn after offering them.',
        {
          question: { ...text, maxLength: 200 },
          options: {
            type: 'array',
            items: { ...text, maxLength: 80 },
            minItems: 2,
            maxItems: 3,
          },
        },
      ),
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
    ],
    async call(name, args, signal) {
      try {
        signal?.throwIfAborted();
        const work = input.current();
        const draft = work.customerReply;
        if (name === 'get_chat_work')
          return result({ draft, receipts: await input.receipts() });
        if (name === 'ask_chat_choice') {
          const question =
            typeof args.question === 'string' ? args.question.trim() : '';
          const options = Array.isArray(args.options)
            ? args.options.map((value: unknown) =>
                typeof value === 'string' ? value.trim() : '',
              )
            : [];
          if (
            !question ||
            question.length > 200 ||
            options.length < 2 ||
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
                  'Use a short question with two or three distinct labels.',
              },
              true,
            );
          const clarification = work.clarification ?? {
            id: randomUUID(),
            question,
            options,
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
          const read = await zen.agent.call(
            'get_ticket',
            { ticket_id: draft.ticketId },
            signal,
          );
          const payload = read.content.find((part) => part.type === 'text');
          const record =
            payload?.type === 'text' ? JSON.parse(payload.text) : null;
          if (
            record?.id !== draft.ticketId ||
            typeof record.updated_at !== 'string'
          )
            return result(
              { error: 'Zendesk ticket could not be verified.' },
              true,
            );
          return await zen.agent.call(
            'reply_to_ticket',
            {
              ticket_id: draft.ticketId,
              body: draft.body,
              updated_stamp: record.updated_at,
            },
            signal,
          );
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
