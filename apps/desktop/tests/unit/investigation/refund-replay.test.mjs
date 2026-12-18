import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REFUND, refundHarness } from '../../support/investigation-codex.mjs';

async function until(check, what) {
  for (let i = 0; i < 2000; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error(`timed out waiting for ${what}`);
}

// Real ChatModels, MCP bridges, Runner, cases and Stripe connection; only the
// model is the controlled transport. Nothing here reads the assistant's text.
test('refund replay end to end', async (t) => {
  const h = await refundHarness();
  t.after(() => h.close());
  const posts = () => h.requests.filter((r) => r.method === 'POST');

  await h.run();
  const chatId = h.chatId();
  const chat = () => h.chats.snapshot().chats.find((c) => c.id === chatId);

  // Three reads, each with an evidence ID.
  const { reads } = chat();
  assert.equal(reads.length, 3);
  for (const read of reads) assert.match(read.id, /^ev_[a-f0-9]{8}$/);
  assert.deepEqual(reads.map((r) => r.tool).sort(), [
    'find_customer',
    'list_charges',
    'list_disputes',
  ]);

  // The cited finding stays Confirmed; the typed reference becomes a Guess.
  const findings = h.read().entries.filter((e) => e.section === 'findings');
  assert.deepEqual(
    findings.map((e) => e.pill),
    ['Confirmed', 'Guess'],
  );
  assert.match(findings[0].detail, /^Read: .+ list_charges cus_Aaaa1111 at /);

  // The hand-off carries the decision with the refund at draft v1.
  const { decision } = h.read().handoff;
  const recommended = decision.options.find((o) => o.recommended);
  assert.deepEqual(recommended.action, {
    connection: 'stripe',
    operation: 'refund_charge',
    draftVersion: 1,
  });
  assert.equal(decision.evidence.length, 3);
  assert.deepEqual(chat().connectorDraft.parameters, {
    charge_id: REFUND.second,
    customer_id: REFUND.customer,
    amount: REFUND.amount,
    currency: REFUND.currency,
  });
  assert.equal(posts().length, 0);

  // Confirm opens the approval; nothing is sent until the person approves.
  const confirming = h.call('chat:decision-confirm', {
    chatId,
    decisionId: decision.id,
    optionId: recommended.id,
  });
  await until(
    () => h.actions().some((a) => a.status === 'pending'),
    'the approval',
  );
  assert.equal(posts().length, 0);
  const [pending] = h.actions();
  assert.equal(pending.tool, 'refund_charge');
  await h.connections.decide('stripe', pending.id, 'approve');
  assert.deepEqual(await confirming, { ok: true, value: undefined });

  // One POST with the action's idempotency key, verified by read-back.
  assert.equal(posts().length, 1);
  assert.equal(
    posts()[0].headers['Idempotency-Key'],
    pending.arguments._requestId,
  );
  assert.equal(h.actions()[0].status, 'verified');
  assert.equal(h.read().handoff.decision.outcome.kind, 'accepted');

  // Exactly one automatic follow-up turn.
  await until(
    () => chat().status === 'idle' && chat().messages.some((m) => m.auto),
    'the follow-up',
  );
  assert.equal(chat().messages.filter((m) => m.auto).length, 1);
  assert.equal(chat().investigation.assessment.outcome, 'resolved');
  assert.equal(chat().reads[0].tool, 'get_charge');
  assert.equal(chat().investigation.assessment.evidence[0], chat().reads[0].id);
  assert.equal(posts().length, 1);
});
