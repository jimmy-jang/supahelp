import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { formatRequestKey } from '@supahelp/contracts/auto-run';
import { caseAgent } from '../../../src/main/features/cases/agent.ts';
import { lookupRequester } from '../../../src/main/features/cases/requester.ts';
import { CaseService } from '../../../src/main/features/cases/service.ts';
import { CaseStore } from '../../../src/main/features/cases/store.ts';
import {
  caseEnvironment,
  caseOperation,
} from '../../support/case-environment.mjs';

test('chat searches legacy encrypted customers and tickets without a case attachment', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'supahelp-customer-'));
  const file = join(profile, 'first.db');
  const store = new CaseStore(file);
  const { environment, switchContext, prompts } = caseEnvironment();
  const service = new CaseService(store, () => {}, environment);
  const operation = () => caseOperation(environment.context());
  t.after(() => {
    service.close();
    rmSync(profile, { recursive: true, force: true });
  });
  const caseId = await service.create(
    {
      id: randomUUID(),
      title: 'Test case',
      messages: [{ role: 'user', text: 'Zendesk ticket #123' }],
    },
    operation(),
  );
  const customer = {
    id: randomUUID(),
    name: 'Alex Example',
    reference: 'acct-17',
  };
  const encrypted = await environment.encryption.encryptString(
    JSON.stringify({ name: customer.name, reference: customer.reference }),
  );
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE customers (id TEXT PRIMARY KEY, encrypted BLOB NOT NULL);
    CREATE TABLE case_customers (
      case_id TEXT PRIMARY KEY REFERENCES cases(id),
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE
    );
  `);
  assert.deepEqual(await service.customers(operation()), {
    customers: [],
    links: [],
  });
  db.prepare('INSERT INTO customers (id, encrypted) VALUES (?, ?)').run(
    customer.id,
    encrypted,
  );
  db.prepare(
    'INSERT INTO case_customers (case_id, customer_id) VALUES (?, ?)',
  ).run(caseId, customer.id);
  db.close();
  const agent = caseAgent(service, 'unattached-chat', operation());
  assert.equal(
    agent.tools.find(({ name }) => name === 'search_references').annotations
      .readOnlyHint,
    true,
  );
  const search = async (kind, query) => {
    const result = await agent.call('search_references', { kind, query });
    assert.equal(result.isError, undefined, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  assert.deepEqual(await search('customer', '  ACCT-17  '), {
    customers: [{ name: customer.name, reference: customer.reference }],
    cases: [],
  });
  assert.deepEqual(await search('customer', 'unknown'), {
    customers: [],
    cases: [],
  });
  assert.deepEqual(await search('ticket', '#123'), {
    cases: [{ number: 1, title: 'Test case', ticket: 'ZD #123' }],
  });
  const blank = await agent.call('search_references', {
    kind: 'customer',
    query: ' ',
  });
  assert.equal(blank.isError, true);
  assert.deepEqual(await service.customers(operation()), {
    customers: [customer],
    links: [{ caseId, customerId: customer.id }],
  });
  assert.equal(service.read(caseId, operation()).customer.name, '');
  assert.ok(prompts.every((prompt) => !prompt.includes(customer.name)));
  assert.ok(!Buffer.from(encrypted).includes(customer.name));

  const stale = operation();
  switchContext({
    ...environment.context(),
    generation: 2,
    accountId: randomUUID(),
  });
  await service.activate(join(profile, 'second.db'));
  await service.prepare(operation());
  await assert.rejects(service.customers(stale), /case-context/);
  assert.deepEqual(await service.customers(operation()), {
    customers: [],
    links: [],
  });
  assert.equal(
    (await agent.call('search_references', { kind: 'customer', query: 'Alex' }))
      .isError,
    true,
  );
  assert.deepEqual(
    await service.searchReferences('customer', 'Alex', operation()),
    { customers: [], cases: [] },
  );

  switchContext({ ...stale.context, generation: 3 });
  await service.activate(join(profile, 'first.db'));
  await service.prepare(operation());
  assert.deepEqual((await service.customers(operation())).customers, [
    customer,
  ]);
  assert.deepEqual((await service.customers(operation())).links, [
    { caseId, customerId: customer.id },
  ]);
});

test('Personal cases can add and reuse a customer without confirming identity', async (t) => {
  const { environment } = caseEnvironment();
  const cases = new CaseService(
    new CaseStore(':memory:'),
    () => {},
    environment,
  );
  t.after(() => cases.close());
  const op = caseOperation();
  const a = await cases.create({ id: 'a', title: 'Case A', messages: [] }, op);
  const b = await cases.create({ id: 'b', title: 'Case B', messages: [] }, op);
  assert.deepEqual(await cases.customers(op), { customers: [], links: [] });
  await cases.setCustomer(a, { name: 'Acme', reference: 'cus_test' }, op);
  const directory = await cases.customers(op);
  const [customer] = directory.customers;
  await cases.setCustomer(b, { customerId: customer.id }, op);
  const linked = await cases.customers(op);
  assert.deepEqual(linked.customers, [customer]);
  assert.deepEqual(linked.links, [
    { caseId: a, customerId: customer.id },
    { caseId: b, customerId: customer.id },
  ]);
  assert.equal(cases.read(a, op).customer.confirmed, false);
  const team = { ...op, context: { ...op.context, context: { kind: 'team' } } };
  await assert.rejects(
    cases.setCustomer(a, { customerId: customer.id }, team),
    /team-customers-unavailable/,
  );
});

test('a case summary decrypts only its linked Personal customer', async (t) => {
  const { environment } = caseEnvironment();
  const decrypt = environment.encryption.decryptString;
  let reads = 0;
  environment.encryption.decryptString = (value) => {
    reads++;
    return decrypt(value);
  };
  const cases = new CaseService(
    new CaseStore(':memory:'),
    () => {},
    environment,
  );
  t.after(() => cases.close());
  const op = caseOperation();
  const create = (id) => cases.create({ id, title: id, messages: [] }, op);
  const linked = await create('Linked');
  const other = await create('Other');
  const unlinked = await create('Unlinked');
  await cases.setCustomer(linked, { name: 'Acme' }, op);
  await cases.setCustomer(other, { name: 'Other customer' }, op);

  const summary = await cases.customers(op, linked, true);
  assert.deepEqual(
    summary.customers.map(({ name }) => name),
    ['Acme'],
  );
  assert.deepEqual(summary.links, [
    { caseId: linked, customerId: summary.customers[0].id },
  ]);
  assert.deepEqual(await cases.customers(op, unlinked, true), {
    customers: [],
    links: [],
  });
  assert.equal(reads, 1);
});

test('customer creation serializes identity matches and keeps a match separate from linking', async (t) => {
  const { environment } = caseEnvironment();
  const cases = new CaseService(
    new CaseStore(':memory:'),
    () => {},
    environment,
  );
  t.after(() => cases.close());
  const op = caseOperation();
  const a = await cases.create({ id: 'a', title: 'Case A', messages: [] }, op);
  const b = await cases.create({ id: 'b', title: 'Case B', messages: [] }, op);
  const [first, second] = await Promise.all([
    cases.setCustomer(
      a,
      { name: 'Alex', email: ' Alex+Support@Example.test ' },
      op,
    ),
    cases.setCustomer(
      b,
      { name: 'Alex', email: 'alex+support@example.test' },
      op,
    ),
  ]);
  assert.deepEqual(first, { linked: true });
  const [customer] = (await cases.customers(op)).customers;
  assert.deepEqual(second, { match: customer });
  assert.equal((await cases.customers(op)).links.length, 1);
  await cases.setCustomer(b, { customerId: customer.id }, op);
  assert.equal((await cases.customers(op)).links.length, 2);
  assert.equal(cases.read(b, op).customer.confirmed, false);
  assert.deepEqual(
    await cases.setCustomer(
      b,
      { name: 'Other Alex', email: 'alex@example.test' },
      op,
    ),
    { linked: true },
  );
  assert.deepEqual(
    await cases.setCustomer(
      a,
      { name: 'Existing', reference: 'legacy@example.test' },
      op,
    ),
    { linked: true },
  );
  const legacy = await cases.setCustomer(
    b,
    { name: 'Legacy', email: 'LEGACY@example.test' },
    op,
  );
  assert.equal(legacy.match.name, 'Existing');
});

test('customer usernames match within their scope and conflicting identifiers need review', async (t) => {
  const { environment } = caseEnvironment();
  const cases = new CaseService(
    new CaseStore(':memory:'),
    () => {},
    environment,
  );
  t.after(() => cases.close());
  const op = caseOperation();
  const id = await cases.create({ id: 'a', title: 'Case A', messages: [] }, op);
  await cases.setCustomer(
    id,
    {
      name: 'Alex',
      email: 'alex@example.test',
      username: '@alex',
      usernameScope: 'Slack / Acme',
    },
    op,
  );
  await cases.setCustomer(
    id,
    { name: 'Another Alex', username: 'alex', usernameScope: 'Product' },
    op,
  );
  const match = await cases.setCustomer(
    id,
    { name: 'Matches first', username: 'alex', usernameScope: ' slack/acme ' },
    op,
  );
  assert.equal(match.match.name, 'Alex');
  await assert.rejects(
    cases.setCustomer(
      id,
      {
        name: 'Conflict',
        email: 'alex@example.test',
        username: 'alex',
        usernameScope: 'Product',
      },
      op,
    ),
    /customer-identity-conflict/,
  );
  await assert.rejects(
    cases.setCustomer(id, { name: 'Missing scope', username: 'alex' }, op),
    /invalid-customer/,
  );
  assert.equal((await cases.customers(op)).customers.length, 2);
});

test('intake creates and reuses a source customer without confirming identity', async (t) => {
  const { environment } = caseEnvironment();
  environment.lookupRequester = ({ ticketId }) => ({
    name: 'Requester Name',
    zendeskUserId: ticketId === 44 ? 789 : 456,
  });
  const store = new CaseStore(':memory:');
  const cases = new CaseService(store, () => {}, environment);
  t.after(() => cases.close());
  const op = caseOperation();
  const intake = (ticket) =>
    cases.intake(
      {
        requestKey: `zd:test:${ticket}`,
        title: 'Imported request',
        ticket: `ZD #${ticket}`,
        text: 'Please help',
        receivedAt: '2026-12-02T00:00:00.000Z',
      },
      op,
    );
  const [first, second] = await Promise.all([intake(42), intake(43)]);
  assert.equal((await intake(42)).created, false);
  assert.equal(cases.snapshot().customerRevision, 2);
  const { customers, links } = await cases.customers(op);
  assert.equal(customers.length, 1);
  assert.equal(customers[0].name, 'Requester Name');
  assert.deepEqual(
    new Map(links.map(({ caseId, customerId }) => [caseId, customerId])),
    new Map([
      [first.caseId, customers[0].id],
      [second.caseId, customers[0].id],
    ]),
  );
  assert.equal(cases.read(first.caseId, op).customer.confirmed, false);

  const db = store.customerDb();
  db.exec(`CREATE TEMP TRIGGER fail_customer_link BEFORE INSERT ON case_customers
           BEGIN SELECT RAISE(ABORT, 'fixture link failed'); END;`);
  await assert.rejects(intake(44), /fixture link failed/);
  assert.equal(cases.hasRequest('zd:test:44', op), false);
  assert.equal(cases.snapshot().customerRevision, 2);
  assert.deepEqual(await cases.customers(op), { customers, links });
  db.exec('DROP TRIGGER fail_customer_link');
  assert.equal((await intake(44)).created, true);
  assert.equal(cases.snapshot().customerRevision, 3);
  assert.equal((await cases.customers(op)).customers.length, 2);
});

