import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evidenceRecord,
  MAX_READS,
  observeReads,
  readLabel,
  recordOf,
} from '../../../src/main/features/chat/evidence.ts';

const text = (value) => ({ content: [{ type: 'text', text: value }] });
const now = '2026-12-06T00:00:00.000Z';

test('recordOf picks charge_id', () => {
  assert.equal(recordOf({ customer_id: 'cus_1', charge_id: 'ch_2' }), 'cus_1');
  assert.equal(recordOf({ limit: 5, ticket_id: 4821 }), '4821');
  assert.equal(recordOf({ customer_email: 'a@b.co' }), 'a@b.co');
  assert.equal(recordOf({ query: 'x' }), undefined);
});

test('summary retains contact details within the length limit', () => {
  const read = evidenceRecord(
    'stripe',
    'list_charges',
    {},
    text('a@b.co ' + 'x'.repeat(1000)),
    now,
  );
  assert.ok(read.summary.startsWith('a@b.co '));
  assert.ok(read.summary.length <= 280);
  assert.match(read.id, /^ev_[a-f0-9]{8}$/);
  assert.equal(read.checkedAt, now);
});

test('label format', () => {
  const read = evidenceRecord(
    'stripe',
    'list_charges',
    { customer_id: 'cus_1' },
    text('[]'),
    now,
  );
  assert.equal(
    readLabel(read, 'Stripe'),
    'Read: Stripe list_charges cus_1 at 2026-12-06T00:00:00.000Z',
  );
  assert.equal(
    readLabel({ ...read, record: undefined }, 'Stripe'),
    'Read: Stripe list_charges at 2026-12-06T00:00:00.000Z',
  );
});

test('ids come from the full result', () => {
  const body = JSON.stringify({
    data: [
      { id: 'ch_Aaaa1111', note: 'x'.repeat(1500) },
      { id: 'ch_Bbbb2222', issue: 'ENG-42' },
    ],
  }).padEnd(2000, ' ');
  assert.ok(body.indexOf('ch_Bbbb2222') > 1500);
  const read = evidenceRecord('stripe', 'list_charges', {}, text(body), now);
  assert.ok(read.ids.includes('ch_Aaaa1111'));
  assert.ok(read.ids.includes('ch_Bbbb2222'));
  assert.ok(read.ids.includes('ENG-42'));
  assert.ok(!read.summary.includes('ch_Bbbb2222'));
});

function fake() {
  const agent = {
    tools: [
      { name: 'get_charge', annotations: { readOnlyHint: true } },
      { name: 'refund_charge', annotations: { readOnlyHint: false } },
    ],
    call: async (_tool, args) => {
      if (args.fail) return { isError: true, ...text('nope') };
      return text(JSON.stringify({ id: 'ch_Aaaa1111', amount: 4900 }));
    },
  };
  let work = {};
  const observed = observeReads('stripe', agent, () => (update) => {
    if (update) work = { ...work, ...update };
    return work;
  });
  return { agent, observed, work: () => work };
}

test('read returns evidence id', async () => {
  const { observed, work } = fake();
  const result = await observed.call('get_charge', {
    charge_id: 'ch_Aaaa1111',
  });
  assert.equal(result.content.length, 2);
  assert.deepEqual(
    result.content[0],
    text(JSON.stringify({ id: 'ch_Aaaa1111', amount: 4900 })).content[0],
  );
  const { evidenceId } = JSON.parse(result.content[1].text);
  assert.match(evidenceId, /^ev_[a-f0-9]{8}$/);
  assert.equal(work().reads[0].id, evidenceId);
  assert.equal(work().reads[0].record, 'ch_Aaaa1111');
  assert.deepEqual(work().reads[0].ids, ['ch_Aaaa1111']);
  assert.deepEqual(work().connectorChecks, [
    {
      connector: 'stripe',
      tool: 'get_charge',
      checkedAt: work().reads[0].checkedAt,
    },
  ]);
});

test('failed read records nothing', async () => {
  const { observed, work } = fake();
  const result = await observed.call('get_charge', { fail: true });
  assert.equal(result.content.length, 1);
  assert.deepEqual(work(), {});
});

test('write tool records nothing', async () => {
  const { observed, work } = fake();
  const result = await observed.call('refund_charge', {});
  assert.equal(result.content.length, 1);
  assert.deepEqual(work(), {});
});

test('no turn or a stale turn records nothing', async () => {
  const { agent } = fake();
  for (const start of [() => undefined, () => () => undefined]) {
    const result = await observeReads('stripe', agent, start).call(
      'get_charge',
      {},
    );
    assert.equal(result.content.length, 1);
  }
});

test('reads cap at 60', async () => {
  const { observed, work } = fake();
  for (let index = 0; index < MAX_READS + 5; index++)
    await observed.call('get_charge', {});
  assert.equal(MAX_READS, 60);
  assert.equal(work().reads.length, 60);
  assert.equal(work().connectorChecks.length, 1);
});

test('lookup evidence records provider IDs from structured results without matching prose', () => {
  const read = evidenceRecord(
    'salesforce',
    'find_case_by_number',
    {},
    {
      ...text('Text with an example ch_Ignored1234'),
      structuredContent: {
        records: [
          { id: 4821 },
          { Id: '1GDriveOpaqueId' },
          { issueId: 'cc991740-6f7b-4df0-a6ad-cc94bf11791e' },
        ],
      },
    },
    now,
    'grant-1',
  );
  assert.deepEqual(read.ids, [
    '4821',
    '1GDriveOpaqueId',
    'cc991740-6f7b-4df0-a6ad-cc94bf11791e',
  ]);
  assert.equal(read.binding, 'grant-1');
});
