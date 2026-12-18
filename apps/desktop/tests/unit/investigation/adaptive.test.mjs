import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChatService } from '../../../src/main/features/chat/service.ts';
import { chatWorkAgent } from '../../../src/main/features/chat/chat-work.ts';
import { observeReads } from '../../../src/main/features/chat/evidence.ts';
import { INVESTIGATION_METHOD } from '../../../src/main/features/chat/investigation.ts';

const start = { requestType: 'other', goal: 'Find the failing worker' };
const finish = {
  outcome: 'diagnosed',
  finding: 'Worker storage returned 403',
  alternative: 'Subscription active',
  evidence: [],
  remaining: '',
};
function fixture(t, script, review) {
  const prompts = [],
    queries = [];
  const service = new ChatService(
    {
      open: (_, id) => ({
        investigates: true,
        close() {},
        async *reply(prompt, signal, files, userText) {
          prompts.push({ prompt, files, userText });
          const work = (update) => service.chatWork(id, update);
          const activeIndex = () => service.activeReplyIndex(id);
          const agent = chatWorkAgent({
            activeIndex,
            current: work,
            save: work,
            receipts: async () => [],
            labelOf: (r) => r.id,
            review,
          });
          const logs = observeReads(
            'sumo-logic',
            {
              tools: [
                { name: 'runLogSearch', annotations: { readOnlyHint: true } },
              ],
              call: async (_, args) => {
                queries.push(args.query);
                return {
                  content: [
                    {
                      type: 'text',
                      text:
                        args.query === 'ABC'
                          ? '[]'
                          : args.query === 'org42'
                            ? 'trace_81'
                            : 'trace_81 storage 403',
                    },
                  ],
                };
              },
            },
            () => work,
            undefined,
            activeIndex,
          );
          const search = async (query) =>
            logs.call('runLogSearch', { query }, signal);
          yield {
            type: 'text',
            text: await script({
              call: (name, args) => agent.call(name, args, signal),
              search,
              work,
              pass: prompts.length,
              signal,
            }),
          };
        },
      }),
    },
    () => {},
  );
  t.after(() => service.close());
  return {
    service,
    prompts,
    queries,
    async send(text = 'Why are exports failing?', auto = false) {
      const id = service.send({ text }, [], auto);
      for (let i = 0; i < 100; i++) {
        const chat = service.snapshot().chats.find((c) => c.id === id);
        if (chat.status === 'idle') return chat;
        await new Promise((r) => setImmediate(r));
      }
      throw Error('stalled');
    },
  };
}
test('plain chat follows a missed search to a trace in one reply', async (t) => {
  assert.match(INVESTIGATION_METHOD, /Sumo Logic/);
  const f = fixture(t, async ({ call, search, work, pass }) => {
    if (pass === 1) {
      await call('start_investigation', start);
      await search('ABC');
      return 'No results.';
    }
    const next = await search('org42');
    await search(next.content[0].text);
    const result = await call('finish_investigation', {
      ...finish,
      evidence: [work().reads[0].id],
    });
    assert.ok(!result.isError);
    return 'Worker storage returned 403';
  });
  const chat = await f.send();
  assert.deepEqual(f.queries, ['ABC', 'org42', 'trace_81']);
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.messages[1].text, finish.finding);
  assert.equal(chat.investigation.assessment.outcome, 'diagnosed');
  assert.equal(f.prompts[1].userText, 'Why are exports failing?');
  assert.match(f.prompts[1].prompt, /finish_investigation/);
});
test('bounded stop replaces unsupported claims, leaves lookups alone', async (t) => {
  const f = fixture(t, async () => 'Fixed!');
  const chat = await f.send();
  assert.equal(f.prompts.length, 3);
  assert.match(chat.messages.at(-1).text, /inconclusive/i);
  await f.send('Show ticket 123');
  assert.equal(f.prompts.length, 4);
});
test('a blocked investigation may stop without inventing evidence', async (t) => {
  const f = fixture(t, async ({ call }) => {
    await call('start_investigation', start);
    await call('finish_investigation', {
      ...finish,
      outcome: 'blocked',
      finding: 'No logs available',
      remaining: 'Log access required',
    });
    return 'Missing access';
  });
  const chat = await f.send();
  assert.equal(chat.investigation.assessment.outcome, 'blocked');
  assert.equal(f.prompts.length, 1);
});
test('empty searches and unknown references cannot substantiate a cause', async (t) => {
  const f = fixture(t, async ({ call, search, work }) => {
    await call('start_investigation', start);
    await search('ABC');
    for (const id of ['ev_fake', work().reads[0].id]) {
      assert.equal(
        (await call('finish_investigation', { ...finish, evidence: [id] }))
          .isError,
        true,
      );
    }
    await call('ask_chat_question', { question: 'Which account?' });
    return 'Which account?';
  });
  const chat = await f.send();
  assert.equal(chat.clarification.question, 'Which account?');
  assert.equal(f.prompts.length, 1);
});
test('verified write needs a fresh read and cancelled turns never restart', async (t) => {
  const f = fixture(t, async ({ pass, call, search, work }) => {
    if (pass === 1) return 'Resolved';
    await call('start_investigation', start);
    await search('trace_81');
    await call('finish_investigation', {
      ...finish,
      outcome: 'diagnosed',
      evidence: [work().reads[0].id],
    });
    return 'Still failing';
  });
  const chat = await f.send(
    'Approved retry_job verified (receipt receipt_1).',
    'verify',
  );
  assert.equal(chat.messages.at(-1).text, 'Still failing');
  assert.equal(f.queries.length, 1);
  const stopped = fixture(t, async () => {
    stopped.service.stop(stopped.service.snapshot().chats[0].id);
    return 'Stopped';
  });
  await stopped.send();
  assert.equal(stopped.prompts.length, 1);
});
test('one empty query must be refined, unresolved checks must be closed', async (t) => {
  const f = fixture(t, async ({ call, work, search }) => {
    await call('start_investigation', start);
    await search('ABC');
    const limited = {
      ...finish,
      outcome: 'inconclusive',
      finding: 'Cannot tell',
      remaining: 'No matching logs',
    };
    assert.equal((await call('finish_investigation', limited)).isError, true);
    await search('org42');
    await call('update_plan', {
      steps: [{ text: 'Trace', status: 'pending' }],
    });
    assert.equal((await call('finish_investigation', limited)).isError, true);
    await call('update_plan', {
      steps: [{ text: 'Trace', status: 'skipped', note: 'Expired' }],
    });
    await call('finish_investigation', limited);
    assert.equal(work().investigation.attempts.length, 2);
    return 'No further evidence';
  });
  const chat = await f.send();
  assert.equal(chat.messages.at(-1).text, 'No further evidence');
  assert.equal(chat.investigation.assessment.outcome, 'inconclusive');
});