test('an existing imported case resolves its requester and can reopen offline', async (t) => {
  const { environment } = caseEnvironment();
  const ref = { kind: 'zendesk', subdomain: 'test', ticketId: 42 };
  let reads = 0;
  environment.lookupRequester = (request) => {
    assert.deepEqual(request, ref);
    return ++reads <= 2
      ? undefined
      : { name: 'Requester Name', zendeskUserId: 456 };
  };
  const store = new CaseStore(':memory:');
  const cases = new CaseService(store, () => {}, environment);
  t.after(() => cases.close());
  const op = caseOperation();
  const { caseId } = await cases.intake(
    {
      requestKey: 'zd:test:42',
      title: 'Imported request',
      ticket: 'ZD #42',
      text: 'Please help',
      receivedAt: '2026-11-30T00:00:00.000Z',
    },
    op,
  );
  assert.equal(await cases.requester(caseId, op, true), undefined);
  assert.equal(reads, 1);
  assert.deepEqual(await cases.requester(caseId, op), { source: 'zendesk' });
  assert.deepEqual(await cases.requester(caseId, op), {
    source: 'zendesk',
    name: 'Requester Name',
    profileAvailable: true,
  });
  assert.deepEqual(await cases.requester(caseId, op, true), {
    source: 'zendesk',
    name: 'Requester Name',
    profileAvailable: true,
  });
  assert.equal(
    await cases.requesterProfile(caseId, op),
    'https://test.zendesk.com/agent/users/456',
  );
  assert.equal(reads, 3);
  assert.equal(cases.read(caseId, op).customer.confirmed, false);
  assert.deepEqual(await cases.customers(op), { customers: [], links: [] });
});

