import { randomBytes } from 'node:crypto';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Conversation, EvidenceRead } from '../../../contracts/chat.ts';
import type { AgentTools } from '../../integrations/connector-agent.ts';
import { maskCasePatterns } from '../cases/masking.ts';

export const MAX_READS = 60,
  SUMMARY_CHARS = 280;

type ReadWork = Pick<Conversation, 'reads' | 'connectorChecks'>;

export function recordOf(args: Record<string, unknown>): string | undefined {
  for (const [key, value] of Object.entries(args))
    if (
      (key === 'id' ||
        key.endsWith('_id') ||
        /^(ticket|issue|charge|customer)/.test(key)) &&
      ((typeof value === 'string' && value) || typeof value === 'number')
    )
      return maskCasePatterns(String(value)).slice(0, 120);
}

export function idsOf(maskedText: string): string[] {
  return [
    ...new Set(
      maskedText.match(
        /\b[a-z]{2,4}_[A-Za-z0-9]{4,}\b|\b[A-Z][A-Z0-9_]*-\d+\b/g,
      ),
    ),
  ].slice(0, 50);
}

export function evidenceRecord(
  connector: string,
  tool: string,
  args: Record<string, unknown>,
  result: CallToolResult,
  now: string,
): EvidenceRead {
  const masked = maskCasePatterns(
    result.content
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join('\n'),
  );
  const record = recordOf(args);
  const ids = idsOf(masked);
  return {
    id: 'ev_' + randomBytes(4).toString('hex'),
    connector,
    tool,
    ...(record && { record }),
    ...(ids.length && { ids }),
    summary: masked.slice(0, SUMMARY_CHARS),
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
): AgentTools {
  return {
    ...agent,
    call: async (tool, args, signal) => {
      const work = start();
      const result = await agent.call(tool, args, signal);
      if (
        !work ||
        result.isError ||
        !agent.tools.some(
          (item) =>
            item.name === tool && item.annotations?.readOnlyHint === true,
        )
      )
        return result;
      const current = work();
      if (!current) return result;
      const read = evidenceRecord(
        connector,
        tool,
        args,
        result,
        new Date().toISOString(),
      );
      work({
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
          { type: 'text', text: JSON.stringify({ evidenceId: read.id }) },
        ],
      };
    },
  };
}
