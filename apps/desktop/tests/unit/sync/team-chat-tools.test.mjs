import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import { caseAgent } from '../../../src/main/features/cases/agent.ts';
import { ResolveService } from '../../../src/main/features/cases/resolve.ts';
import { PlaybookService } from '../../../src/main/features/playbooks/service.ts';
import { playbookAgent } from '../../../src/main/features/playbooks/agent.ts';
import { TeamDocuments } from '../../../src/main/features/sync/documents.ts';
import { caseOperation } from '../../support/case-environment.mjs';

test('Team chat customer and question tools use the attached case and preserve the pending answer workflow', async () => {
  const accountId = randomUUID();
  const context = {
    generation: 1,
    accountId,
    context: { kind: 'team', workspaceId: 'workspace' },
  };
  const cases = new CaseService({}, () => {}, {
    context: () => context,
    assertContext: (stamp) => assert.deepEqual(stamp, context),
  });
  const question = {
    id: randomUUID(),
    section: 'questions',
    pill: 'Open',
    version: 1,
  };
  const record = {
    id: randomUUID(),
    workspaceId: 'workspace',
    ownerId: accountId,
    title: 'Invoice retry',
    status: 'inv',
    entries: [question],
    changes: [],
    chatIds: [],
  };
  const customer = { id: randomUUID(), name: 'Pat' };
  const other = {
    id: randomUUID(),
    documentId: randomUUID(),
    text: 'Other case',
  };
  const teammate = {
    id: randomUUID(),
    documentId: record.id,
    entryId: randomUUID(),
    base: 1,
    enrollment: 'different',
  };
  let linked;
  let pending;
  const transport = {
    customers: async (_workspace, caseId) => {
      assert.equal(caseId, record.id);
      return {
        customers: [customer],
        canWrite: true,
        links: linked ? [{ caseId, customerId: linked }] : [],
      };
    },
    saveCustomer: async (_workspace, caseId, selection) => {
      assert.equal(caseId, record.id);
      linked = selection.customerId;
      return { linked: true };
    },
    holdAnswer: async (_workspace, candidate) => {
      pending = candidate;
    },
    checkAnswer: async (_workspace, id, text) => {
      assert.equal(id, pending.id);
      question.answer = text;
      question.pill = 'Answered';
      pending = undefined;
    },
    cancelAnswer: async (_workspace, id) => {
      assert.equal(id, pending.id);
      pending = undefined;
    },
  };
  const sync = {
    assertContext: (stamp) => assert.deepEqual(stamp, context),
    guard: () => ({ accountId, enrollment: 'test' }),
    cases: () => [record],
    outbox: () => [],
    caseRecord: (id) => (id === record.id ? record : undefined),
    sync: async () => {},
    onlineFor: (_context, fn) =>
      fn(transport, 'workspace', new AbortController().signal),
    collaboration: async () => ({
      candidates: [other, teammate, ...(pending ? [pending] : [])],
    }),
    collaborate: async (command) => {
      assert.equal(command.caseId, record.id);
      assert.equal(command.entryId, question.id);
      assert.equal(command.base, question.version);
      question.recipientId = command.recipientId;
      question.version++;
    },
  };
  cases.team = new TeamDocuments(sync, cases);
  cases.teamChats = { get: () => record.id, chats: () => ['chat'] };
  const agent = caseAgent(cases, 'chat', caseOperation(context));
  const call = async (name, args) => {
    const result = await agent.call(name, args);
    assert.equal(result.isError, undefined, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };

  assert.deepEqual(
    (await call('find_case_customers', { query: 'Pat' })).matches,
    [customer],
  );
  assert.deepEqual(
    await call('set_case_customer', { customerId: customer.id }),
    { linked: true },
  );
  assert.deepEqual((await call('find_case_customers', {})).linked, customer);
  await call('assign_case_question', {
    entryId: question.id,
    version: 1,
    recipientId: accountId,
  });
  assert.equal(
    (
      await agent.call('submit_case_answer', {
        entryId: question.id,
        version: 1,
        text: 'Stale',
      })
    ).isError,
    true,
  );
  const answer = {
    entryId: question.id,
    version: 2,
    text: 'Confirmed by pat@example.test',
  };
  const { answerId } = await call('submit_case_answer', answer);
  assert.equal(question.pill, 'Open');
  assert.equal(pending.text, 'Confirmed by pat@example.test');
  assert.deepEqual(await call('list_case_answers', {}), {
    answers: [
      { id: teammate.id, entryId: teammate.entryId, version: 1 },
      { id: answerId, entryId: question.id, version: 2 },
    ],
  });
  assert.equal(
    (await agent.call('cancel_case_answer', { answerId: teammate.id })).isError,
    true,
  );
  assert.equal(
    (await agent.call('publish_case_answer', { answerId: other.id })).isError,
    true,
  );
  await call('cancel_case_answer', { answerId });
  const next = await call('submit_case_answer', answer);
  await call('publish_case_answer', { answerId: next.answerId });
  assert.equal(question.pill, 'Answered');
  assert.equal(question.answer, 'Confirmed by pat@example.test');
});

test('team chat can create and edit shared cases and Playbooks', async () => {
  const context = {
    generation: 1,
    accountId: 'member',
    context: { kind: 'team', workspaceId: 'workspace' },
  };
  const cases = new CaseService({}, () => {}, {
    context: () => context,
    assertContext: (stamp) => assert.deepEqual(stamp, context),
  });
  const records = [],
    books = [],
    drafts = [],
    queued = [];
  const sync = {
    guard: () => ({ workspaceId: 'workspace', accountId: 'member' }),
    sync: async () => {},
    prepareRead: async () => {},
    cases: () => records,
    assertContext() {},
    caseRecord: (id) => records.find((record) => record.id === id),
    book: (id) => books.find((record) => record.id === id),
    books: () => books,
    documents: () => [],
    document: () => ({ version: 2, generation: 1 }),
    resolutionDrafts: () => drafts,
    saveResolutionDraft: (draft) => drafts.push(draft),
    queue(type, id, fields) {
      queued.push(type);
      if (type === 'create-case')
        records.push({
          id,
          number: 1,
          title: fields.title,
          status: 'inv',
          workspaceId: 'workspace',
          ownerId: 'member',
          syncState: 'Synced',
          entries: [],
          changes: [],
          updatedAt: '2026-11-18',
        });
      return { id: `change-${queued.length}` };
    },
    saveDraft(record) {
      const at = books.findIndex((b) => b.id === record.id);
      if (at >= 0) books[at] = record;
      else books.push(record);
    },
  };
  cases.team = new TeamDocuments(sync, cases);
  const links = new Map();
  cases.teamChats = {
    get: (chatId) => links.get(chatId),
    link: (chatId, caseId) => links.set(chatId, caseId),
    chats: (caseId) =>
      [...links].filter(([, c]) => c === caseId).map(([id]) => id),
  };
  const op = caseOperation(context);

  const kase = caseAgent(cases, 'chat-1', op);
  assert.ok(kase, 'case tools are offered in team chat');
  const created = await kase.call('create_case', { title: 'Refund stuck' });
  assert.equal(created.isError, undefined, created.content[0].text);
  assert.equal(cases.caseForChat('chat-1'), records[0].id);
  const entry = await kase.call('add_entry', {
    section: 'summary',
    kind: 'text',
    text: 'Refund never arrives',
  });
  assert.equal(entry.isError, undefined, entry.content[0].text);
  assert.deepEqual(queued, ['create-case', 'entry']);

  const service = new PlaybookService(cases, cases.store.books, () => {});
  const offers = [];
  const agent = playbookAgent(service, [], op, {
    focus: () => undefined,
    caseId: () => cases.caseForChat('chat-1'),
    userText: () => 'Create a Playbook for refunds',
    offer: (action) => offers.push(action.kind),
  });
  assert.ok(agent.tools.some((t) => t.name === 'save_playbook_draft'));
  const saved = await agent.call('save_playbook_draft', {
    title: 'Refunds',
    markdown: 'Check the Stripe refund status.',
  });
  assert.equal(saved.isError, undefined, saved.content[0].text);
  assert.equal(books[0].workspaceId, 'workspace');
  assert.deepEqual(offers, ['saved']);

  const resolve = new ResolveService(cases, service, () => false);
  let review;
  const resolution = caseAgent(cases, 'chat-1', op, {
    resolve,
    offer: (draft) => {
      review = draft;
    },
  });
  assert.equal((await resolution.call('read_case', {})).isError, undefined);
  const draft = await resolution.call('save_resolution_draft', {
    text: 'Retry guard tested by alex@example.test',
    version: 0,
  });
  assert.equal(draft.isError, undefined, draft.content[0].text);
  assert.equal(drafts[0].id, review.id);
  assert.equal(drafts[0].text, 'Retry guard tested by alex@example.test');
  assert.equal(records[0].status, 'inv');
});
