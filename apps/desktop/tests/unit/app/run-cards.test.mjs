import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composerState, latestRunChat } from '../../../src/contracts/cases.ts';
import {
  handoffTitle,
  limitTitle,
  sourceName,
} from '../../../src/renderer/features/cases/casesModel.ts';

const source = (status, extra = {}) => ({
  status,
  fromSource: true,
  chatIds: [],
  ...extra,
});

test('composer is locked while new, queued, running and resume', () => {
  const investigating =
    'Supahelp is investigating. The chat opens when it hands off.';
  for (const [status, reason] of [
    ['new', 'Run this request to start.'],
    ['queued', investigating],
    ['running', investigating],
    ['resume', 'Resume the case, or wait for the limit to reset.'],
  ])
    assert.deepEqual(composerState(source(status), true), {
      locked: true,
      reason,
    });
});

test('composer opens at handoff', () => {
  for (const status of ['handoff', 'inv', 'done', 'dismissed'])
    assert.deepEqual(composerState(source(status), true), { locked: false });
});

test('a manual case is never locked', () => {
  for (const status of ['new', 'queued', 'running', 'resume'])
    assert.deepEqual(composerState({ status, chatIds: [] }, true), {
      locked: false,
    });
});

test('without Autopilot a source case is locked only while a run holds it', () => {
  for (const status of ['new', 'queued', 'resume', 'handoff'])
    assert.deepEqual(composerState(source(status), false), { locked: false });
  assert.equal(composerState(source('running'), false).locked, true);
});

test('a source case opens on its newest run chat', () => {
  const chats = [
    { id: 'mine' },
    { id: 'second', autoRun: true },
    { id: 'first', autoRun: true },
  ];
  const c = source('handoff', { chatIds: ['first', 'second', 'mine'] });
  assert.equal(latestRunChat(c, chats), 'second');
  assert.equal(latestRunChat(source('new'), chats), undefined);
  assert.equal(
    latestRunChat(source('handoff', { chatIds: ['mine', 'gone'] }), chats),
    undefined,
  );
});

test('the limit card names the provider and whose Mac', () => {
  assert.equal(
    limitTitle('claude', 'Sam Lee'),
    "Stopped at the Claude usage limit on Sam's Mac",
  );
  assert.equal(
    limitTitle('chatgpt', undefined),
    'Stopped at the ChatGPT usage limit on this Mac',
  );
  assert.equal(
    limitTitle(undefined, ''),
    "Stopped at the model's usage limit on this Mac",
  );
});

test('the hand-off title says why a run stopped early', () => {
  assert.equal(handoffTitle({}), 'Investigation finished');
  assert.equal(
    handoffTitle({
      stoppedReason: 'closed',
      stoppedDetail: 'Closed in Zendesk',
    }),
    'Stopped early: Closed in Zendesk',
  );
  assert.equal(
    handoffTitle({ stoppedReason: 'time-limit' }),
    'Stopped early: 20 minute limit',
  );
});

test('the source name follows the ticket', () => {
  assert.equal(sourceName({ ticket: 'ZD #12' }), 'Zendesk');
  assert.equal(sourceName({ ticket: '#support' }), 'Slack');
});
