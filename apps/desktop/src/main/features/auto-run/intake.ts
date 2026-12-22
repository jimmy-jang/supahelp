import type { ContextStamp } from '../../../contracts/accounts';
import { formatRequestKey } from '@supahelp/contracts/auto-run';
import {
  mailProvider,
  type AutoRunSource,
  type MailSource,
  type RequestKey,
} from '../../../contracts/auto-run.ts';
import {
  ZendeskHttpError,
  zendeskSubdomain,
} from '../../integrations/zendesk.ts';
import type { CaseOperation, CaseService } from '../cases/service';
import type { Connections } from '../connections/service';
import type { ZendeskConnector } from '../zendesk/service';
import { observeZendeskReplies } from './customer-replies.ts';
import type {
  ZendeskReplyObservation,
  ZendeskReplyWatch,
} from '@supahelp/contracts/sync';
import { sourceKey, type AutoRunSettingsStore } from './settings.ts';

const CATCH_UP = 24 * 60 * 60 * 1000;
const MAIL_OVERLAP = 2 * 60 * 1000;
const MAX_DELAY = 10 * 60 * 1000;
// History pages read in one poll; the next poll carries on from there.
const SLACK_PAGES = 10;

type View = Extract<AutoRunSource, { kind: 'zendesk-view' }>;
type Channel = Extract<AutoRunSource, { kind: 'slack-channel' }>;
type SlackMessage = {
  ts: string;
  thread_ts?: string;
  user?: string;
  text?: string;
  bot_id?: string;
  subtype?: string;
};
// A channel read that has not reached the cursor yet.
type Backlog = {
  cursor: string;
  latest: string;
  newest: string;
  skipped: number;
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
// One workspace: Personal, or a team. Remembered state never crosses them.
const scopeOf = ({ accountId, context }: ContextStamp) =>
  `${accountId}:${context.kind === 'team' ? context.workspaceId : 'personal'}`;
// Slack's ts form. All have the same width, so they compare as strings.
const slackTs = (ms: number) => (ms / 1000).toFixed(6);

// The case a message opens, if it is a request.
const slackRequest = (
  source: Channel,
  message: SlackMessage,
  own: string | undefined,
  allowOwnSlackPosts: boolean,
) => {
  if (
    (message.thread_ts && message.thread_ts !== message.ts) ||
    message.bot_id ||
    (message.subtype && message.subtype !== 'file_share') ||
    (!allowOwnSlackPosts && message.user === own)
  )
    return;
  const text =
    (typeof message.text === 'string' && message.text) ||
    (message.subtype ? 'Shared a file' : 'No message text');
  return {
    requestKey: `sl:${source.team}:${source.id}:${message.ts}` as RequestKey,
    title: text.replace(/\s+/g, ' ').trim().slice(0, 80).toWellFormed(),
    ticket: `#${source.name}`,
    text,
  };
};

type Deps = {
  cases: Pick<
    CaseService,
    | 'intake'
    | 'cursor'
    | 'setCursor'
    | 'hasRequest'
    | 'seen'
    | 'markSeen'
    | 'forgetSources'
    | 'assertContext'
  >;
  settings: Pick<AutoRunSettingsStore, 'get'>;
  zendesk: Pick<ZendeskConnector, 'status' | 'snapshot' | 'viewTickets'> &
    Partial<Pick<ZendeskConnector, 'requesterReplies'>>;
  replyWatch?: {
    load(
      site: string,
      op: CaseOperation,
    ): Promise<ZendeskReplyWatch | undefined>;
    record(
      observation: ZendeskReplyObservation,
      op: CaseOperation,
    ): Promise<void>;
  };
  connections: Pick<
    Connections,
    'status' | 'slackSource' | 'readForIntake' | 'mailTargets' | 'mailPage'
  >;
  allowOwnSlackPosts?: boolean;
  available: () => boolean;
  // A team's server no longer knows a source: read its settings again.
  stale?: () => void;
  now: () => number;
  // Returns the cancel function.
  setTimer: (
    run: () => Promise<void>,
    ms: number,
    kind: AutoRunSource['kind'],
  ) => () => void;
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
    { kind: 'gmail-label', every: 60_000, delay: 60_000 },
    { kind: 'outlook-folder', every: 60_000, delay: 60_000 },
  ];
  // ponytail: skipped counts live in memory and start over after a restart.
  private counts: Record<string, number> = {};
  private owner?: string;
  // In memory: after a restart the channel is read again from its cursor.
  private backlog = new Map<string, Backlog>();
  // Bumped by forget(), so a read started before it writes nothing.
  private epochs = new Map<string, number>();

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
    if (scopeOf(context) !== this.owner) return {};
    const saved = new Set(this.deps.settings.get().sources.map(sourceKey));
    return Object.fromEntries(
      Object.entries(this.counts).filter(([key]) => saved.has(key)),
    );
  }

  /** For sources removed from settings: adding one again imports nothing. */
  async forget(keys: string[]) {
    // Before the first await: the source may be added again at once.
    for (const key of keys)
      this.epochs.set(key, (this.epochs.get(key) ?? 0) + 1);
    const op = this.deps.op();
    await this.deps.cases.forgetSources(keys, op);
    for (const key of keys) {
      delete this.counts[key];
      this.backlog.delete(`${scopeOf(op.context)}:${key}`);
    }
  }

  private count(key: string, skipped: number, context: ContextStamp) {
    if (this.owner !== scopeOf(context)) {
      this.owner = scopeOf(context);
      this.counts = {};
    }
    this.counts[key] = (this.counts[key] ?? 0) + skipped;
  }

  private schedule(loop: Loop, life: AbortSignal, ms: number) {
    loop.cancel = this.deps.setTimer(
      () => this.tick(loop, life),
      ms,
      loop.kind,
    );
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
      if (!this.deps.available()) throw Error('auto-run-unavailable');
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
    } else if (
      loop.kind === 'slack-channel'
        ? !this.deps.connections.slackSource()
        : !this.deps.connections.mailTargets(mailProvider(loop.kind)).length
    )
      await this.deps.connections.status();
    sources = saved();
    const from = Math.max(
      sources.findIndex((source) => sourceKey(source) === loop.from),
      0,
    );
    const watchedSites = new Set<string>();
    for (const source of [...sources.slice(from), ...sources.slice(0, from)]) {
      const key = sourceKey(source);
      const epoch = this.epochs.get(key);
      // Throws once the source or its connection is gone, or was removed and
      // added again.
      const watching = () => {
        if (
          this.epochs.get(key) !== epoch ||
          !saved().some((other) => sourceKey(other) === key) ||
          !this.connected(source)
        )
          throw Error('auto-run-source-removed');
      };
      try {
        const scoped = { ...op, guard: watching };
        await this.read(source, scoped, watching);
        const { replyWatch, zendesk } = this.deps;
        if (
          source.kind === 'zendesk-view' &&
          op.context.context.kind === 'team' &&
          replyWatch &&
          zendesk.requesterReplies &&
          !watchedSites.has(source.site)
        ) {
          watchedSites.add(source.site);
          watching();
          const watch = await replyWatch.load(source.site, scoped);
          if (watch)
            await observeZendeskReplies(
              source.site,
              watch,
              (site, id, after, through) =>
                zendesk.requesterReplies!(site, id, after, through, op.signal),
              (observation) => replyWatch.record(observation, scoped),
              watching,
            );
        }
      } catch (error) {
        if (op.signal.aborted) return;
        const { code, status } = (error ?? {}) as {
          code?: unknown;
          status?: unknown;
        };
        if (code === 'settings-changed' || status === 404) this.deps.stale?.();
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
    if (source.kind === 'slack-channel') {
      const slack = this.deps.connections.slackSource();
      return slack?.team === source.team && slack.channels.includes(source.id);
    }
    return this.deps.connections
      .mailTargets(mailProvider(source.kind))
      .some((target) => target.key === source.mailbox);
  }

  private async read(
    source: AutoRunSource,
    op: CaseOperation,
    check: () => void,
  ) {
    const key = sourceKey(source);
    check();
    const now = this.deps.now();
    const cursor = await this.deps.cases.cursor(key, op);
    check();
    switch (source.kind) {
      case 'zendesk-view':
        return this.view(source, key, cursor, now, op, check);
      case 'slack-channel':
        return this.channel(source, key, cursor, now, op, check);
      default:
        return this.mail(source, key, cursor, now, op, check);
    }
  }

  private async mail(
    source: MailSource,
    key: string,
    cursor: string | undefined,
    now: number,
    op: CaseOperation,
    check: () => void,
  ) {
    const { cases, connections } = this.deps;
    const team = op.context.context.kind === 'team';
    const since = source.since ?? now;
    const saved =
      cursor === undefined
        ? { since, checked: since }
        : team
          ? { since, checked: Date.parse(cursor) }
          : (JSON.parse(cursor) as { since: number; checked: number });
    if (now <= saved.checked) {
      if (!team && cursor === undefined)
        await cases.setCursor(key, JSON.stringify(saved), op);
      return;
    }
    const provider = mailProvider(source.kind);
    // Recheck the edge for mail the provider indexed after the previous poll.
    // Never cross the initial baseline or the normal Autopilot catch-up window.
    const after = Math.max(
      saved.since,
      saved.checked - MAIL_OVERLAP,
      now - CATCH_UP,
    );
    const continuations = new Set<string>();
    let page: string | undefined;
    do {
      check();
      const result = await connections.mailPage(
        provider,
        source.mailbox,
        source.id,
        { after, through: now, page },
        op.signal,
      );
      check();
      for (const message of result.messages) {
        if (message.receivedAt <= after || message.receivedAt > now) continue;
        const requestKey = formatRequestKey({
          kind: provider,
          mailbox: source.mailbox,
          messageId: message.id,
        });
        if (cases.hasRequest(requestKey, op)) continue;
        await cases.intake(
          {
            requestKey,
            title: message.subject || 'No subject',
            ticket: provider === 'gmail' ? 'Gmail' : 'Outlook',
            text: message.text || message.subject || 'No message text',
            receivedAt: new Date(message.receivedAt).toISOString(),
          },
          op,
        );
      }
      page = result.next;
      if (page) {
        if (continuations.has(page))
          throw Error('Email pagination did not advance.');
        continuations.add(page);
      }
    } while (page);
    check();
    await cases.setCursor(
      key,
      team
        ? new Date(now).toISOString()
        : JSON.stringify({ ...saved, checked: now }),
      op,
    );
  }

  // A ticket is new when its view has not shown it before, whatever its dates.
  // The cursor is when the view was last read.
  // ponytail: tickets past the 30-page cap are never recorded, so one that
  // later moves up opens a case.
  private async view(
    source: View,
    key: string,
    cursor: string | undefined,
    now: number,
    op: CaseOperation,
    check: () => void,
  ) {
    const { cases } = this.deps;
    const tickets = await this.deps.zendesk.viewTickets(source.id, op.signal);
    check();
    const checkedAt = new Date(now).toISOString();
    if (cursor === undefined) {
      cases.markSeen(
        key,
        tickets.map((ticket) => ticket.id),
        op,
      );
      return await cases.setCursor(key, checkedAt, op);
    }
    const catchingUp = Date.parse(cursor) < now - CATCH_UP;
    const seen = cases.seen(key, op);
    const oldestFirst = tickets
      .map((ticket) => ({
        ...ticket,
        at: Date.parse(ticket.updated_at) || now,
      }))
      .toSorted((a, b) => a.at - b.at);
    for (const ticket of oldestFirst) {
      // A solved ticket stays unrecorded, so reopening it opens a case.
      if (
        seen.has(ticket.id) ||
        ticket.status === 'solved' ||
        ticket.status === 'closed'
      )
        continue;
      // Paging can return a ticket twice.
      seen.add(ticket.id);
      const requestKey = `zd:${source.site}:${ticket.id}` as const;
      if (catchingUp && ticket.at < now - CATCH_UP) {
        const imported = cases.hasRequest(requestKey, op);
        cases.markSeen(key, [ticket.id], op);
        if (!imported) this.count(key, 1, op.context);
        continue;
      }
      const createdAt = Date.parse(ticket.created_at);
      await cases.intake(
        {
          requestKey,
          title: ticket.subject,
          ticket: `ZD #${ticket.id}`,
          text: ticket.description || ticket.subject || 'No description',
          receivedAt: new Date(
            Number.isFinite(createdAt) ? createdAt : ticket.at,
          ).toISOString(),
        },
        op,
      );
      // Recorded only once its case is stored.
      cases.markSeen(key, [ticket.id], op);
    }
    await cases.setCursor(key, checkedAt, op);
  }

  // The cursor is a message's own ts: exact, and free of this Mac's clock. It
  // moves only when every message after it has been read.
  private async channel(
    source: Channel,
    key: string,
    cursor: string | undefined,
    now: number,
    op: CaseOperation,
    check: () => void,
  ) {
    const { cases } = this.deps;
    if (cursor === undefined) {
      const { messages } = await this.history(source, {}, op.signal);
      check();
      const newest = messages.at(-1)?.ts ?? slackTs(now);
      return await cases.setCursor(key, newest, op);
    }
    const id = `${scopeOf(op.context)}:${key}`;
    const saved = this.backlog.get(id);
    let { latest, newest, skipped } =
      saved?.cursor === cursor
        ? saved
        : { latest: undefined, newest: cursor, skipped: 0 };
    const own = this.deps.connections.slackSource()?.user;
    const allowOwnSlackPosts = this.deps.allowOwnSlackPosts ?? false;
    for (let page = 0; page < SLACK_PAGES; page++) {
      const { messages, more } = await this.history(
        source,
        { oldest: cursor, ...(latest ? { latest } : {}) },
        op.signal,
      );
      check();
      for (const message of messages) {
        if (message.ts > newest) newest = message.ts;
        const request = slackRequest(source, message, own, allowOwnSlackPosts);
        if (!request) continue;
        const at = Math.floor(Number(message.ts) * 1000);
        if (at >= now - CATCH_UP)
          await cases.intake(
            { ...request, receivedAt: new Date(at).toISOString() },
            op,
          );
        else if (!cases.hasRequest(request.requestKey, op)) skipped++;
      }
      if (!more) {
        const since = slackTs(now - CATCH_UP);
        // Past `since` after skipping, so nothing is counted twice.
        await cases.setCursor(
          key,
          skipped && newest < since ? since : newest,
          op,
        );
        this.backlog.delete(id);
        if (skipped) this.count(key, skipped, op.context);
        return;
      }
      latest = messages[0]?.ts;
      if (!latest) throw Error('Slack returned no messages.');
      // Saved per page: a rate limit resumes here.
      this.backlog.set(id, { cursor, latest, newest, skipped });
    }
  }

  // One page of history, oldest first.
  private async history(
    source: Channel,
    window: { oldest?: string; latest?: string },
    signal: AbortSignal,
  ) {
    const result = await this.deps.connections.readForIntake(
      'slack',
      'read_channel',
      { channel: source.id, ...window },
      signal,
    );
    const part = result.content.find((part) => part.type === 'text');
    const body =
      !result.isError && part?.type === 'text'
        ? JSON.parse(part.text)
        : undefined;
    if (!Array.isArray(body?.messages))
      throw Error('Slack returned no messages.');
    return {
      messages: (body.messages as SlackMessage[])
        .filter(
          (message) =>
            typeof message?.ts === 'string' &&
            /^\d{10}\.\d{6}$/.test(message.ts),
        )
        .toSorted((a, b) => a.ts.localeCompare(b.ts)),
      more: body.has_more === true,
    };
  }
}
