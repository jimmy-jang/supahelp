import pg, { type ClientConfig } from 'pg';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { PostgresColumn } from '../../contracts/catalog.ts';
import { ProviderError } from './connection-oauth.ts';

export function postgresConfig(values: Record<string, string>): ClientConfig {
  const port = Number(values.port);
  if (
    !/^[a-z0-9.:-]+$/i.test(values.host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw new ProviderError('Check the PostgreSQL host and port.');
  const plaintext = values.tls === 'Local without TLS';
  if (plaintext && !['localhost', '127.0.0.1', '::1'].includes(values.host))
    throw new ProviderError('TLS is required outside loopback.');
  return {
    host: plaintext && values.host === 'localhost' ? '127.0.0.1' : values.host,
    port,
    database: values.database,
    user: values.username,
    password: values.key,
    ssl: plaintext
      ? false
      : {
          rejectUnauthorized: true,
          ...(values.ca ? { ca: values.ca } : {}),
        },
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 6000,
    options: '-c default_transaction_read_only=on -c search_path=pg_catalog',
  };
}

const ident = (value: string) => '"' + value.replaceAll('"', '""') + '"';
export const columnKey = ({ schema, relation, column }: PostgresColumn) =>
  JSON.stringify([schema, relation, column]);

export function postgresLookup(
  scope: PostgresColumn[],
  input: Record<string, unknown>,
) {
  const { schema, relation, columns, filterColumn, equals, from, to, limit } =
    input;
  const allowed = scope.filter(
    (entry) => entry.schema === schema && entry.relation === relation,
  );
  const filter = allowed.find((entry) => entry.column === filterColumn);
  if (
    !filter ||
    !Array.isArray(columns) ||
    !columns.length ||
    columns.length > 20 ||
    new Set(columns).size !== columns.length ||
    !columns.every((column) => allowed.some((entry) => entry.column === column))
  )
    throw new ProviderError('Select approved PostgreSQL columns and a filter.');
  const date = ['date', 'timestamp', 'timestamptz'].includes(filter.type);
  const dateValue = (v: unknown) =>
    typeof v === 'string' &&
    /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{1,3})?Z)?$/.test(v);
  const range =
    equals === undefined && date && dateValue(from) && dateValue(to);
  const valid = date
    ? dateValue(equals)
    : filter.type === 'bool'
      ? typeof equals === 'boolean'
      : ['int2', 'int4', 'int8', 'numeric', 'float4', 'float8'].includes(
            filter.type,
          )
        ? (typeof equals === 'number' &&
            Number.isFinite(equals) &&
            (['int2', 'int4', 'int8'].includes(filter.type)
              ? Number.isSafeInteger(equals)
              : true)) ||
          (typeof equals === 'string' &&
            equals.length <= 128 &&
            (filter.type === 'int8'
              ? /^-?\d+$/.test(equals)
              : filter.type === 'numeric' && /^-?\d+(?:\.\d+)?$/.test(equals)))
        : ['text', 'varchar', 'bpchar', 'uuid'].includes(filter.type) &&
          typeof equals === 'string' &&
          equals.length <= 1024;
  if (
    (!range && !valid) ||
    (equals !== undefined && (from !== undefined || to !== undefined))
  )
    throw new ProviderError(
      'Use an equality filter or a date range matching the column type.',
    );
  const count = limit === undefined ? 20 : limit;
  if (
    typeof count !== 'number' ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 50
  )
    throw new ProviderError('Use a row limit from 1 to 50.');
  const projection = columns.map((column) => {
    const identifier = ident(column);
    const type = allowed.find((entry) => entry.column === column)?.type;
    return type === 'int8' || type === 'numeric'
      ? `${identifier}::text AS ${identifier}`
      : identifier;
  });
  const where = ident(filter.column) + (range ? ' BETWEEN $1 AND $2' : ' = $1');
  return {
    text: `SELECT CASE WHEN octet_length(data) <= 30000 THEN data END AS data
      FROM (SELECT row_to_json(found)::text AS data FROM
      (SELECT ${projection.join(', ')} FROM ${ident(filter.schema)}.${ident(filter.relation)}
      WHERE ${where} LIMIT ${count + 1}) AS found) AS result`,
    values: range ? [from, to] : [equals],
    count,
  };
}

const properties = {
  schema: { type: 'string' },
  relation: { type: 'string' },
  columns: {
    type: 'array',
    minItems: 1,
    maxItems: 20,
    items: { type: 'string' },
  },
  filterColumn: { type: 'string' },
  equals: { type: ['string', 'number', 'boolean'] },
  from: { type: 'string' },
  to: { type: 'string' },
  limit: { type: 'integer', minimum: 1, maximum: 50 },
};

function databaseError(error: unknown) {
  const code = (error as { code?: string })?.code ?? '';
  if (code === '28P01')
    return new ProviderError(
      'PostgreSQL rejected the username or password. Check the username, password, and port for this server.',
    );
  if (code.startsWith('28'))
    return new ProviderError(
      'PostgreSQL rejected the database login. Check whether the server allows this user to connect to this database from this host.',
    );
  if (code === '3D000')
    return new ProviderError(
      'The requested PostgreSQL database does not exist.',
    );
  if (code === '42501')
    return new ProviderError(
      'The database role does not have the required read permission.',
    );
  if (
    code === '57014' ||
    (error instanceof Error && error.message === 'Query read timeout')
  )
    return new ProviderError('The PostgreSQL lookup timed out.');
  if (
    /CERT|SSL|TLS|SELF_SIGNED|VERIFY/.test(code) ||
    /SSL|certificate/i.test(String(error))
  )
    return new ProviderError(
      'PostgreSQL TLS verification failed. Check the hostname and trusted CA.',
    );
  if (
    !code ||
    [
      'ENOTFOUND',
      'EAI_AGAIN',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'ECONNRESET',
      'EHOSTUNREACH',
      'ENETUNREACH',
    ].includes(code)
  )
    return new ProviderError(
      'Unable to reach PostgreSQL. Check the host, port, and network or VPN.',
    );
  return new ProviderError(
    'PostgreSQL could not complete this read. Check the selected columns and filter.',
  );
}

