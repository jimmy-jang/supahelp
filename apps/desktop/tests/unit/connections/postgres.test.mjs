import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  postgresConfig,
  postgresLookup,
} from '../../../src/main/integrations/connection-postgres.ts';

test('PostgreSQL verifies remote TLS and refuses plaintext outside loopback', () => {
  const input = {
    host: 'cluster.example.test',
    port: '5432',
    database: 'app',
    username: 'reader',
    key: 'secret',
  };
  assert.equal(postgresConfig(input).ssl.rejectUnauthorized, true);
  assert.throws(() => postgresConfig({ ...input, tls: 'Local without TLS' }));
  assert.equal(
    postgresConfig({ ...input, host: '127.0.0.1', tls: 'Local without TLS' })
      .ssl,
    false,
  );
});

test('PostgreSQL quotes approved identifiers and binds the filter', () => {
  const scope = [
    {
      schema: 'support',
      relation: 'customers',
      column: 'customer_id',
      type: 'int4',
    },
  ];
  const input = {
    schema: 'support',
    relation: 'customers',
    columns: ['customer_id'],
    filterColumn: 'customer_id',
    equals: 42,
  };
  const query = postgresLookup(scope, input);
  assert.match(query.text, /"support"\."customers"/);
  assert.match(query.text, /"customer_id" = \$1/);
  assert.equal(query.values[0], 42);
  assert.throws(() =>
    postgresLookup(scope, { ...input, columns: ['private_email'] }),
  );
  assert.throws(() => postgresLookup(scope, { ...input, schema: 'other' }));
  assert.throws(() => postgresLookup(scope, { ...input, equals: '42 OR 1=1' }));
});

test(
  'PostgreSQL catalog connects, grants chat scope, and revokes old tools',
  {
    skip: !process.env.SUPAHELP_TEST_POSTGRES_PORT,
  },
  async () => {
    const { Connections } =
      await import('../../../src/main/features/connections/service.ts');
    const records = new Map();
    let generation = 0;
    const connections = new Connections(
      (id) => ({
        load: async () => records.get(id),
        save: async (value) => {
          records.set(id, structuredClone(value));
        },
      }),
      async () => {},
      () => {},
      undefined,
      {
        principal: () => 'fixture-user',
        generation: () => generation,
        canUse: async () => true,
      },
    );
    try {
      const values = {
        name: 'Support fixture',
        host: '127.0.0.1',
        port: process.env.SUPAHELP_TEST_POSTGRES_PORT,
        database: 'postgres',
        username: 'support_reader',
        key: 'fixture-password',
        tls: 'Local without TLS',
      };
      const caPath = process.env.SUPAHELP_TEST_POSTGRES_CA;
      if (caPath) {
        const { readFile } = await import('node:fs/promises');
        const tls = 'Verify certificate and hostname';
        const wrongCa = await connections.connect({
          id: 'postgres-aabbccde',
          access: 'read',
          values: { ...values, host: 'localhost', tls },
        });
        assert.match(
          wrongCa.connections.find((item) => item.id === 'postgres-aabbccde')
            .message,
          /TLS verification failed/,
        );
        const trusted = await connections.connect({
          id: 'postgres-aabbccdf',
          access: 'read',
          values: {
            ...values,
            host: 'localhost',
            tls,
            ca: await readFile(caPath, 'utf8'),
          },
        });
        assert.equal(
          trusted.connections.find((item) => item.id === 'postgres-aabbccdf')
            .state,
          'connected',
        );
      }
      const id = 'postgres-aabbccdd';
      await assert.rejects(
        connections.connect({
          id,
          access: 'write',
          values: { ...values, key: 'wrong-password' },
        }),
        /Check the username, password, and port/,
      );
      assert.ok(
        !connections.snapshot().connections.some((item) => item.id === id),
      );
      assert.ok(!records.has(id));
      const snapshot = await connections.connect({
        id,
        access: 'write',
        values,
      });
      const connection = snapshot.connections.find((item) => item.id === id);
      assert.equal(connection.state, 'connected', connection.message);
      assert.equal(connection.access, 'read');
      assert.doesNotMatch(JSON.stringify(snapshot), /fixture-password/);
      assert.deepEqual(connection.tools, []);
      assert.ok(
        connection.postgres.columns.some(
          (item) => item.column === 'customer_id',
        ),
      );
      assert.ok(
        !connection.postgres.columns.some(
          (item) => item.column === 'private_notes',
        ),
      );
      await assert.rejects(
        connections.setPostgresScope(id, [
          '["support","customers","private_notes"]',
        ]),
      );
      await connections.setPostgresScope(id, [
        '["support","customers","customer_id"]',
      ]);
      const current = (await connections.agents('fixture-chat')).find(
        (item) => item.id === id,
      );
      assert.equal(current.foregroundOnly, true);
      const input = {
        schema: 'support',
        relation: 'customers',
        columns: ['customer_id'],
        filterColumn: 'customer_id',
        equals: 42,
      };
      const result = await current.agent.call('find_rows', input);
      assert.deepEqual(JSON.parse(result.content[0].text).rows, [
        { customer_id: 42 },
      ]);
      await assert.rejects(
        current.agent.call('find_rows', {
          ...input,
          columns: ['private_notes'],
        }),
      );
      generation++;
      await assert.rejects(current.agent.call('find_rows', input));
      const next = (await connections.agents('fixture-chat')).find(
        (item) => item.id === id,
      );
      await connections.setPostgresScope(id, []);
      await assert.rejects(next.agent.call('find_rows', input));
      await connections.disconnect(id);
      assert.ok(
        !(await connections.agents('fixture-chat')).some(
          (item) => item.id === id,
        ),
      );
    } finally {
      await connections.close();
    }
  },
);
