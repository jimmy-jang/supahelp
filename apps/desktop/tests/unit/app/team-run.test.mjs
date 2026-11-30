import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composerState } from '../../../src/contracts/cases.ts';
import {
  chatElsewhere,
  claimControls,
  countCases,
  filterLabel,
  groupCases,
  lockReason,
  openOnCard,
  raceBanner,
  runInfo,
  runLine,
  runLogTools,
  shownStatus,
} from '../../../src/renderer/features/cases/casesModel.ts';
import {
  optionError,
  sourcesHeading,
} from '../../../src/renderer/features/settings/autoRunModel.ts';
import { personRows } from '../../../src/renderer/features/insights/insightsModel.ts';

const MINUTE = 60_000;
const now = Date.parse('2026-11-30T10:00:00.000Z');
const ago = (ms) => new Date(now - ms).toISOString();
const record = (status, extra = {}) => ({
  id: status,
  title: `Case ${status}`,
  ticket: 'ZD #1',
  customer: { name: '', confirmed: false },
  status,
  fromSource: true,
  ownerId: status === 'new' ? null : 'sam',
  ownerName: status === 'new' ? undefined : 'Sam Lee',
  chatIds: [],
  entries: [],
  ...extra,
});

test('runLine shows stale after 12 minutes', () => {
  const running = (ms) => record('running', { runStartedAt: ago(ms) });
  assert.equal(runLine(running(MINUTE), now), "On Sam's Mac");
  assert.equal(runLine(running(12 * MINUTE), now), "On Sam's Mac");
  assert.equal(
    runLine(running(12 * MINUTE + 1), now),
    "On Sam's Mac · started 12 min ago, not finished",
  );
  assert.equal(
    runLine(running(25 * MINUTE + 59_000), now),
    "On Sam's Mac · started 25 min ago, not finished",
  );
  assert.equal(runLine(record('running'), now), "On Sam's Mac");
});

test('non-owner sees the synced hand-off card', () => {
  const c = record('handoff', {
    runStartedAt: ago(MINUTE),
    runDevice: { id: 'd1', name: "Sam's MacBook Air" },
    handoff: { found: ['Two charges'], notDone: [], next: 'Reply' },
    runLog: [
      { tool: 'zendesk/get_ticket', at: ago(MINUTE), device: 'Air' },
      { tool: 'supahelp-case/read_case', at: ago(MINUTE) },
      { tool: 'new_relic/query', at: ago(MINUTE) },
      { tool: 'zendesk/search', at: ago(MINUTE) },
    ],
  });
  // The chat is not on this Mac: say whose it is on.
  assert.equal(chatElsewhere(c, []), "The investigation chat is on Sam's Mac");
  // Its run chat here, so nothing to say.
  assert.equal(
    chatElsewhere({ ...c, chatIds: ['r'] }, [{ id: 'r', autoRun: true }]),
    undefined,
  );
  // A chat started here by hand is not the investigation chat.
  assert.ok(chatElsewhere({ ...c, chatIds: ['m'] }, [{ id: 'm' }]));
  // Never ran: there is no investigation chat anywhere.
  assert.equal(chatElsewhere(record('handoff'), []), undefined);
  // After a hand-off the new owner's Mac never held the run.
  assert.equal(
    chatElsewhere(
      {
        ...c,
        runDevice: undefined,
        collaborationChanges: [{ type: 'handoff', at: ago(0) }],
      },
      [],
    ),
    'The investigation chat is on another Mac',
  );
  // A hand-off before the run started says nothing about where it ran.
  assert.equal(
    chatElsewhere(
      {
        ...c,
        runDevice: undefined,
        collaborationChanges: [{ type: 'handoff', at: ago(2 * MINUTE) }],
      },
      [],
    ),
    "The investigation chat is on Sam's Mac",
  );
  assert.deepEqual(runLogTools(c.runLog), {
    title: 'Checked 2 tools',
    items: [
      { logo: 'zendesk', tool: 'get_ticket', at: ago(MINUTE) },
      { logo: 'new-relic', tool: 'query', at: ago(MINUTE) },
      { logo: 'zendesk', tool: 'search', at: ago(MINUTE) },
    ],
  });
  assert.equal(runLogTools(undefined), undefined);
});

