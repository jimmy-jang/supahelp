import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import { caseAgent } from '../../../src/main/features/cases/agent.ts';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import {
  caseEnvironment,
  caseOperation,
} from '../../support/case-environment.mjs';

// Live activity leaves the saved case workflow stage intact.
test('case status: live from chats/actions, manual Waiting, Resolved sticks', async () => {
  const { environment } = caseEnvironment();
  let emits = 0;
  const cases = new CaseService(
    new CaseStore(':memory:'),
    () => emits++,
    environment,
  );
  const op = () => caseOperation(environment.context());
  const id = await cases.create(
    { id: 'chat-1', title: 'Refund', messages: [] },
    op(),
  );
  const live = { actions: [], chats: [{ id: 'chat-1', status: 'idle' }] };
  cases.liveInputs = () => live;
  const shown = () => cases.snapshot().cases.find((c) => c.id === id).status;

  assert.equal(shown(), 'new');
  cases.setStatus(id, 'wcust', op());
  assert.equal(shown(), 'wcust');
  assert.throws(() => cases.setStatus(id, 'appr', op()), /invalid-case-status/);

  live.chats = [{ id: 'chat-1', status: 'running' }];
  assert.equal(shown(), 'run');
  assert.equal(cases.snapshot().cases[0].workflowStatus, 'wcust');
  live.chats = [{ id: 'chat-1', status: 'idle', error: 'boom' }];
  assert.equal(shown(), 'fail');
  live.actions = [
    { chatId: 'other', source: { caseId: id }, status: 'unknown' },
  ];
  assert.equal(shown(), 'unk');
  live.actions.push({ chatId: 'chat-1', status: 'pending' });
  assert.equal(shown(), 'appr');
  // Stored status is untouched, so Resolve's change checks don't see it.
  assert.equal(cases.read(id, op()).status, 'wcust');

  // refresh() re-sends only when a live input changed.
  emits = 0;
  cases.refresh();
  cases.refresh();
  assert.equal(emits, 1);

  live.actions = [];
  live.chats = [];
  cases.store.setResolved(id, true, new Date().toISOString());
  live.chats = [{ id: 'chat-1', status: 'running' }];
  assert.equal(shown(), 'done');
  assert.throws(() => cases.setStatus(id, 'weng', op()), /case-resolved/);
});

test('case agent changes only permitted manual statuses', async () => {
  const { environment } = caseEnvironment();
  const cases = new CaseService(
    new CaseStore(':memory:'),
    () => {},
    environment,
  );
  const op = caseOperation(environment.context());
  const id = await cases.create(
    { id: 'chat-1', title: 'Test', messages: [] },
    op,
  );
  const agent = caseAgent(cases, 'chat-1', op);
  for (const status of ['inv', 'wcust', 'weng', 'fix', 'verify', 'ready']) {
    const result = await agent.call('set_case_status', { status });
    assert.equal(result.isError, undefined, result.content[0].text);
    assert.equal(JSON.parse(result.content[0].text).pendingSync, false);
    assert.equal(cases.read(id, op).status, status);
  }
  const invalid = await agent.call('set_case_status', { status: 'done' });
  assert.equal(invalid.isError, true);
  assert.equal(cases.read(id, op).status, 'ready');
});