test('an empty log search after an account lookup still needs refinement', async (t) => {
  const f = fixture(t, async ({ call, search }) => {
    await call('start_investigation', start);
    await search('org42');
    await search('ABC');
    const limited = {
      ...finish,
      outcome: 'inconclusive',
      finding: 'No failure located',
      remaining: 'No matching logs',
    };
    const answer = await call('finish_investigation', limited);
    if (!answer.isError) return 'Premature';
    await search('trace_81');
    await call('finish_investigation', limited);
    return 'Checked alternate identifiers';
  });
  const chat = await f.send();
  assert.equal(chat.messages.at(-1).text, 'Checked alternate identifiers');
});

test('a deadline interrupts a stalled interactive investigation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, async ({ signal, call }) => {
    await call('start_investigation', start);
    await new Promise((resolve) =>
      signal.addEventListener('abort', resolve, { once: true }),
    );
    return 'Never verified';
  });
  const result = f.send();
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(20 * 60_000);
  const chat = await result;
  assert.match(chat.notice, /time limit/);
  assert.equal(f.prompts.length, 1);
});

test('cannot declare the investigation exhausted without attempting a read', async (t) => {
  const f = fixture(t, async ({ call, search }) => {
    await call('start_investigation', start);
    const limited = {
      ...finish,
      outcome: 'inconclusive',
      remaining: 'No evidence',
    };
    const result = await call('finish_investigation', limited);
    if (!result.isError) return 'Gave up';
    await search('ABC');
    await search('org42');
    await call('finish_investigation', limited);
    return 'Checked';
  });
  const chat = await f.send();
  assert.equal(chat.messages.at(-1).text, 'Checked');
});

test('a rejected finding prompts a new read before the final answer', async (t) => {
  let reviews = 0;
  const f = fixture(
    t,
    async ({ call, search, pass, work }) => {
      if (pass === 1) await call('start_investigation', start);
      await search(pass === 1 ? 'org42' : 'trace_81');
      await call('finish_investigation', {
        ...finish,
        evidence: [work().reads[0].id],
      });
      return pass === 1 ? 'Unsupported' : 'Verified failure';
    },
    async () => (++reviews === 1 ? 'Check the trace' : undefined),
  );
  const chat = await f.send();
  assert.equal(chat.messages.at(-1).text, 'Verified failure');
  assert.equal(reviews, 2);
});

test('an approval during a reply requires evidence collected after the write', async (t) => {
  const f = fixture(t, async ({ call, work, search, pass }) => {
    if (pass === 1) {
      await call('start_investigation', start);
      await search('org42');
      const id = f.service.snapshot().chats[0].id;
      f.service.requireVerification(id);
      const stale = await call('finish_investigation', {
        ...finish,
        outcome: 'resolved',
        evidence: [work().reads[0].id],
      });
      if (!stale.isError) return 'Premature';
      return 'Checking';
    }
    await search('trace_81');
    await call('update_plan', {
      steps: [{ text: 'Check result', status: 'done' }],
    });
    await call('finish_investigation', {
      ...finish,
      evidence: [work().reads[0].id],
    });
    return 'Still failing';
  });
  const chat = await f.send();
  assert.equal(chat.messages.at(-1).text, 'Still failing');
  assert.equal(f.prompts.length, 2);
});

test('common symptom reports get a second look, quoted text in a draft stays direct', async (t) => {
  const f = fixture(t, async () => 'Unverified');
  for (const text of [
    'Customer ABC is unable to export invoices',
    'This customer keeps getting logged out',
    'Payments have stopped working',
  ]) {
    const chat = await f.send(text);
    assert.match(chat.messages.at(-1).text, /inconclusive/i);
  }
  const chat = await f.send('Draft a reply explaining why payments failed.');
  assert.equal(chat.messages.at(-1).text, 'Unverified');
});