test('T21: a writer who does not own a case is locked only where everyone is', () => {
  const as = (c, extra = {}) =>
    lockReason(c, {
      team: true,
      me: 'priya',
      runsOn: true,
      canWrite: true,
      ...extra,
    });
  // The writer's lock is main's composer rule, status by status and owner or not.
  for (const status of [
    'new',
    'queued',
    'running',
    'resume',
    'handoff',
    'inv',
    'wcust',
    'done',
    'dismissed',
  ])
    for (const runsOn of [true, false])
      for (const me of ['sam', 'priya'])
        assert.equal(
          !!as(record(status), { me, runsOn }),
          composerState(record(status), runsOn).locked,
          `${status} ${me} ${runsOn}`,
        );
  assert.equal(as(record('handoff')), undefined);
  assert.equal(as(record('new')), 'Run this request to start.');
  assert.equal(
    as(record('running')),
    'Supahelp is investigating. The chat opens when it hands off.',
  );
  // Only the owner can resume, so others are told whose case it is.
  assert.equal(as(record('resume')), 'Sam Lee owns this case.');
  assert.equal(
    as(record('resume'), { me: 'sam' }),
    'Resume the case, or wait for the limit to reset.',
  );
  // A viewer stays read-only on someone else's case.
  assert.equal(
    as(record('handoff'), { canWrite: false }),
    'Sam Lee owns this case.',
  );
  assert.equal(
    as(record('handoff', { fromSource: false }), { canWrite: false }),
    undefined,
  );
  assert.equal(
    as(record('handoff'), { team: false, me: 'local', canWrite: false }),
    undefined,
  );
});

test('T21: who opens on the card, and who gets Continue', () => {
  const ran = record('handoff', { runStartedAt: ago(MINUTE), handoff: {} });
  const open = (c, extra = {}, chats = []) =>
    openOnCard(c, chats, {
      team: true,
      me: 'priya',
      runsOn: true,
      canWrite: true,
      ...extra,
    });
  const line = "The investigation chat is on Sam's Mac";
  // A teammate: the card, no empty chat, and Continue without being assigned.
  assert.deepEqual(open(ran), { line, stays: true, canContinue: true });
  // The owner on another Mac: the same.
  assert.deepEqual(open(ran, { me: 'sam' }), {
    line,
    stays: true,
    canContinue: true,
  });
  assert.deepEqual(open(ran, { canWrite: false }), {
    line,
    stays: true,
    canContinue: false,
  });
  // Handed off before it ran: no chat anywhere, still Continue for a teammate.
  const never = record('handoff', { handoff: {} });
  assert.deepEqual(open(never), {
    line: undefined,
    stays: true,
    canContinue: true,
  });
  // The owner's own case with no chat anywhere opens as any case does.
  assert.equal(open(never, { me: 'sam' }).stays, false);
  // Once a chat is here, it opens.
  assert.equal(
    open({ ...ran, chatIds: ['m'] }, {}, [{ id: 'm' }]).stays,
    false,
  );
  // Locked statuses stay on the card without Continue.
  assert.deepEqual(open(record('resume')), {
    line: undefined,
    stays: true,
    canContinue: false,
  });
  assert.equal(open(ran, { team: false, me: 'local' }).stays, false);
  assert.equal(open({ ...ran, fromSource: false }).stays, false);
});

test('Settings strings a team reaches never say your', () => {
  const code = 'zendesk-views-unavailable';
  assert.match(optionError(code, false), /Your Zendesk connection still works/);
  assert.match(optionError(code, true), /The Zendesk connection still works/);
  for (const each of ['zendesk-reconnect', 'zendesk-views-forbidden', code])
    assert.doesNotMatch(optionError(each, true), /\b(you|your|my|me)\b/i);
  assert.equal(optionError('Something else.', true), 'Something else.');
  assert.equal(sourcesHeading(false), 'Your sources');
  assert.equal(sourcesHeading(true), 'Sources');
});

test('assigned filter shows only my open cases', () => {
  const cases = [
    record('new'),
    record('handoff'),
    record('running', { id: 'mine-running', ownerId: 'me' }),
    record('done', { id: 'mine-done', ownerId: 'me' }),
    record('dismissed', { id: 'mine-dismissed', ownerId: 'me' }),
    record('wcust', { id: 'mine-waiting', ownerId: 'me' }),
  ];
  assert.deepEqual(
    groupCases(cases, 'mine', '', 'me').flatMap((g) =>
      g.cases.map((c) => c.id),
    ),
    ['mine-running', 'mine-waiting'],
  );
  assert.equal(countCases(cases, 'me').mine, 2);
  assert.equal(countCases(cases).mine, 0);
  assert.equal(filterLabel('mine', 'Jimmy Chang'), 'Assigned to Jimmy');
  assert.equal(filterLabel('handoff', 'Jimmy Chang'), 'Handed off');
});

