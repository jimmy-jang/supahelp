import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decisionStats,
  insights,
} from '../../../src/main/features/auto-run/insights.ts';
import {
  formatDuration,
  insightsRange,
  resolutionBars,
} from '../../../src/renderer/features/insights/insightsModel.ts';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const START = Date.parse('2026-11-02T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const FROM = iso(START);
const TO = iso(START + 28 * DAY);

// One event, `minutes` after the start of the range.
const event = (caseId, kind, minutes) => ({
  caseId,
  kind,
  at: iso(START + minutes * MIN),
});
// The store returns events oldest first.
const run = (events, from = FROM, to = TO) =>
  insights(
    [...events].sort((a, b) => a.at.localeCompare(b.at)),
    from,
    to,
  );
const resolvedAfter = (id, minutes) => [
  event(id, 'received', 0),
  event(id, 'resolved', minutes),
];

test('selecting a preset scopes Insights to that rolling window', () => {
  const events = [
    event('recent', 'resolved', -12 * 60),
    event('earlier', 'resolved', -10 * 24 * 60),
    event('last-year', 'resolved', -180 * 24 * 60),
    event('older', 'resolved', -366 * 24 * 60),
    event('at-end', 'resolved', 0),
  ];
  for (const [preset, days, expected] of [
    ['Last 24 hours', 1, 1],
    ['Last 7 days', 7, 1],
    ['Last 4 weeks', 28, 2],
    ['Last 12 weeks', 84, 2],
    ['Last 1 year', 365, 3],
  ]) {
    const { from, to } = insightsRange(preset, START);
    assert.equal(from, iso(START - days * DAY));
    assert.equal(to, FROM);
    assert.equal(run(events, from, to).resolved, expected);
  }
});

test('a year of weekly counts is grouped without losing resolved cases', () => {
  const { from, to } = insightsRange('Last 1 year', START);
  const result = run(
    [
      event('latest', 'resolved', -1),
      event('earlier', 'resolved', -50 * 24 * 60),
    ],
    from,
    to,
  );
  const bars = resolutionBars(result.perWeek);
  assert.equal(bars.length, 14);
  assert.equal(bars[0].week, from);
  assert.equal(bars.at(-1).resolved, 1);
  assert.equal(
    bars.reduce((sum, bar) => sum + bar.resolved, 0),
    result.resolved,
  );
});

test('median of fixed events', () => {
  const result = run([8, 2, 6, 4].flatMap((m) => resolvedAfter(`c${m}`, m)));
  assert.equal(result.medianToResolve, 5 * MIN);
  assert.equal(result.resolved, 4);
  // An odd count takes the middle value.
  assert.equal(
    run([2, 4, 9].flatMap((m) => resolvedAfter(`c${m}`, m))).medianToResolve,
    4 * MIN,
  );
});

test('case resolved twice counts once', () => {
  const result = run([
    event('a', 'received', 0),
    event('a', 'resolved', 10),
    event('a', 'reopened', 20),
    // A week later.
    event('a', 'resolved', 8 * 24 * 60),
  ]);
  assert.equal(result.resolved, 1);
  assert.equal(result.reopened, 1);
  // Time to resolve ends at the first Resolved.
  assert.equal(result.medianToResolve, 10 * MIN);
  assert.deepEqual(
    result.perWeek.map((w) => w.resolved),
    [1, 0, 0, 0],
  );
});

test('dismissed excluded', () => {
  const dismissed = [
    event('a', 'received', 0),
    event('a', 'run', 1),
    event('a', 'handed_off', 2),
    event('a', 'resolved', 3),
    event('a', 'reopened', 4),
    // Even when the dismissal falls outside the range.
    event('a', 'dismissed', 60 * 24 * 60),
  ];
  assert.deepEqual(run(dismissed), run([]));
});

test('manual vs auto-run medians split by run event', () => {
  const result = run([
    ...resolvedAfter('auto-1', 10),
    event('auto-1', 'run', 1),
    ...resolvedAfter('auto-2', 20),
    event('auto-2', 'run', 2),
    ...resolvedAfter('hand', 100),
  ]);
  assert.equal(result.medianToResolveAutoRun, 15 * MIN);
  assert.equal(result.medianToResolveManual, 100 * MIN);
  assert.equal(result.medianToResolve, 20 * MIN);
});

test('time to Run and time to hand off', () => {
  const result = run([
    event('a', 'received', 0),
    event('a', 'run', 4),
    // Resume required waits are part of Run -> Handed off.
    event('a', 'resume', 5),
    event('a', 'handed_off', 14),
    event('a', 'handed_off', 90),
    event('b', 'received', 0),
    event('b', 'run', 8),
    event('b', 'handed_off', 12),
  ]);
  assert.equal(result.medianToRun, 6 * MIN);
  assert.equal(result.medianToHandoff, 7 * MIN);
});

test('a time counts in the period where it ends', () => {
  const result = run([
    // Arrived before the range, run and resolved inside it.
    event('early', 'received', -30),
    event('early', 'run', 10),
    event('early', 'handed_off', 12),
    event('early', 'resolved', 30),
    // Everything before the range.
    event('old', 'received', -90),
    event('old', 'run', -80),
    event('old', 'handed_off', -70),
    event('old', 'resolved', -60),
    // Resolved at `to`, which is not included.
    event('late', 'received', 0),
    event('late', 'resolved', 28 * 24 * 60),
  ]);
  assert.equal(result.resolved, 1);
  assert.equal(result.medianToRun, 40 * MIN);
  assert.equal(result.medianToHandoff, 2 * MIN);
  assert.equal(result.medianToResolve, 60 * MIN);
});

test('reopened counts a later reopen of a case resolved in the period', () => {
  const result = run([
    // Reopened after the period ended.
    event('a', 'resolved', 10),
    event('a', 'reopened', 40 * 24 * 60),
    // Reopened before its resolve in the period, not after.
    event('b', 'resolved', -20),
    event('b', 'reopened', -10),
    event('b', 'resolved', 10),
  ]);
  assert.equal(result.resolved, 2);
  assert.equal(result.reopened, 1);
});

test('a case with no received event is resolved but has no times', () => {
  const result = run([event('a', 'run', 1), event('a', 'resolved', 2)]);
  assert.equal(result.resolved, 1);
  assert.equal(result.medianToRun, undefined);
  assert.equal(result.medianToResolve, undefined);
  assert.equal(result.medianToResolveAutoRun, undefined);
  assert.equal(result.medianToResolveManual, undefined);
});

test('resolved per week uses 7-day windows from the start', () => {
  const day = 24 * 60;
  const result = run(
    [
      event('a', 'resolved', 0),
      event('b', 'resolved', 7 * day - 1),
      event('c', 'resolved', 7 * day),
      event('d', 'resolved', 9 * day),
    ],
    FROM,
    iso(START + 10 * DAY),
  );
  assert.deepEqual(result.perWeek, [
    { week: FROM, resolved: 2 },
    { week: iso(START + 7 * DAY), resolved: 2 },
  ]);
  assert.equal(
    result.perWeek.reduce((n, w) => n + w.resolved, 0),
    result.resolved,
  );
  // No events: zero weeks are kept and no median is made up.
  assert.deepEqual(run([]), {
    resolved: 0,
    medianToRun: undefined,
    medianToHandoff: undefined,
    medianToResolve: undefined,
    medianToResolveAutoRun: undefined,
    medianToResolveManual: undefined,
    reopened: 0,
    perWeek: [0, 7, 14, 21].map((d) => ({
      week: iso(START + d * DAY),
      resolved: 0,
    })),
  });
});

test('durations read plainly and no data is a dash', () => {
  assert.equal(formatDuration(undefined), '—');
  assert.equal(formatDuration(0), '0 s');
  assert.equal(formatDuration(45_000), '45 s');
  assert.equal(formatDuration(9 * MIN), '9 min');
  assert.equal(formatDuration(2 * MIN + 40_000), '2 min 40 s');
  assert.equal(formatDuration(168 * MIN), '2.8 h');
  assert.equal(formatDuration(3 * DAY), '3.0 days');
});

test('decisionStats counts outcomes', () => {
  const at = '2026-11-03T10:00:00.000Z';
  const decided = (outcome) => ({
    found: [],
    notDone: [],
    next: 'Refund',
    decision: {
      id: 'd',
      requestType: 'billing',
      conclusion: 'Charged twice',
      confidence: 'high',
      evidence: [],
      notChecked: [],
      options: [],
      ...(outcome && { outcome: { at, ...outcome } }),
    },
  });
  assert.deepEqual(
    decisionStats([
      { found: [], notDone: [], next: 'Reply' },
      decided(),
      decided({ kind: 'accepted', optionId: 'refund' }),
      decided({ kind: 'accepted', optionId: 'refund', hadToDig: true }),
      decided({ kind: 'other', optionId: 'ask' }),
      decided({
        kind: 'declined',
        reason: 'Refunded by phone',
        hadToDig: true,
      }),
    ]),
    {
      handedOff: 6,
      decisionReady: 5,
      accepted: 2,
      other: 1,
      declined: 1,
      hadToDig: 2,
    },
  );
  assert.deepEqual(decisionStats([]), {
    handedOff: 0,
    decisionReady: 0,
    accepted: 0,
    other: 0,
    declined: 0,
    hadToDig: 0,
  });
});
