import type { AutoRunSource, RequestKey } from '../../../contracts/auto-run';
import {
  ZendeskHttpError,
  zendeskSubdomain,
} from '../../integrations/zendesk.ts';
import type { CaseOperation, CaseService } from '../cases/service';
import { maskCasePatterns } from '../cases/masking.ts';
import type { Connections } from '../connections/service';
import type { ZendeskConnector } from '../zendesk/service';
import { sourceKey, type AutoRunSettingsStore } from './settings.ts';

const CATCH_UP = 24 * 60 * 60 * 1000;
const MAX_DELAY = 10 * 60 * 1000;

type View = Extract<AutoRunSource, { kind: 'zendesk-view' }>;
type Channel = Extract<AutoRunSource, { kind: 'slack-channel' }>;
// Everything read from a source. `request` is absent when it never opens a case.
type Item = {
  at: number;
  request?: {
    requestKey: RequestKey;
    title: string;
    ticket: string;
    text: string;
  };
};
type SlackMessage = {
  ts?: string;
  thread_ts?: string;
  user?: string;
  text?: string;
  bot_id?: string;
  subtype?: string;
};
// One loop per provider: rate limits are per connection.
type Loop = {
  kind: AutoRunSource['kind'];
  every: number;
  delay: number;
  busy?: boolean;
  // The source that hit a limit; the next poll starts there.
  from?: string;
  cancel?: () => void;
};

// 429 or a network failure. Anything else keeps the normal interval.
const transient = (error: unknown) => {
  if (error instanceof ZendeskHttpError) return error.status === 429;
  const { name, message } = (error ?? {}) as Partial<Error>;
  return (
    name === 'TimeoutError' ||
    (name === 'TypeError' && message === 'fetch failed') ||
    !!message?.includes('(HTTP 429)')
  );
};
// Slack writes links as `<target|label>`, and masking misses an address after `|`.
const readable = (text: string) =>
  text
    .replace(/<(?:mailto|tel):[^<>|]*\|([^<>]*)>/g, '$1')
    .replace(/<([^<>|]*)\|/g, '<$1 ');

type Deps = {
  cases: Pick<
    CaseService,
    'intake' | 'cursor' | 'setCursor' | 'hasRequest' | 'assertContext'
  >;
  settings: Pick<AutoRunSettingsStore, 'get'>;
  zendesk: Pick<ZendeskConnector, 'status' | 'snapshot' | 'viewTickets'>;
  connections: Pick<Connections, 'status' | 'slackSource' | 'readForIntake'>;
  available: () => boolean;
  now: () => number;
  // Returns the cancel function.
  setTimer: (run: () => Promise<void>, ms: number) => () => void;
  // The current context; called once per poll.
  op: () => CaseOperation;
};

/** Brings new requests from the watched sources into cases. Never runs them. */
export class Intake {
  private deps: Deps;
  private life?: AbortController;
  private loops: Loop[] = [
    { kind: 'zendesk-view', every: 60_000, delay: 60_000 },
    { kind: 'slack-channel', every: 30_000, delay: 30_000 },
  ];
  // ponytail: skipped counts live in memory and start over after a restart.
  private counts: Record<string, number> = {};
  private owner?: string | null;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  start() {
    if (this.life) return;
    this.life = new AbortController();
    for (const loop of this.loops) {
      loop.delay = loop.every;
      this.schedule(loop, this.life.signal, 0);
    }
  }

  stop() {
    this.life?.abort();
    this.life = undefined;
    for (const loop of this.loops) loop.cancel?.();
  }

  skipped(): Record<string, number> {
    const { context } = this.deps.op();
    if (context.context.kind !== 'personal' || context.accountId !== this.owner)
      return {};
    const saved = new Set(this.deps.settings.get().sources.map(sourceKey));
    return Object.fromEntries(
      Object.entries(this.counts).filter(([key]) => saved.has(key)),
    );
  }

  private schedule(loop: Loop, life: AbortSignal, ms: number) {
    loop.cancel = this.deps.setTimer(() => this.tick(loop, life), ms);
  }

  // The next poll is scheduled only after this one ends, so none overlap.
  private async tick(loop: Loop, life: AbortSignal) {
    // Busy only when restarted before a stopped poll returned.
    if (!loop.busy) {
      loop.busy = true;
      try {
        const limited = await this.poll(loop, life);
        if (limited !== undefined)
          loop.delay = limited
            ? Math.min(loop.delay * 2, MAX_DELAY)
            : loop.every;
      } catch {
        /* The workspace is changing: try again next time. */
      }
      loop.busy = false;
    }
    if (!life.aborted) this.schedule(loop, life, loop.delay);
  }

