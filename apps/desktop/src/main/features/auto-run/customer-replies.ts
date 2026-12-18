import { parseRequestKey } from '@supahelp/contracts/auto-run';
import type {
  ZendeskReplyObservation,
  ZendeskReplyWatch,
} from '@supahelp/contracts/sync';
import { ZendeskHttpError } from '../../integrations/zendesk.ts';

type Reply = ZendeskReplyObservation['events'][number];

export async function observeZendeskReplies(
  site: string,
  watch: ZendeskReplyWatch,
  read: (
    site: string,
    ticketId: number,
    after: string,
    through: string,
  ) => Promise<Reply[]>,
  record: (batch: ZendeskReplyObservation) => Promise<void>,
  guard: () => void,
) {
  for (const target of watch.targets) {
    guard();
    const key = parseRequestKey(target.requestKey);
    if (key?.kind !== 'zendesk' || key.subdomain !== site) continue;
    const { after, ...source } = target;
    let replies: Reply[];
    try {
      replies = await read(site, key.ticketId, after, watch.through);
    } catch (error) {
      if (
        !(error instanceof ZendeskHttpError) ||
        ![403, 404].includes(error.status)
      )
        throw error;
      guard();
      await record({ ...source, through: null, events: [] });
      continue;
    }
    guard();
    const events = [
      ...new Map(replies.map((reply) => [reply.eventId, reply])).values(),
    ];
    for (let i = 0; i < events.length; i += 100) {
      guard();
      await record({
        ...source,
        through: watch.through,
        events: events.slice(i, i + 100),
      });
    }
    guard();
    // Only the final acknowledgement advances the watermark.
    await record({ ...source, through: watch.through, events: [] });
  }
}
