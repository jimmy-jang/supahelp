import { createHash } from 'node:crypto';
import type {
  Assessment,
  Investigation,
  EvidenceRead,
} from '../../../contracts/chat';
import type { ChatSession } from './service';
import { MAX_ATTEMPTS } from './assessment.ts';

export class InvestigationBudget {
  private searches = new Set<string>();
  private count = 0;
  reviewCount = 0;
  read(
    connector: string,
    name: string,
    args: Record<string, unknown>,
    verification = 0,
  ) {
    if (this.count >= MAX_ATTEMPTS)
      return 'Investigation read limit reached. Close outstanding steps with reasons and report remaining uncertainty.';
    if (/search|query|find_/i.test(name)) {
      const digest = createHash('sha256')
        .update(
          JSON.stringify([
            verification,
            connector,
            name,
            Object.entries(args).sort(([a], [b]) => a.localeCompare(b)),
          ]),
        )
        .digest('hex');
      if (this.searches.has(digest))
        return 'Already attempted. Follow a different identifier, query, time range or source.';
      this.searches.add(digest);
    }
    this.count++;
  }
}

export async function reviewFinding(
  provider: {
    open(
      model: string,
      options: object,
      connections: never[],
      purpose: 'investigation-review',
    ): ChatSession;
  },
  model: string,
  plan: Investigation,
  assessment: Assessment,
  reads: EvidenceRead[],
  signal: AbortSignal,
) {
  const data = JSON.stringify({
    goal: plan.goal,
    assessment,
    observations: reads.map(({ id, connector, tool, summary, empty }) => ({
      id,
      connector,
      tool,
      summary,
      empty,
    })),
  });
  const current = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
  current.throwIfAborted();
  const session = provider.open(model, {}, [], 'investigation-review');
  const close = () => session.close();
  current.addEventListener('abort', close, { once: true });
  try {
    let answer = '';
    for await (const item of session.reply(data, current)) {
      current.throwIfAborted();
      if (item.type === 'text') answer += item.text;
      if (answer.length > 80) break;
    }
    current.throwIfAborted();
    if (answer.trim() !== 'SUPPORTED')
      return 'Independent review could not confirm this finding. Check contradictory evidence and the original outcome with another read, or report an inconclusive result.';
  } finally {
    current.removeEventListener('abort', close);
    close();
  }
}
