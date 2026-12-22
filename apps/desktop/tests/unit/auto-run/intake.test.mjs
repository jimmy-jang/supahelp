import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sourceKey } from '../../../src/contracts/auto-run.ts';
import { Intake } from '../../../src/main/features/auto-run/intake.ts';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import { ProviderError } from '../../../src/main/integrations/connection-oauth.ts';
import { ZendeskHttpError } from '../../../src/main/integrations/zendesk.ts';
import {
  caseEnvironment,
  caseOperation,
} from '../../support/case-environment.mjs';

const NOW = Date.parse('2026-11-27T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const VIEW = { kind: 'zendesk-view', site: 'acme', id: 7, name: 'Billing' };
const CHANNEL = {
  kind: 'slack-channel',
  team: 'T01ABCDE',
  id: 'C1234567',
  name: 'support',
};
const ZD = 'zd:acme:view:7';
const SL = 'sl:T01ABCDE:C1234567';
const GMAIL = {
  kind: 'gmail-label',
  id: 'Label_1',
  name: 'Support',
  mailbox: 'a'.repeat(64),
};
const OUTLOOK = {
  kind: 'outlook-folder',
  id: 'folder-a',
  name: 'Support',
  mailbox: 'b'.repeat(64),
};
const TIMER_ORDER = [VIEW.kind, CHANNEL.kind, GMAIL.kind, OUTLOOK.kind];
const iso = (at) => new Date(at).toISOString();
const ticket = (id, at, over = {}) => ({
  id,
  subject: `Ticket ${id}`,
  description: `Problem ${id}`,
  status: 'open',
  created_at: iso(at),
  updated_at: iso(at),
  requester_id: 1,
  ...over,
});
const ts = (at) => (at / 1000).toFixed(6);
const message = (at, over = {}) => ({
  type: 'message',
  user: 'U0CUSTOM',
  text: 'The export is broken',
  ts: ts(at),
  ...over,
});

function setup(t, { sources = [VIEW, CHANNEL], allowOwnSlackPosts } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'intake-'));
  const { environment, switchContext } = caseEnvironment();
  const s = {
    now: NOW,
    sources,
    available: true,
    switchContext,
    timers: [],
    reads: [],
    // View id to tickets, and channel id to messages.
    views: { 7: [] },
    channels: { C1234567: [] },
    // Slack's history page size.
    pageSize: 100,
    zendeskState: 'connected',
    site: 'https://acme.zendesk.com',
    slack: { team: 'T01ABCDE', user: 'U0CONNECTED', channels: ['C1234567'] },
    restored: [],
    // Replace to hold or fail a read.
    gate: async () => {},
  };
  const open = () =>
    new CaseService(
      new CaseStore(join(dir, 'cases.db')),
      () => {},
      environment,
      () => iso(s.now),
    );
  s.cases = open();
  s.zendesk = {
    status: async () => void s.restored.push('zendesk'),
    snapshot: () => ({ state: s.zendeskState, site: s.site }),
    viewTickets: async (id, signal) => {
      s.reads.push({ view: id, signal });
      await s.gate(id, signal);
      return s.views[id] ?? [];
    },
  };
  s.connections = {
    status: async () => void s.restored.push('slack'),
    slackSource: () => s.slack,
    mailTargets: (provider) => [
      { key: provider === 'gmail' ? GMAIL.mailbox : OUTLOOK.mailbox },
    ],
    mailPage: async () => ({ messages: [] }),
    readForIntake: async (id, name, args, signal) => {
      s.reads.push({ id, name, args, signal });
      await s.gate(args.channel, signal, args);
      // Like Slack: after `oldest`, before `latest`, newest first.
      const matching = (s.channels[args.channel] ?? [])
        .filter(
          (m) =>
            m.ts > (args.oldest ?? '') && (!args.latest || m.ts < args.latest),
        )
        .toSorted((a, b) => b.ts.localeCompare(a.ts));
      const body = {
        ok: true,
        messages: matching.slice(0, s.pageSize),
        has_more: matching.length > s.pageSize,
      };
      return { content: [{ type: 'text', text: JSON.stringify(body) }] };
    },
  };
  s.make = () => {
    const intake = new Intake({
      cases: s.cases,
      settings: { get: () => ({ sources: s.sources }) },
      zendesk: s.zendesk,
      connections: s.connections,
      allowOwnSlackPosts,
      available: () => s.available,
      now: () => s.now,
      setTimer: (run, ms, kind) => {
        const timer = { run, ms, kind };
        s.timers.push(timer);
        s.timers.sort(
          (a, b) => TIMER_ORDER.indexOf(a.kind) - TIMER_ORDER.indexOf(b.kind),
        );
        return () => {
          s.timers = s.timers.filter((other) => other !== timer);
        };
      },
      op: () => ({
        context: environment.context(),
        signal: s.cases.operationSignal(),
      }),
    });
    t.after(() => intake.stop());
    return intake;
  };
  s.intake = s.make();
  s.intake.start();
  // Runs every due poll once; they schedule the next ones.
  s.fire = () => Promise.all(s.timers.splice(0).map((timer) => timer.run()));
  // One poll later.
  s.poll = async () => {
    s.now += MINUTE;
    await s.fire();
  };
  s.all = () =>
    s.cases.snapshot().cases.toSorted((a, b) => a.number - b.number);
  s.tickets = () => s.all().map((c) => c.ticket);
  s.titles = () => s.all().map((c) => c.title);
  s.cursor = (key) => s.cases.store.cursor(key);
  s.seen = (key = ZD) => [...s.cases.store.seen(key)].toSorted((a, b) => a - b);
  s.slackReads = () => s.reads.filter((read) => read.args);
  s.restart = async () => {
    s.intake.stop();
    s.cases.close();
    s.cases = open();
    await s.cases.prepare(caseOperation(environment.context()));
    s.intake = s.make();
    s.intake.start();
  };
  t.after(() => {
    s.cases.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return s;
}

test('first poll stores a cursor and imports nothing', async (t) => {
  const s = setup(t);
  s.views[7] = [
    ticket(1, NOW - HOUR),
    ticket(2, NOW - HOUR, { status: 'solved' }),
  ];
  // The Mac's clock is an hour ahead of Slack's.
  s.channels.C1234567 = [message(NOW - HOUR - 1000), message(NOW - HOUR)];
  assert.deepEqual(
    s.timers.map((timer) => timer.ms),
    [0, 0, 0, 0],
  );
  await s.fire();
  assert.deepEqual(s.all(), []);
  assert.deepEqual(s.seen(), [1, 2]);
  assert.equal(s.cursor(ZD), iso(NOW));
  assert.equal(s.cursor(SL), ts(NOW - HOUR));
  assert.deepEqual(s.slackReads()[0].args, { channel: 'C1234567' });
  assert.deepEqual(
    s.timers.map((timer) => timer.ms),
    [60_000, 30_000, 60_000, 60_000],
  );
  // Nothing already there is imported later, even when it changes.
  s.views[7] = [ticket(1, s.now)];
  await s.poll();
  assert.deepEqual(s.all(), []);
  // A message sent in the gap between the two clocks is not lost.
  s.channels.C1234567.push(message(NOW - HOUR + 1000, { text: 'New' }));
  await s.poll();
  assert.deepEqual(s.titles(), ['New']);
});

test('the first Slack check of an empty channel stores now', async (t) => {
  const s = setup(t, { sources: [CHANNEL] });
  await s.fire();
  assert.equal(s.cursor(SL), ts(NOW));
});

test('a failed first check stores nothing', async (t) => {
  const s = setup(t);
  s.gate = async () => {
    throw new TypeError('fetch failed');
  };
  await s.fire();
  assert.equal(s.cursor(ZD), undefined);
  assert.equal(s.cursor(SL), undefined);
});

test('overlapping polls of one ticket create one case', async (t) => {
  const other = { ...VIEW, id: 8, name: 'Urgent' };
  const s = setup(t, { sources: [VIEW, other] });
  await s.fire();
  const second = s.make();
  second.start();
  s.views[7] = s.views[8] = [ticket(1, NOW + 1000)];
  s.reads = [];
  await s.poll();
  assert.equal(s.reads.length, 4);
  assert.deepEqual(s.tickets(), ['ZD #1']);
  const [only] = s.all();
  assert.equal(only.title, 'Ticket 1');
  assert.equal(only.status, 'new');
  assert.equal(only.fromSource, true);
  assert.equal(only.entries[0].text, 'Problem 1');
  assert.equal(only.createdAt, iso(NOW + 1000));
});

test('Zendesk case arrival uses ticket creation time when available', async (t) => {
  const s = setup(t, { sources: [VIEW] });
  await s.fire();
  s.views[7] = [
    ticket(1, NOW, { created_at: iso(NOW - HOUR) }),
    ticket(2, NOW + 1000, { created_at: '' }),
  ];
  await s.poll();
  assert.deepEqual(
    s.all().map((c) => c.createdAt),
    [iso(NOW - HOUR), iso(NOW + 1000)],
  );
});

test('restart does not import a ticket again', async (t) => {
  const s = setup(t, { sources: [VIEW] });
  await s.fire();
  s.views[7] = [ticket(1, NOW + 1000)];
  await s.poll();
  await s.restart();
  await s.poll();
  assert.deepEqual(s.tickets(), ['ZD #1']);
  assert.equal(s.cursor(ZD), iso(s.now));
  // Deleted cases stay deleted.
  s.cases.remove(s.all()[0].id, caseOperation());
  await s.poll();
  assert.deepEqual(s.all(), []);
});

test('ticket moved into the view later is imported once', async (t) => {
  const s = setup(t, { sources: [VIEW] });
  await s.fire();
  s.views[7] = [
    ticket(1, NOW + 1000),
    ticket(3, NOW + 2000, { status: 'solved' }),
    ticket(4, NOW + 3000, { status: 'closed' }),
  ];
  await s.poll();
  assert.deepEqual(s.tickets(), ['ZD #1']);
  assert.deepEqual(s.seen(), [1]);
  // Moved in without a new updated_at, older than anything seen.
  s.views[7].push(ticket(2, NOW - 90 * HOUR));
  await s.poll();
  await s.poll();
  assert.deepEqual(s.tickets(), ['ZD #1', 'ZD #2']);
  assert.deepEqual(s.seen(), [1, 2]);
  assert.equal(s.cursor(ZD), iso(s.now));
  // A solved ticket was never a case, so reopening it opens one.
  s.views[7][1] = ticket(3, s.now);
  await s.poll();
  assert.deepEqual(s.tickets(), ['ZD #1', 'ZD #2', 'ZD #3']);
});

test('a failed view read records and advances nothing', async (t) => {
  const s = setup(t, { sources: [VIEW] });
  await s.fire();
  s.views[7] = [ticket(1, NOW + 1000)];
  s.gate = async () => {
    throw new ZendeskHttpError(429, 'limit');
  };
  await s.poll();
  assert.deepEqual(s.seen(), []);
  assert.equal(s.cursor(ZD), iso(NOW));
});

test('catch-up stops at 24 h and counts skipped items', async (t) => {
  const s = setup(t);
  await s.fire();
  s.views[7] = [ticket(1, NOW + 1000)];
  await s.poll();
  // Offline for three days.
  s.now = NOW + 72 * HOUR;
  const old = NOW + 10 * HOUR;
  const recent = s.now - HOUR;
  s.views[7] = [
    // Already seen, so neither imported nor skipped.
    ticket(1, old),
    ticket(2, old + 1),
    ticket(3, old + 2, { status: 'solved' }),
    ticket(4, recent),
  ];
  s.channels.C1234567 = [
    message(old),
    message(old + 1000, { bot_id: 'B1' }),
    message(old + 2000),
    message(recent, { text: 'Still broken' }),
  ];
  await s.fire();
  // The two providers poll side by side, so case numbers interleave.
  assert.deepEqual(s.tickets().toSorted(), ['#support', 'ZD #1', 'ZD #4']);
  assert.deepEqual(s.intake.skipped(), { [ZD]: 1, [SL]: 2 });
  assert.deepEqual(s.seen(), [1, 2, 4]);
  // The Slack read reaches back to the cursor so the old ones can be counted.
  assert.equal(s.slackReads().at(-1).args.oldest, ts(NOW));
  // A skipped ticket stays skipped.
  s.views[7][1] = ticket(2, s.now);
  await s.poll();
  assert.deepEqual(s.tickets().toSorted(), ['#support', 'ZD #1', 'ZD #4']);
  assert.deepEqual(s.intake.skipped(), { [ZD]: 1, [SL]: 2 });
  assert.equal(s.cursor(ZD), iso(s.now));
  assert.equal(s.cursor(SL), ts(recent));
  s.sources = [VIEW];
  assert.deepEqual(s.intake.skipped(), { [ZD]: 1 });
  s.switchContext();
  assert.deepEqual(s.intake.skipped(), { [ZD]: 1 });
});

test('skipped items are not counted again when nothing is new', async (t) => {
  const s = setup(t);
  await s.fire();
  s.now = NOW + 72 * HOUR;
  s.views[7] = [ticket(1, NOW + HOUR)];
  s.channels.C1234567 = [message(NOW + HOUR)];
  await s.fire();
  await s.poll();
  await s.poll();
  assert.deepEqual(s.intake.skipped(), { [ZD]: 1, [SL]: 1 });
  assert.deepEqual(s.all(), []);
});

test('slack thread replies, bot posts and own posts are ignored', async (t) => {
  const s = setup(t, { sources: [CHANNEL] });
  await s.fire();
  const long = `Export\nfails ${'x'.repeat(100)}`;
  s.channels.C1234567 = [
    message(NOW + 1000, { text: long }),
    message(NOW + 2000, { thread_ts: ts(NOW + 1000) }),
    message(NOW + 3000, { bot_id: 'B012345' }),
    message(NOW + 4000, { subtype: 'channel_join' }),
    message(NOW + 5000, { user: 'U0CONNECTED' }),
    // A thread's first message is still a request.
    message(NOW + 6000, { thread_ts: ts(NOW + 6000), text: 'Parent' }),
    message(NOW + 7000, { ts: 'not-a-time' }),
  ];
  await s.poll();
  assert.deepEqual(
    s.all().map((c) => [c.ticket, c.title, c.entries[0].text]),
    [
      [
        '#support',
        long.replace('\n', ' ').slice(0, 80),
        `Export\nfails ${'x'.repeat(100)}`,
      ],
      ['#support', 'Parent', 'Parent'],
    ],
  );
  assert.equal(s.cursor(SL), ts(NOW + 6000));
  const { id, name, args } = s.reads[1];
  assert.deepEqual(
    { id, name, args },
    {
      id: 'slack',
      name: 'read_channel',
      args: { channel: 'C1234567', oldest: ts(NOW) },
    },
  );
});

test('Slack intake can accept top-level posts from the connected account', async (t) => {
  const s = setup(t, { sources: [CHANNEL], allowOwnSlackPosts: true });
  await s.fire();
  s.channels.C1234567 = [
    message(NOW + 1000, { user: 'U0CONNECTED', text: 'My test request' }),
    message(NOW + 2000, {
      user: 'U0CONNECTED',
      thread_ts: ts(NOW + 1000),
    }),
    message(NOW + 3000, { user: 'U0CONNECTED', bot_id: 'B012345' }),
  ];
  await s.poll();
  assert.deepEqual(s.titles(), ['My test request']);
});

test('edited slack message keeps the original case text', async (t) => {
  const s = setup(t, { sources: [CHANNEL] });
  await s.fire();
  s.channels.C1234567 = [message(NOW + 1000, { text: 'Original' })];
  await s.poll();
  s.channels.C1234567 = [message(NOW + 1000, { text: 'Edited', edited: {} })];
  // Slack returns it again when the cursor was not saved, as after a crash.
  s.cases.store.setCursor(SL, ts(NOW));
  await s.poll();
  assert.equal(s.cursor(SL), ts(NOW + 1000));
  assert.deepEqual(
    s.all().map((c) => c.entries[0].text),
    ['Original'],
  );
});

test('a shared file with or without text opens a case', async (t) => {
  const s = setup(t, { sources: [CHANNEL] });
  await s.fire();
  const file = { subtype: 'file_share', files: [{ name: 'shot.png' }] };
  s.channels.C1234567 = [
    message(NOW + 1000, { ...file, text: 'See the screenshot' }),
    message(NOW + 2000, { ...file, text: '' }),
    message(NOW + 3000, { ...file, bot_id: 'B1' }),
    message(NOW + 4000, { ...file, user: 'U0CONNECTED' }),
    message(NOW + 5000, { subtype: 'me_message' }),
  ];
  await s.poll();
  assert.deepEqual(
    s.all().map((c) => [c.title, c.entries[0].text]),
    [
      ['See the screenshot', 'See the screenshot'],
      ['Shared a file', 'Shared a file'],
    ],
  );
});

test('slack pages back until the window since the cursor is read', async (t) => {
  const s = setup(t, { sources: [CHANNEL] });
  await s.fire();
  s.reads = [];
  s.pageSize = 2;
  s.channels.C1234567 = [1, 2, 3, 4, 5].map((n) =>
    message(NOW + n * 1000, { text: `m${n}` }),
  );
  await s.poll();
  assert.deepEqual(s.titles().toSorted(), ['m1', 'm2', 'm3', 'm4', 'm5']);
  assert.deepEqual(
    s.reads.map((read) => [read.args.oldest, read.args.latest]),
    [
      [ts(NOW), undefined],
      [ts(NOW), ts(NOW + 4000)],
      [ts(NOW), ts(NOW + 2000)],
    ],
  );
  assert.equal(s.cursor(SL), ts(NOW + 5000));
});

test('the page cap holds the cursor and the next poll carries on', async (t) => {
  const s = setup(t, { sources: [CHANNEL] });
  await s.fire();
  s.pageSize = 1;
  s.channels.C1234567 = Array.from({ length: 25 }, (_, n) =>
    message(NOW + (n + 1) * 1000, { text: `m${n + 1}` }),
  );
  await s.poll();
  assert.equal(s.all().length, 10);
  assert.equal(s.cursor(SL), ts(NOW));
  await s.poll();
  assert.equal(s.all().length, 20);
  assert.equal(s.cursor(SL), ts(NOW));
  await s.poll();
  assert.equal(s.all().length, 25);
  assert.equal(s.cursor(SL), ts(NOW + 25_000));
  // A message sent afterwards is read from the new cursor.
  s.channels.C1234567.push(message(NOW + 30_000, { text: 'later' }));
  await s.poll();
  assert.equal(s.all().length, 26);
});

test('a rate limit between pages resumes there and counts once', async (t) => {
  const s = setup(t, { sources: [CHANNEL] });
  await s.fire();
  s.now = NOW + 72 * HOUR;
  s.pageSize = 2;
  const recent = s.now - HOUR;
  s.channels.C1234567 = [
    message(NOW + 1000),
    message(NOW + 2000),
    message(NOW + 3000),
    message(recent, { text: 'recent' }),
  ];
  s.gate = async (_source, _signal, args) => {
    if (args.latest) throw new ProviderError('Rejected (HTTP 429).');
  };
  await s.fire();
  assert.deepEqual(s.titles(), ['recent']);
  assert.equal(s.cursor(SL), ts(NOW));
  assert.deepEqual(s.intake.skipped(), {});
  s.reads = [];
  s.gate = async () => {};
  await s.poll();
  assert.deepEqual(
    s.reads.map((read) => read.args.latest),
    [ts(NOW + 3000)],
  );
  assert.deepEqual(s.intake.skipped(), { [SL]: 3 });
  assert.equal(s.cursor(SL), ts(recent));
});

test('more to read but no messages leaves the cursor', async (t) => {
  const s = setup(t, { sources: [CHANNEL] });
  await s.fire();
  s.pageSize = 0;
  s.channels.C1234567 = [message(NOW + 1000)];
  await s.poll();
  assert.equal(s.cursor(SL), ts(NOW));
});

test('removing a source forgets it, so adding it again imports nothing', async (t) => {
  const s = setup(t);
  await s.fire();
  s.now = NOW + 72 * HOUR;
  s.views[7] = [ticket(1, NOW + HOUR)];
  s.channels.C1234567 = [message(NOW + HOUR)];
  await s.fire();
  s.sources = [];
  await s.intake.forget([ZD, SL]);
  assert.equal(s.cursor(ZD), undefined);
  assert.equal(s.cursor(SL), undefined);
  assert.deepEqual(s.seen(), []);
  // Arrived while the sources were removed.
  s.views[7] = [ticket(2, s.now)];
  s.channels.C1234567.push(message(s.now));
  s.sources = [VIEW, CHANNEL];
  assert.deepEqual(s.intake.skipped(), {});
  await s.poll();
  await s.poll();
  assert.deepEqual(s.all(), []);
  assert.deepEqual(s.seen(), [2]);
});

test('a source removed and added again during its read imports nothing', async (t) => {
  const s = setup(t);
  await s.fire();
  s.views[7] = [ticket(1, NOW + 1000), ticket(2, NOW + 2000)];
  s.channels.C1234567 = [message(NOW + 1000)];
  const readded = new Set();
  s.gate = async (source) => {
    const key = source === 7 ? ZD : SL;
    const kind = source === 7 ? VIEW : CHANNEL;
    if (readded.has(key)) return;
    readded.add(key);
    s.sources = s.sources.filter((other) => other !== kind);
    await s.intake.forget([key]);
    s.sources = [...s.sources, kind];
  };
  await s.poll();
  assert.deepEqual(s.all(), []);
  assert.equal(s.cursor(ZD), undefined);
  assert.equal(s.cursor(SL), undefined);
  // The next poll is a first check.
  await s.poll();
  await s.poll();
  assert.deepEqual(s.all(), []);
  assert.deepEqual(s.seen(), [1, 2]);
  assert.equal(s.cursor(SL), ts(NOW + 1000));
});

test('429 backs off to at most 10 minutes', async (t) => {
  const s = setup(t);
  await s.fire();
  let fail = () => new ZendeskHttpError(429, 'Zendesk rate limit reached.');
  s.gate = async (source) => {
    if (source === 7 && fail) throw fail();
  };
  const delays = [];
  for (let i = 0; i < 5; i++) {
    await s.poll();
    delays.push(s.timers[0].ms / MINUTE);
    // Slack is a different provider and keeps its own pace.
    assert.equal(s.timers[1].ms, 30_000);
  }
  assert.deepEqual(delays, [2, 4, 8, 10, 10]);
  fail = undefined;
  await s.poll();
  assert.equal(s.timers[0].ms, 60_000);
  for (const error of [
    () => new TypeError('fetch failed'),
    () => new DOMException('timed out', 'TimeoutError'),
  ]) {
    fail = error;
    await s.poll();
  }
  assert.equal(s.timers[0].ms, 240_000);
  fail = () => new ZendeskHttpError(404, 'No such view.');
  await s.poll();
  assert.equal(s.timers[0].ms, 60_000);
  s.gate = async (source) => {
    if (source === 'C1234567')
      throw new ProviderError('The provider rejected the request (HTTP 429).');
  };
  await s.poll();
  assert.equal(s.timers[1].ms, 60_000);
});

test('after a 429 the next poll starts at the source that failed', async (t) => {
  const views = [7, 8, 9].map((id) => ({ ...VIEW, id }));
  const s = setup(t, { sources: views });
  await s.fire();
  s.reads = [];
  s.gate = async (id) => {
    if (id === 8) throw new ZendeskHttpError(429, 'limit');
  };
  await s.poll();
  s.gate = async () => {};
  await s.poll();
  assert.deepEqual(
    s.reads.map((read) => read.view),
    [7, 8, 8, 9, 7],
  );
});

test('one broken source does not block the others', async (t) => {
  const s = setup(t, { sources: [VIEW, { ...VIEW, id: 8 }] });
  await s.fire();
  s.views[8] = [ticket(2, NOW + 1000)];
  s.gate = async (id) => {
    if (id === 7) throw new ZendeskHttpError(404, 'No such view.');
  };
  await s.poll();
  assert.deepEqual(s.tickets(), ['ZD #2']);
});

test('the cursor waits until every item is stored', async (t) => {
  const s = setup(t, { sources: [VIEW] });
  await s.fire();
  s.views[7] = [ticket(2, NOW + 2000), ticket(1, NOW + 1000)];
  const intake = s.cases.intake.bind(s.cases);
  const mock = t.mock.method(s.cases, 'intake', async (request, op) => {
    if (request.ticket === 'ZD #2') throw Error('disk full');
    return intake(request, op);
  });
  await s.poll();
  assert.deepEqual(s.tickets(), ['ZD #1']);
  assert.deepEqual(s.seen(), [1]);
  assert.equal(s.cursor(ZD), iso(NOW));
  mock.mock.restore();
  await s.poll();
  assert.deepEqual(s.tickets(), ['ZD #1', 'ZD #2']);
  assert.deepEqual(s.seen(), [1, 2]);
  assert.equal(s.cursor(ZD), iso(s.now));
});

test('long requests are shortened and keep Slack contact links', async (t) => {
  const s = setup(t);
  await s.fire();
  const email = 'pat.jones@example.com';
  s.views[7] = [
    ticket(1, NOW + 1000, {
      subject: `${'s'.repeat(115)} ${email}`,
      description: `${'d '.repeat(1996)}${email} tail`,
    }),
    ticket(2, NOW + 2000, { subject: '', description: '' }),
  ];
  s.channels.C1234567 = [
    message(NOW + 1000, {
      text: `${'m '.repeat(37)}${email} <mailto:${email}|${email}> <https://x.test/a|${email}>`,
    }),
    message(NOW + 2000, { text: '' }),
  ];
  await s.poll();
  const stored = s.all();
  const [zendesk, slack] = ['ZD', '#'].map((prefix) =>
    stored.filter((c) => c.ticket.startsWith(prefix)),
  );
  assert.equal(stored.length, 4);
  assert.ok(slack[0].entries[0].text.includes(`<mailto:${email}|${email}>`));
  assert.ok(slack[0].entries[0].text.includes(`<https://x.test/a|${email}>`));
  assert.equal(zendesk[0].title.length, 120);
  assert.equal(zendesk[0].entries[0].text.length, 4000);
  assert.deepEqual(
    [zendesk[1].title, zendesk[1].entries[0].text],
    ['Untitled case', 'No description'],
  );
  assert.equal(slack[0].title.length, 80);
  assert.equal(slack[1].entries[0].text, 'No message text');
});

test('only sources of the connected site, team and channels are read', async (t) => {
  const s = setup(t, {
    sources: [
      { ...VIEW, site: 'other' },
      { ...CHANNEL, team: 'T0OTHER1' },
      { ...CHANNEL, id: 'C7654321' },
    ],
  });
  await s.fire();
  await s.poll();
  assert.deepEqual(s.reads, []);
  assert.deepEqual(s.restored, []);
  // No watched source is connected, so the case database is left alone.
  assert.equal(s.cases.store.ready, false);
});

test('a connection that has not restored is restored first', async (t) => {
  const s = setup(t);
  const slack = s.slack;
  s.zendeskState = 'disconnected';
  s.slack = undefined;
  s.zendesk.status = async () => {
    s.zendeskState = 'connected';
  };
  s.connections.status = async () => {
    s.slack = slack;
  };
  await s.fire();
  assert.equal(s.cursor(ZD), iso(NOW));
  assert.equal(s.cursor(SL), ts(NOW));
});

test('nothing is read or written when Autopilot is unavailable', async (t) => {
  const s = setup(t);
  s.available = false;
  await s.fire();
  s.available = true;
  s.switchContext({
    generation: 2,
    accountId: 'a',
    context: { kind: 'team', organizationId: 'o', workspaceId: 'w' },
  });
  await s.fire();
  assert.deepEqual(s.reads, []);
  assert.equal(s.cases.store.ready, false);
  assert.equal(s.timers.length, 4);
});

for (const [name, change] of [
  ['a context change', (s) => s.switchContext()],
  ['a removed source', (s) => (s.sources = [])],
  ['a removed connection', (s) => (s.zendeskState = 'disconnected')],
  ['turning Autopilot off', (s) => (s.available = false)],
]) {
  test(`${name} during a read stores nothing`, async (t) => {
    const s = setup(t, { sources: [VIEW] });
    await s.fire();
    s.views[7] = [ticket(1, NOW + 1000)];
    s.gate = async () => change(s);
    await s.poll();
    assert.equal(s.cases.store.cursor(ZD), iso(NOW));
    assert.deepEqual(s.seen(), []);
    assert.deepEqual(s.cases.store.cases(), []);
    assert.equal(s.timers.length, 4);
  });
}

test('stop cancels timers and the read in flight, and polls never overlap', async (t) => {
  const s = setup(t, { sources: [VIEW] });
  await s.fire();
  s.reads = [];
  s.views[7] = [ticket(1, NOW + 1000)];
  const held = Promise.withResolvers();
  s.gate = () => held.promise;
  s.now += MINUTE;
  const running = s.fire();
  await new Promise(setImmediate);
  assert.equal(s.reads.length, 1);
  s.intake.stop();
  assert.equal(s.reads[0].signal.aborted, true);
  assert.deepEqual(s.timers, []);
  // Started again while the old read has not returned.
  s.intake.start();
  await s.fire();
  assert.equal(s.reads.length, 1);
  held.resolve();
  await running;
  assert.deepEqual(s.all(), []);
  assert.equal(s.timers.length, 4);
  await s.poll();
  assert.deepEqual(s.tickets(), ['ZD #1']);
});

test('closing the window cancels one poll and the next carries on', async (t) => {
  const s = setup(t, { sources: [VIEW] });
  await s.fire();
  s.views[7] = [ticket(1, NOW + 1000)];
  s.gate = async () => s.cases.cancelPending();
  await s.poll();
  assert.deepEqual(s.all(), []);
  s.gate = async () => {};
  await s.poll();
  assert.deepEqual(s.tickets(), ['ZD #1']);
});

test('email intake baselines both providers and deduplicates messages across Gmail labels and polls', async (t) => {
  const s = setup(t, {
    sources: [GMAIL, { ...GMAIL, id: 'Label_2' }, OUTLOOK],
  });
  const requests = [];
  s.connections.mailPage = async (provider, mailbox, folder, window) => {
    requests.push({ provider, mailbox, folder, window });
    if (provider === 'outlook')
      return {
        messages: [
          { id: 'same-id', receivedAt: NOW + 1, subject: 'Outlook case' },
        ],
      };
    return window.page
      ? {
          messages: [
            { id: 'next-id', receivedAt: NOW + 2, subject: 'Second page' },
          ],
        }
      : {
          messages: [
            { id: 'old', receivedAt: NOW, subject: 'Before activation' },
            {
              id: 'same-id',
              receivedAt: NOW + 1,
              subject: 'Gmail case',
              text: 'Write me at user@example.test',
            },
          ],
          next: 'page-2',
        };
  };
  await s.fire();
  assert.deepEqual(requests, []);
  assert.deepEqual(s.all(), []);
  await s.poll();
  await s.poll();
  assert.deepEqual(s.titles().sort(), [
    'Gmail case',
    'Outlook case',
    'Second page',
  ]);
  assert.equal(s.all().find((c) => c.title === 'Gmail case').ticket, 'Gmail');
  assert.equal(
    s.all().find((c) => c.title === 'Gmail case').entries[0].text,
    'Write me at user@example.test',
  );
  assert.ok(requests.some(({ window }) => window.page === 'page-2'));
  assert.ok(
    requests.every(
      ({ provider, mailbox }) =>
        mailbox === (provider === 'gmail' ? GMAIL.mailbox : OUTLOOK.mailbox),
    ),
  );
});

test('email intake retries a failed page without advancing the cursor or duplicating cases', async (t) => {
  const s = setup(t, { sources: [GMAIL] });
  await s.fire();
  const baseline = s.cursor(sourceKey(GMAIL));
  let failed = true;
  s.connections.mailPage = async (_provider, _mailbox, _folder, { page }) => {
    if (page && failed)
      throw new ProviderError('Gmail rejected the request (HTTP 429).');
    return page
      ? { messages: [{ id: 'second', receivedAt: NOW + 2, subject: 'Second' }] }
      : {
          messages: [{ id: 'first', receivedAt: NOW + 1, subject: 'First' }],
          next: 'page-2',
        };
  };
  await s.poll();
  assert.equal(s.cursor(sourceKey(GMAIL)), baseline);
  assert.deepEqual(s.titles(), ['First']);
  failed = false;
  await s.poll();
  assert.notEqual(s.cursor(sourceKey(GMAIL)), baseline);
  assert.deepEqual(s.titles(), ['First', 'Second']);
});

test('email intake rejects a changed mailbox before storing the fetched message', async (t) => {
  const s = setup(t, { sources: [OUTLOOK] });
  await s.fire();
  const baseline = s.cursor(sourceKey(OUTLOOK));
  s.connections.mailPage = async () => {
    s.connections.mailTargets = () => [{ key: GMAIL.mailbox }];
    return {
      messages: [
        { id: 'unexpected', receivedAt: NOW + 1, subject: 'Wrong mailbox' },
      ],
    };
  };
  await s.poll();
  assert.equal(s.cursor(sourceKey(OUTLOOK)), baseline);
  assert.deepEqual(s.all(), []);
});

test('email that arrives between saving the source and its first poll is imported', async (t) => {
  const s = setup(t, { sources: [{ ...GMAIL, since: NOW - 1000 }] });
  s.connections.mailPage = async (_provider, _mailbox, _folder, { after }) => {
    assert.equal(after, NOW - 1000);
    return {
      messages: [
        { id: 'before', receivedAt: NOW - 1001, subject: 'Already there' },
        { id: 'after', receivedAt: NOW - 999, subject: 'Just arrived' },
      ],
    };
  };
  await s.fire();
  assert.deepEqual(s.titles(), ['Just arrived']);
});
