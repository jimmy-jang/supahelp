import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatService } from '../src/main/features/chat/service.ts';
import { ChatStore } from '../src/main/platform/chat-store.ts';

const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(value),
  decryptString: (bytes) => bytes.toString(),
};
async function settled(service, id) {
  for (let i = 0; i < 100; i++) {
    if (service.snapshot().chats.find((c) => c.id === id)?.status === 'idle')
      return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail('Reply did not settle');
}

test('chat history, titles and deletions survive window close and storage reopen', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'chat-history-'));
  let store;
  t.after(async () => {
    store?.close();
    await rm(directory, { recursive: true, force: true });
  });
  const prompts = [];
  const provider = {
    open: () => ({
      async *reply(text) {
        prompts.push(text);
        yield { type: 'text', text: 'Saved reply' };
      },
      close() {},
    }),
  };
  store = await ChatStore.open(directory, 'local-chats', encryption);
  let chats = new ChatService(provider, () => {}, store);
  const id = chats.send({ text: 'Keep my conversation' });
  await settled(chats, id);
  chats.rename(id, 'Saved title', 'Keep my conversation');
  chats.setPlaybooks(id, ['published-playbook']);
  const removed = chats.createLocalChat('Remove me');
  chats.remove(removed);
  const before = chats.snapshot().chats;
  await chats.close();
  assert.deepEqual(
    chats.snapshot().chats,
    before,
    'closing the window must keep history',
  );
  store.close();
  store = await ChatStore.open(directory, 'local-chats', encryption);
  chats = new ChatService(provider, () => {}, store);
  assert.deepEqual(chats.snapshot().chats, before);
  chats.send({ chatId: id, text: 'Continue after restart' });
  await settled(chats, id);
  assert.match(prompts.at(-1), /Keep my conversation/);
  assert.match(prompts.at(-1), /Saved reply/);
  assert.equal(chats.snapshot().chats[0].messages.length, 4);
  await chats.close();
});

for (const [storeName, moduleName] of [
  ['ChatStore', 'chat-store'],
  ['TeamStore', 'team-store'],
])
  test(`an abruptly terminated ${storeName} process retains partial chat text and restarts idle`, async (t) => {
    const { spawn } = await import('node:child_process');
    const directory = await mkdtemp(join(tmpdir(), 'chat-crash-'));
    const program = `
    import {ChatService} from ${JSON.stringify(new URL('../src/main/features/chat/service.ts', import.meta.url).href)};
    import {${storeName}} from ${JSON.stringify(new URL(`../src/main/platform/${moduleName}.ts`, import.meta.url).href)};
    const store = await ${storeName}.open(process.argv[1], 'local-chats', {
      isEncryptionAvailable:()=>true, encryptString:v=>Buffer.from(v), decryptString:b=>b.toString()
    });
    const service = new ChatService({open:()=>({
      async *reply() { yield {type:'text',text:'Partial reply'}; await new Promise(()=>{}); }, close(){}
    })}, snapshot=>{
      if(snapshot.chats[0]?.messages[1]?.text === 'Partial reply') console.log('saved');
    }, store);
    service.send({text:'Survive a crash'});
    setInterval(()=>{},1000);
  `;
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', program, directory],
      {
        env: { ...process.env, SUPAHELP_DISABLE_SUBSCRIPTIONS: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const closed = new Promise((resolve) => child.once('close', resolve));
    let store;
    t.after(async () => {
      child.kill('SIGKILL');
      await closed;
      store?.close();
      await rm(directory, { recursive: true, force: true });
    });
    await new Promise((resolve, reject) => {
      child.stdout.once('data', resolve);
      child.once('error', reject);
      child.once('exit', () => reject(Error('Process exited before saving')));
    });
    child.kill('SIGKILL');
    await closed;
    store = await ChatStore.open(directory, 'local-chats', encryption);
    const chats = new ChatService(
      { open: () => assert.fail('must not resume a provider on startup') },
      () => {},
      store,
    );
    const chat = chats.snapshot().chats[0];
    assert.equal(chat.messages[0].text, 'Survive a crash');
    assert.equal(chat.messages[1].text, 'Partial reply');
    assert.equal(chat.status, 'idle');
    assert.equal(chat.step, undefined);
    assert.match(chat.notice, /interrupted/);
    await chats.close();
  });

test('storage errors keep visible history and report failure instead of crashing a reply', async () => {
  const store = {
    list: () => [],
    put: () => {
      throw Error('disk full');
    },
    remove: () => {
      throw Error('disk full');
    },
  };
  const chats = new ChatService(
    {
      open: () => ({
        async *reply() {
          yield { type: 'text', text: 'Still visible' };
        },
        close() {},
      }),
    },
    () => {},
    store,
  );
  const id = chats.send({ text: 'Keep this' });
  await settled(chats, id);
  assert.match(chats.snapshot().chats[0].error, /history could not be saved/);
  assert.throws(() => chats.remove(id), /chat-storage/);
  assert.equal(chats.snapshot().chats[0].messages[1].text, 'Still visible');
  await chats.close();
});

test('a saved clarification survives restart and a choice can only be submitted once', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'chat-clarification-'));
  let store;
  let chats;
  t.after(async () => {
    await chats?.close();
    store?.close();
    await rm(directory, { recursive: true, force: true });
  });
  const prompts = [];
  const question = {
    id: 'draft-kind',
    question: 'Which draft?',
    options: ['Customer reply', 'Case Resolution'],
  };
  const provider = {
    open: (_options, id) => ({
      async *reply(text) {
        prompts.push(text);
        if (text.endsWith('\n\nPrepare a draft'))
          chats.chatWork(id, { clarification: question });
        yield { type: 'text', text: 'Ready' };
      },
      close() {},
    }),
  };
  store = await ChatStore.open(directory, 'local-chats', encryption);
  chats = new ChatService(provider, () => {}, store);
  const id = chats.send({ text: 'Prepare a draft' });
  await settled(chats, id);
  await chats.close();
  store.close();
  store = await ChatStore.open(directory, 'local-chats', encryption);
  chats = new ChatService(provider, () => {}, store);
  assert.deepEqual(chats.snapshot().chats[0].clarification, {
    ...question,
    replyIndex: 1,
  });
  const choice = {
    chatId: id,
    text: 'Customer reply',
    clarificationId: question.id,
  };
  chats.send(choice);
  await settled(chats, id);
  assert.match(prompts.at(-1), /Which draft/);
  assert.match(prompts.at(-1), /Current user message:\nCustomer reply$/);
  assert.equal(chats.snapshot().chats[0].clarification, undefined);
  assert.equal(
    chats.snapshot().chats[0].messages.at(-2).question,
    question.question,
  );
  assert.throws(() => chats.send(choice), /already been answered/);
});