test('a case created from chat looks up its linked Zendesk ticket requester', async (t) => {
  const { environment } = caseEnvironment();
  environment.zendeskSubdomain = () => 'test';
  environment.lookupRequester = (ref) => {
    assert.deepEqual(ref, { kind: 'zendesk', subdomain: 'test', ticketId: 42 });
    return { name: 'Ticket requester' };
  };
  const cases = new CaseService(
    new CaseStore(':memory:'),
    () => {},
    environment,
  );
  t.after(() => cases.close());
  const op = caseOperation();
  const caseId = await cases.create(
    {
      id: 'chat',
      title: 'A ticket',
      messages: [{ role: 'user', text: 'Zendesk ticket #42' }],
    },
    op,
  );
  assert.deepEqual(await cases.requester(caseId, op), {
    source: 'zendesk',
    name: 'Ticket requester',
  });
});

for (const kind of ['gmail', 'outlook']) {
  test(`an imported ${kind} case resolves only its exact mailbox and message`, async (t) => {
    const { environment } = caseEnvironment();
    const mailbox = 'a'.repeat(64);
    const messageId = 'fixture-message';
    environment.lookupRequester = (ref, signal) =>
      lookupRequester(
        ref,
        signal,
        {},
        {
          async mailSender(provider, key, id, readSignal) {
            assert.deepEqual(
              [provider, key, id, readSignal],
              [kind, mailbox, messageId, signal],
            );
            return { name: '  Mail   sender  ', email: 'sender@example.test' };
          },
        },
      );
    const cases = new CaseService(
      new CaseStore(':memory:'),
      () => {},
      environment,
    );
    t.after(() => cases.close());
    const op = caseOperation();
    const { caseId } = await cases.intake(
      {
        requestKey: formatRequestKey({ kind, mailbox, messageId }),
        title: 'Mail request',
        ticket: kind,
        text: 'Please help',
        receivedAt: '2026-12-02T00:00:00.000Z',
      },
      op,
    );
    assert.deepEqual(await cases.requester(caseId, op), {
      source: kind,
      name: 'Mail sender',
    });
    assert.equal(cases.read(caseId, op).customer.confirmed, false);
    const { customers, links } = await cases.customers(op);
    assert.equal(customers.length, 1);
    assert.equal(customers[0].email, 'sender@example.test');
    assert.deepEqual(links, [{ caseId, customerId: customers[0].id }]);
  });
}

