import { randomBytes } from 'node:crypto';
import { MAX_ATTEMPTS } from './assessment.ts';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Conversation, EvidenceRead } from '../../../contracts/chat.ts';
import type { AgentTools } from '../../integrations/connector-agent.ts';

export const MAX_READS = 60,
  SUMMARY_CHARS = 280;

type ReadWork = Pick<
  Conversation,
  'reads' | 'connectorChecks' | 'investigation'
>;
function emptyRead(result: CallToolResult, summary: string) {
  let value: unknown = result.structuredContent;
  if (!value) {
    try {
      value = JSON.parse(summary);
    } catch {
      return (
        /^(?:no (?:matching )?(?:results|messages|matches|records|logs)(?: found)?[.!]?|0 (?:results|matches|messages))$/i.test(
          summary.trim(),
        ) || !result.content.length
      );
    }
  }
  if (Array.isArray(value)) return !value.length;
  if (!value || typeof value !== 'object') return value === null;
  const lists = Object.entries(value).filter(
    ([key, v]) =>
      ['messages', 'records', 'results', 'matches', 'items', 'data'].includes(
        key,
      ) && Array.isArray(v),
  );
  return (
    lists.length > 0 && lists.every(([, v]) => Array.isArray(v) && !v.length)
  );
}

export function recordOf(args: Record<string, unknown>): string | undefined {
  for (const [key, value] of Object.entries(args))
    if (
      (key === 'id' ||
        key.endsWith('_id') ||
        /^(ticket|issue|charge|customer)/.test(key)) &&
      ((typeof value === 'string' && value) || typeof value === 'number')
    )
      return String(value).slice(0, 120);
}

const isTargetField = (key: string) =>
  /^id$/i.test(key) ||
  /(?:_id|[a-z]Id)$/.test(key) ||
  ['identifier', 'channel', 'product'].includes(key);

function targetId(value: unknown) {
  const id =
    typeof value === 'number' && Number.isSafeInteger(value)
      ? String(value)
      : typeof value === 'string'
        ? value
        : '';
  return /^[A-Za-z0-9][A-Za-z0-9_.:@=+/-]{0,255}$/.test(id) ? id : undefined;
}

function idsOf(result: CallToolResult) {
  const ids = new Set<string>();
  const visit = (value: unknown, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 12 || ids.size >= 100)
      return;
    for (const [key, field] of Object.entries(value)) {
      if (ids.size >= 100) break;
      const id = isTargetField(key)
        ? targetId(field)
        : (key === 'key' || key === 'issue') &&
            typeof field === 'string' &&
            /^[A-Z][A-Z0-9_]*-\d+$/.test(field)
          ? field
          : undefined;
      if (id) ids.add(id);
      else visit(field, depth + 1);
    }
  };
  visit(result.structuredContent);
  for (const part of result.content) {
    if (part.type !== 'text') continue;
    try {
      visit(JSON.parse(part.text));
    } catch {
      /* Prose is not record metadata. */
    }
  }
  return [...ids];
}

export function evidenceRecord(
  connector: string,
  tool: string,
  args: Record<string, unknown>,
  result: CallToolResult,
  now: string,
  binding?: string,
): EvidenceRead {
  const summary = result.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n');
  const record = recordOf(args);
  const ids = idsOf(result);
  return {
    id: 'ev_' + randomBytes(4).toString('hex'),
    connector,
    tool,
    ...(binding && { binding }),
    ...(record && { record }),
    ...(ids.length && { ids }),
    ...(emptyRead(result, summary) && { empty: true }),
    summary: (summary || JSON.stringify(result.structuredContent ?? '')).slice(
      0,
      SUMMARY_CHARS,
    ),
    checkedAt: now,
  };
}

export function readLabel(read: EvidenceRead, connectorName: string): string {
  // A record caseEvidence would refuse is left out, so the label stays valid.
  const record =
    read.record && /^[\w:#./@-]{1,100}$/.test(read.record)
      ? ' ' + read.record
      : '';
  return `Read: ${connectorName} ${read.tool}${record} at ${read.checkedAt}`;
}

// `start` runs before the call and returns the turn's work, or nothing to skip.
// That work returns nothing once the turn is stale.
export function observeReads(
  connector: string,
  agent: AgentTools,
  start: () => ((update?: ReadWork) => ReadWork | undefined) | undefined,
  binding?: string,
  activeIndex?: () => number | undefined,
): AgentTools {
  return {
    ...agent,
    call: async (tool, args, signal, draftReview) => {
      const work = start();
      if (
        !work ||
        !agent.tools.some(
          (item) =>
            item.name === tool && item.annotations?.readOnlyHint === true,
        )
      )
        return agent.call(tool, args, signal, draftReview);
      const index = activeIndex?.();
      const verification = work()?.investigation?.verification;
      const record = (current?: ReadWork, read?: EvidenceRead): ReadWork => {
        const plan = current?.investigation;
        if (
          !plan ||
          plan.replyIndex !== index ||
          plan.verification !== verification
        )
          return {};
        const attempt = {
          connector,
          tool,
          result: !read
            ? ('failed' as const)
            : read.empty
              ? ('empty' as const)
              : ('read' as const),
          ...(read && { evidenceId: read.id }),
        };
        return {
          investigation: {
            ...plan,
            assessment: undefined,
            attempts: [...(plan.attempts ?? []), attempt].slice(-MAX_ATTEMPTS),
          },
        };
      };
      const failed = () => {
        if (signal?.aborted) return;
        const update = record(work());
        if (update.investigation) work(update);
      };
      let result: CallToolResult;
      try {
        result = await agent.call(tool, args, signal, draftReview);
      } catch (error) {
        failed();
        throw error;
      }
      if (result.isError) {
        failed();
        return result;
      }
      const current = work();
      if (!current) return result;
      const read = evidenceRecord(
        connector,
        tool,
        args,
        result,
        new Date().toISOString(),
        binding,
      );
      if (index !== undefined) read.replyIndex = index;
      work({
        ...record(current, read),
        reads: [read, ...(current.reads ?? [])].slice(0, MAX_READS),
        connectorChecks: [
          { connector, tool, checkedAt: read.checkedAt },
          ...(current.connectorChecks ?? []).filter(
            (entry) => entry.connector !== connector || entry.tool !== tool,
          ),
        ].slice(0, 8),
      });
      return {
        ...result,
        content: [
          ...result.content,
          {
            type: 'text',
            text: JSON.stringify({
              evidenceId: read.id,
              ...(read.empty && {
                empty: true,
                hint: 'Change keywords, internal identifier, time window or source. An empty search is not proof of absence.',
              }),
            }),
          },
        ],
      };
    },
  };
}