test('claim controls per role, owner and flag', () => {
  const on = (c, extra = {}) =>
    claimControls(c, {
      team: true,
      available: true,
      canWrite: true,
      me: 'me',
      ...extra,
    });
  const none = { run: false, resume: false, assignNew: false, stopRun: false };
  assert.deepEqual(on(record('new')), { ...none, run: true });
  // A viewer, Auto run off, or an answer not in yet.
  assert.deepEqual(on(record('new'), { canWrite: false }), none);
  assert.deepEqual(on(record('new'), { available: undefined }), none);
  // T14: while off, an unowned New case can be assigned.
  assert.deepEqual(on(record('new'), { available: false }), {
    ...none,
    assignNew: true,
  });
  assert.deepEqual(
    on(record('new'), { available: false, canWrite: false }),
    none,
  );
  // Run and Dismiss only while nobody owns it.
  assert.deepEqual(on(record('new', { ownerId: 'me' })), none);
  assert.deepEqual(on(record('new', { fromSource: false })), none);
  // Personal owns its New cases from the start.
  assert.deepEqual(
    on(record('new', { ownerId: 'local' }), { team: false, me: 'local' }),
    { ...none, run: true },
  );
  // Resume is the owner's; T15 lets the owner pick themselves to stop a run.
  assert.deepEqual(on(record('resume')), none);
  assert.deepEqual(on(record('resume', { ownerId: 'me' })), {
    ...none,
    resume: true,
    stopRun: true,
  });
  for (const status of ['queued', 'running']) {
    assert.deepEqual(on(record(status, { ownerId: 'me' })), {
      ...none,
      stopRun: true,
    });
    // Stopping needs no flag, but it is never someone else's.
    assert.equal(
      on(record(status, { ownerId: 'me' }), { available: false }).stopRun,
      true,
    );
    assert.deepEqual(on(record(status)), none);
  }
  assert.deepEqual(on(record('handoff', { ownerId: 'me' })), none);
});

test('a team New case that was assigned is a case like any other (T14)', () => {
  const assigned = record('new', { ownerId: 'sam', ownerName: 'Sam Lee' });
  assert.equal(shownStatus(assigned), 'inv');
  assert.deepEqual(composerState(assigned, true), { locked: false });
  assert.equal(shownStatus(record('new')), 'new');
  assert.equal(composerState(record('new'), true).locked, true);
  const personal = record('new', { ownerId: 'local' });
  assert.equal(shownStatus(personal), 'new');
  assert.equal(composerState(personal, true).locked, true);
});

test('the race banner names the winner and never says you', () => {
  assert.deepEqual(raceBanner('Sam Lee'), [
    'Sam Lee started this first.',
    "The case is Sam's now and opens read-only.",
  ]);
  assert.ok(!/\byou\b/i.test(raceBanner('Jimmy Chang').join(' ')));
});

test('a team Run line names the device only while the run is on it', () => {
  const device = { id: 'd', name: "Sam's MacBook Air" };
  const runLog = [{ tool: 'zendesk/x', at: ago(0), device: 'Old Mac' }];
  const line = (status, extra) =>
    runInfo(record(status, { runStartedAt: ago(0), ...extra }), true);
  assert.equal(
    line('queued', { runDevice: device }),
    "Queued on Sam's MacBook Air",
  );
  assert.equal(
    line('running', { runDevice: device }),
    "Running on Sam's MacBook Air",
  );
  assert.equal(
    line('handoff', { runDevice: device, runLog }),
    'Ran on Old Mac',
  );
  assert.equal(line('inv', { runDevice: device }), 'Ran');
  assert.equal(runInfo(record('handoff'), true), 'Not run');
});

test('team insights rows per person', () => {
  assert.deepEqual(
    personRows([
      {
        accountId: 'a',
        name: 'Sam Lee',
        runs: 34,
        resolved: 33,
        medianToRun: 6 * MINUTE,
        medianToHandoff: 170_000,
        medianToResolve: 3 * 60 * MINUTE,
        reopened: 2,
      },
      { accountId: 'b', name: '', runs: 0, resolved: 0, reopened: 0 },
    ]),
    [
      {
        id: 'a',
        name: 'Sam Lee',
        cells: ['34', '33', '6 min', '2 min 50 s', '3.0 h', '2'],
      },
      { id: 'b', name: 'Teammate', cells: ['0', '0', '—', '—', '—', '0'] },
    ],
  );
});

test('a dismissed team case is read-only for everyone', () => {
  const dismissed = record('dismissed');
  for (const runsOn of [true, false]) {
    // Main's rule (openToChat, cases:resume): the same function.
    assert.deepEqual(composerState(dismissed, runsOn), {
      locked: true,
      reason: 'This case was dismissed.',
    });
    // Personal is as before.
    assert.deepEqual(
      composerState(record('dismissed', { ownerId: 'local' }), runsOn),
      { locked: false },
    );
    for (const me of ['sam', 'priya']) {
      const who = { team: true, me, runsOn, canWrite: true };
      assert.ok(lockReason(dismissed, who));
      const opened = openOnCard(dismissed, [], who);
      assert.equal(opened.stays, true);
      assert.equal(opened.canContinue, false);
    }
  }
});