test('Slack uses only the saved source workspace, channel, and exact message author', async () => {
  const calls = [];
  const ref = {
    kind: 'slack',
    team: 'TTEAM1',
    channel: 'CCHAN1',
    ts: '1764460800.123456',
  };
  const op = caseOperation();
  const zendesk = {
    requester: () => assert.fail('unexpected Zendesk read'),
  };
  let team = 'TOTHER';
  const connections = {
    slackSource: () => ({ team, channels: ['CCHAN1'] }),
    async readForIntake(provider, tool, args, signal, expectedTeam) {
      assert.equal(provider, 'slack');
      assert.equal(signal, op.signal);
      assert.equal(expectedTeam, 'TTEAM1');
      calls.push([tool, args]);
      const body =
        tool === 'read_thread'
          ? {
              messages: [
                { ts: '1764460800.123457', user: 'UOTHER' },
                { ts: ref.ts, user: 'UAUTHOR' },
              ],
            }
          : {
              user: {
                id: 'UAUTHOR',
                profile: {
                  display_name: 'Pat Example',
                  email: 'private@example.test',
                },
              },
            };
      return { content: [{ type: 'text', text: JSON.stringify(body) }] };
    },
  };
  assert.equal(
    await lookupRequester(ref, op.signal, zendesk, connections),
    undefined,
  );
  assert.deepEqual(calls, []);
  team = ref.team;
  assert.deepEqual(
    await lookupRequester(ref, op.signal, zendesk, connections),
    { name: 'Pat Example', slackUserId: 'UAUTHOR' },
  );
  assert.deepEqual(calls, [
    ['read_thread', { channel: ref.channel, ts: ref.ts }],
    ['user_info', { user: 'UAUTHOR' }],
  ]);
});