  // True to back off, undefined when cancelled.
  private async poll(
    loop: Loop,
    life: AbortSignal,
  ): Promise<boolean | undefined> {
    if (!this.deps.available()) return false;
    const base = this.deps.op();
    const op = { ...base, signal: AbortSignal.any([base.signal, life]) };
    // Throws during an account switch, so settings are read only when they
    // belong to the same workspace as `op`.
    const saved = () => {
      op.signal.throwIfAborted();
      this.deps.cases.assertContext(op.context);
      if (op.context.context.kind !== 'personal' || !this.deps.available())
        throw Error('auto-run-unavailable');
      return this.deps.settings
        .get()
        .sources.filter((source) => source.kind === loop.kind);
    };
    let sources = saved();
    if (!sources.length) return false;
    // Restores a connection left disconnected at launch. Never signs in.
    if (loop.kind === 'zendesk-view') {
      if (this.deps.zendesk.snapshot().state !== 'connected')
        await this.deps.zendesk.status();
    } else if (!this.deps.connections.slackSource())
      await this.deps.connections.status();
    sources = saved();
    const from = Math.max(
      sources.findIndex((source) => sourceKey(source) === loop.from),
      0,
    );
    for (const source of [...sources.slice(from), ...sources.slice(0, from)]) {
      const key = sourceKey(source);
      // Throws once the source or its connection is gone.
      const watching = () => {
        if (
          !saved().some((other) => sourceKey(other) === key) ||
          !this.connected(source)
        )
          throw Error('auto-run-source-removed');
      };
      try {
        await this.read(source, { ...op, guard: watching }, watching);
      } catch (error) {
        if (op.signal.aborted) return;
        // Not connected, or one broken source: the others are still read.
        if (!transient(error)) continue;
        loop.from = key;
        return true;
      }
    }
    return false;
  }

  private connected(source: AutoRunSource) {
    if (source.kind === 'zendesk-view') {
      const { state, site } = this.deps.zendesk.snapshot();
      return (
        state === 'connected' &&
        !!site &&
        zendeskSubdomain(site) === source.site
      );
    }
    const slack = this.deps.connections.slackSource();
    return slack?.team === source.team && slack.channels.includes(source.id);
  }

  private async read(
    source: AutoRunSource,
    op: CaseOperation,
    check: () => void,
  ) {
    const { cases } = this.deps;
    const key = sourceKey(source);
    check();
    const now = this.deps.now();
    const stored = await cases.cursor(key, op);
    if (stored === undefined)
      return cases.setCursor(key, new Date(now).toISOString(), op);
    const cursor = Date.parse(stored);
    check();
    const items =
      source.kind === 'zendesk-view'
        ? await this.tickets(source, op.signal)
        : await this.messages(source, cursor, op.signal);
    check();
    const since = Math.max(cursor, now - CATCH_UP);
    let newest = cursor;
    let skipped = 0;
    for (const { at, request } of items.toSorted((a, b) => a.at - b.at)) {
      newest = Math.max(newest, at);
      if (!request) continue;
      // The unique request key makes a repeat a no-op.
      if (at >= since)
        await cases.intake(
          { ...request, receivedAt: new Date(at).toISOString() },
          op,
        );
      else if (at > cursor && !cases.hasRequest(request.requestKey, op))
        skipped++;
    }
    // Only reached when everything is stored. Moving past `since` after a
    // catch-up keeps the skipped items from being counted twice.
    cases.setCursor(
      key,
      new Date(skipped ? Math.max(newest, since) : newest).toISOString(),
      op,
    );
    if (!skipped) return;
    if (this.owner !== op.context.accountId) {
      this.owner = op.context.accountId;
      this.counts = {};
    }
    this.counts[key] = (this.counts[key] ?? 0) + skipped;
  }

  // ponytail: viewTickets reads one page (100, newest first); a bigger burst
  // between polls loses the oldest. Page through when a view is that busy.
  private async tickets(source: View, signal: AbortSignal): Promise<Item[]> {
    const tickets = await this.deps.zendesk.viewTickets(source.id, signal);
    return tickets.flatMap((ticket) => {
      const at = Date.parse(ticket.updated_at);
      if (!Number.isFinite(at)) return [];
      if (ticket.status === 'solved' || ticket.status === 'closed')
        return [{ at }];
      return [
        {
          at,
          request: {
            requestKey: `zd:${source.site}:${ticket.id}` as const,
            title: ticket.subject,
            ticket: `ZD #${ticket.id}`,
            text: ticket.description || ticket.subject || 'No description',
          },
        },
      ];
    });
  }

  // ponytail: one page of history (Slack's default 100). read_channel takes no
  // page cursor; add one if a channel gets more than that between polls.
  private async messages(
    source: Channel,
    cursor: number,
    signal: AbortSignal,
  ): Promise<Item[]> {
    const own = this.deps.connections.slackSource()?.user;
    // `oldest` is the cursor, not `since`, so a catch-up can count what it skips.
    const result = await this.deps.connections.readForIntake(
      'slack',
      'read_channel',
      { channel: source.id, oldest: (cursor / 1000).toFixed(6) },
      signal,
    );
    const part = result.content.find((part) => part.type === 'text');
    const messages: unknown =
      !result.isError && part?.type === 'text'
        ? JSON.parse(part.text)?.messages
        : undefined;
    if (!Array.isArray(messages)) throw Error('Slack returned no messages.');
    return (messages as SlackMessage[]).flatMap((message) => {
      const ts = message?.ts;
      if (typeof ts !== 'string' || !/^\d{10}\.\d{6}$/.test(ts)) return [];
      const at = Math.floor(Number(ts) * 1000);
      if (
        (message.thread_ts && message.thread_ts !== ts) ||
        message.bot_id ||
        message.subtype ||
        message.user === own
      )
        return [{ at }];
      const text =
        (typeof message.text === 'string' && readable(message.text)) ||
        'No message text';
      return [
        {
          at,
          request: {
            requestKey: `sl:${source.team}:${source.id}:${ts}` as const,
            // Masked before the cut, so no half of a private value is kept.
            title: maskCasePatterns(text)
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 80),
            ticket: `#${source.name}`,
            text,
          },
        },
      ];
    });
  }
}