test('response cards keep their reply when later turns write more cards and the chat reopens', async () => {
  let saved;
  const store = {
    list: () => (saved ? [structuredClone(saved)] : []),
    put: (_key, record) => {
      saved = structuredClone(record);
    },
  };
  let chats;
  const provider = {
    open: (_options, id) => ({
      async *reply(_text, _signal, _files, userText) {
        if (userText !== 'Unrelated follow-up') {
          chats.chatWork(id, {
            connectorCheck: {
              connector: 'stripe',
              tool: 'list_disputes',
              checkedAt: userText,
            },
          });
        }
        if (userText === 'First read') {
          chats.chatWork(id, {
            connectorDraft: {
              connection: 'linear',
              parameters: { body: 'Draft' },
              version: 1,
            },
            investigation: {
              goal: 'Find the customer record',
              requestType: 'access',
              steps: [{ text: 'Check the account', status: 'pending' }],
            },
          });
          chats.offerResolutionReview(id, { id: 'resolution', version: 1 });
          chats.offerPlaybookAction(id, {
            requestId: 'playbook',
            kind: 'saved',
          });
        }
        if (userText === 'Repeat read') {
          const { investigation } = chats.chatWork(id);
          chats.chatWork(id, {
            investigation: {
              ...investigation,
              steps: [{ text: 'Check the account', status: 'done' }],
            },
          });
        }
        yield { type: 'text', text: userText };
      },
      close() {},
    }),
  };
  chats = new ChatService(provider, () => {}, store);
  const chatId = chats.send({ text: 'First read' });
  await settled(chats, chatId);
  chats.dismissResolutionReview(chatId, 'resolution', 1);
  chats.send({ chatId, text: 'Unrelated follow-up' });
  await settled(chats, chatId);
  chats.send({ chatId, text: 'Repeat read' });
  await settled(chats, chatId);
  await chats.close();

  chats = new ChatService(provider, () => {}, store);
  const chat = chats.snapshot().chats[0];
  assert.deepEqual(
    chat.connectorChecks.map((check) => check.replyIndex),
    [5, 1],
  );
  assert.equal(chat.connectorDraft.replyIndex, 1);
  assert.equal(chat.investigation.replyIndex, 1);
  assert.equal(chat.investigation.steps[0].status, 'done');
  assert.equal(chat.playbookAction.replyIndex, 1);
  assert.equal(chat.resolutionReview.replyIndex, 1);
  assert.equal(chat.resolutionReview.dismissed, true);
});