export class PostgresConnection {
  columns: PostgresColumn[] = [];
  private sessions = new Set<() => Promise<void>>();
  private closed = false;
  private scopeLifetime = new AbortController();

  private values: Record<string, string>;
  selected: string[];

  constructor(values: Record<string, string>, selected: string[]) {
    this.values = values;
    this.selected = selected;
  }

  private async read<T>(
    query: (client: pg.Client) => Promise<T>,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    if (this.closed) throw new ProviderError('PostgreSQL is disconnected.');
    const client = new pg.Client(postgresConfig(this.values));
    client.on('error', () => {});
    let ending: Promise<void> | undefined;
    const stop = () => (ending ??= client.end().catch(() => {}));
    this.sessions.add(stop);
    const abort = () => {
      void stop();
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      await client.connect();
      const result = await query(client);
      signal?.throwIfAborted();
      if (this.closed) throw new ProviderError('PostgreSQL is disconnected.');
      return result;
    } catch (error) {
      throw error instanceof ProviderError ? error : databaseError(error);
    } finally {
      signal?.removeEventListener('abort', abort);
      this.sessions.delete(stop);
      await stop();
    }
  }

  private async discover(client: pg.Client, selected?: PostgresColumn[]) {
    // Exclude system schemas and foreign tables. Discover only columns the role can read.
    const { rows } = await client.query<PostgresColumn>(
      `
      SELECT n.nspname AS schema, c.relname AS relation, a.attname AS column, t.typname AS type
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_type t ON t.oid = a.atttypid
      WHERE c.relkind IN ('r', 'p', 'v', 'm') AND a.attnum > 0 AND NOT a.attisdropped
        AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
        AND has_schema_privilege(n.oid, 'USAGE')
        AND has_column_privilege(c.oid, a.attnum, 'SELECT')
        AND ($1::text[] IS NULL OR (n.nspname = ANY($1) AND c.relname = ANY($2::text[])))
      ORDER BY n.nspname, c.relname, a.attnum LIMIT 1001`,
      [
        selected?.map((x) => x.schema) ?? null,
        selected?.map((x) => x.relation) ?? null,
      ],
    );
    return rows;
  }

  async connect() {
    this.columns = await this.read((client) => this.discover(client));
    return this.values.database;
  }

  get notice() {
    return this.columns.length > 1000
      ? 'Showing the first 1,000 readable columns. Use a more restricted role to narrow the list.'
      : 'Choose which columns chat can use.';
  }

  private scope() {
    const selected = new Set(this.selected);
    return this.columns
      .slice(0, 1000)
      .filter((column) => selected.has(columnKey(column)));
  }

  setScope(selected: string[]) {
    this.scopeLifetime.abort();
    this.scopeLifetime = new AbortController();
    this.selected = selected;
  }

  async listTools(): Promise<Tool[]> {
    const scope = this.scope();
    if (!scope.length) return [];
    const target = this.values.name;
    return [
      {
        name: 'describe_schema',
        description: `List approved PostgreSQL columns in ${target}.`,
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'find_rows',
        description: `Find rows in PostgreSQL connection ${target} with an equality or date range filter. Use describe_schema for approved columns.`,
        inputSchema: {
          type: 'object',
          properties,
          required: ['schema', 'relation', 'columns', 'filterColumn'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
      },
    ];
  }

  async callTool(
    name: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const selected = this.scope();
    const scopeSignal = this.scopeLifetime.signal;
    const payload = await this.read(
      async (client) => {
        const matches = new Set(selected.map(columnKey));
        const live = (await this.discover(client, selected)).filter((column) =>
          matches.has(columnKey(column)),
        );
        if (name === 'describe_schema') {
          const columns: PostgresColumn[] = [];
          let size = 0;
          for (const column of live) {
            size += Buffer.byteLength(JSON.stringify(column)) + 1;
            if (size > 30000) break;
            columns.push(column);
          }
          return { columns, truncated: columns.length < live.length };
        }
        if (name !== 'find_rows')
          throw new ProviderError('Unknown PostgreSQL read.');
        const { text, values, count } = postgresLookup(live, input);
        const result = await client.query<{ data: string | null }>(
          text,
          values,
        );
        const rows: unknown[] = [];
        let size = 0;
        for (const { data } of result.rows.slice(0, count)) {
          if (data === null) continue;
          size += Buffer.byteLength(data) + 1;
          if (size > 30000) break;
          rows.push(JSON.parse(data));
        }
        return { rows, truncated: rows.length < result.rows.length };
      },
      signal ? AbortSignal.any([signal, scopeSignal]) : scopeSignal,
    );
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({
            connection: this.values.name,
            schema: input.schema,
            relation: input.relation,
            retrievedAt: new Date().toISOString(),
            ...payload,
          }),
        },
      ],
    };
  }

  finish() {}
  async close() {
    this.closed = true;
    this.scopeLifetime.abort();
    await Promise.all([...this.sessions].map((stop) => stop()));
  }
}