test('a decision stays on the reply that proposed it after later replies and a reopen', async () => {
  let saved;
  const store = {
    list: () => (saved ? [structuredClone(saved)] : []),
    put: (_key, record) => {
      saved = structuredClone(record);
    },
  };
  let chats;
  const provider = {
    open: (_options, id) => ({
      async *reply(_text, _signal, _files, userText) {
        if (userText === 'Investigate') {
          chats.chatWork(id, { decision: { id: 'first', options: [] } });
          // Saving the same decision again keeps its reply.
          chats.chatWork(id, { decision: { id: 'first', options: [] } });
        }
        if (userText === 'New decision')
          chats.chatWork(id, { decision: { id: 'second', options: [] } });
        yield { type: 'text', text: userText };
      },
      close() {},
    }),
  };
  chats = new ChatService(provider, () => {}, store);
  const chatId = chats.send({ text: 'Investigate' });
  await settled(chats, chatId);
  chats.send({ chatId, text: 'Go with: verify' });
  await settled(chats, chatId);
  assert.equal(chats.snapshot().chats[0].decisionReplyIndex, 1);
  await chats.close();

  chats = new ChatService(provider, () => {}, store);
  assert.equal(chats.snapshot().chats[0].decisionReplyIndex, 1);
  chats.send({ chatId, text: 'New decision' });
  await settled(chats, chatId);
  assert.equal(chats.snapshot().chats[0].decisionReplyIndex, 5);
  await chats.close();
});

test('a saved decision without a position goes back to its Autopilot reply', () => {
  const messages = [
    { role: 'user', text: 'Run prompt' },
    { role: 'assistant', text: 'Autopilot result' },
    { role: 'user', text: 'Go with: verify' },
    { role: 'assistant', text: 'Recorded' },
  ];
  const decision = { id: 'legacy', options: [] };
  const store = {
    list: () => [
      {
        version: 1,
        chat: {
          id: 'run',
          title: 'Run',
          status: 'idle',
          autoRun: true,
          decision,
          messages,
        },
      },
      {
        version: 1,
        chat: { id: 'chat', title: 'Chat', status: 'idle', decision, messages },
      },
    ],
    put() {},
  };
  const chats = new ChatService({ open() {} }, () => {}, store);
  const byId = Object.fromEntries(
    chats.snapshot().chats.map((chat) => [chat.id, chat]),
  );
  assert.equal(byId.run.decisionReplyIndex, 1);
  assert.equal(byId.chat.decisionReplyIndex, 3);
  assert.equal(byId.run.decision.replyIndex, undefined);
});

test('legacy evidence gets a fixed position when newer messages are added', async () => {
  const store = {
    list: () => [
      {
        version: 1,
        chat: {
          id: 'legacy',
          title: 'Legacy chat',
          status: 'idle',
          messages: [
            { role: 'user', text: 'Read disputes' },
            { role: 'assistant', text: 'Read complete' },
          ],
          connectorChecks: [
            {
              connector: 'stripe',
              tool: 'list_disputes',
              checkedAt: '2026-11-01T00:00:00.000Z',
            },
          ],
        },
      },
    ],
    put() {},
  };
  const chats = new ChatService(
    {
      open: () => ({
        async *reply() {
          yield { type: 'text', text: 'Follow-up reply' };
        },
        close() {},
      }),
    },
    () => {},
    store,
  );
  const chatId = chats.send({ chatId: 'legacy', text: 'Follow up' });
  await settled(chats, chatId);
  const chat = chats.snapshot().chats[0];
  assert.equal(chat.messages.length, 4);
  assert.equal(chat.connectorChecks[0].replyIndex, 1);
  await chats.close();
});

test('an existing Autopilot plan goes back to the run and a new plan gets its own reply', async () => {
  const investigation = {
    requestType: 'billing',
    goal: 'Check charges',
    steps: [],
  };
  const store = {
    list: () => [
      {
        version: 1,
        chat: {
          id: 'run',
          title: 'Saved Autopilot',
          status: 'idle',
          autoRun: true,
          investigation,
          messages: [
            { role: 'user', text: 'Run prompt' },
            { role: 'assistant', text: 'Autopilot result' },
            { role: 'user', text: 'What is the issue at a high level?' },
            { role: 'assistant', text: 'A short summary of the issue.' },
          ],
        },
      },
    ],
    put() {},
  };
  const chats = new ChatService(
    {
      open: () => ({
        async *reply() {
          chats.chatWork('run', {
            investigation: {
              ...investigation,
              goal: 'Check this month’s invoice',
            },
          });
          yield { type: 'text', text: 'A new investigation' };
        },
        close() {},
      }),
    },
    () => {},
    store,
  );
  assert.equal(chats.snapshot().chats[0].investigation.replyIndex, 1);
  chats.send({ chatId: 'run', text: 'Investigate this month’s invoice' });
  await settled(chats, 'run');
  assert.equal(chats.snapshot().chats[0].investigation.replyIndex, 5);
  await chats.close();
});
