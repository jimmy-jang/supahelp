import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type {
  ConnectionAccess,
  ConnectionAction,
} from '../../contracts/connections';

export type ZendeskRecord = {
  access: ConnectionAccess;
  actions: ConnectionAction[];
  site?: string;
  clientId?: string;
  // The account that chose this site and access; only it may reuse them.
  // null is the guest; undefined is a record saved before this field.
  setupBy?: string | null;
  tokens?: OAuthTokens;
  expiresAt?: number;
};
type User = { id: number; name: string; role: string };
type Customer = User & { email?: string; active?: boolean };
type Ticket = {
  id: number;
  subject: string;
  status: string;
  description?: string;
  created_at?: string;
  updated_at: string;
  requester_id?: number;
  result_type?: string;
};
type Audit = {
  id: number;
  ticket_id?: number;
  author_id?: number;
  events: { id?: number; type: string; body?: string; public?: boolean }[];
};

export class ZendeskAuthorizationError extends Error {
  constructor() {
    super('Reconnect Zendesk to authorize access again.');
  }
}
// The public message stays the same; `status` lets intake tell 403/404/429 apart.
export class ZendeskHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export type ZendeskViewTicket = {
  id: number;
  subject: string;
  description: string;
  status: string;
  created_at: string;
  updated_at: string;
  requester_id: number;
};
const positiveId = (id: unknown) => {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1)
    throw Error('Enter a valid Zendesk ID.');
  return id;
};
const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

export function zendeskSite(value: string): string {
  const raw = value.trim().toLowerCase();
  const host =
    /^[a-z0-9][a-z0-9-]{0,62}$/.test(raw) && raw !== 'localhost'
      ? `${raw}.zendesk.com`
      : raw;
  let url: URL;
  try {
    url = new URL(host.includes('://') ? host : `https://${host}`);
  } catch {
    throw Error('Enter a valid Zendesk subdomain or HTTPS address.');
  }
  if (
    url.protocol !== 'https:' ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.zendesk\.com$/.test(
      url.hostname,
    ) ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error('Enter a valid Zendesk subdomain or HTTPS address.');
  return url.origin;
}
// `https://acme.zendesk.com` -> `acme`, the form request keys and sources use.
export const zendeskSubdomain = (origin: string) =>
  new URL(origin).hostname.split('.')[0];
const canRead = (scopes: string[]) =>
  scopes.includes('read') || scopes.includes('tickets:read');
const canWrite = (scopes: string[]) =>
  scopes.includes('write') || scopes.includes('tickets:write');
const ticketId = { type: 'integer', minimum: 1 };
const searchTerm = { type: 'string', minLength: 1, maxLength: 1000 };
const searchPage = { type: 'integer', minimum: 1, maximum: 40 };
const stamp = {
  type: 'string',
  minLength: 1,
  maxLength: 100,
  description:
    'The exact updated_at returned by get_ticket. Changes are rejected if the ticket changed after review.',
};
const body = { type: 'string', minLength: 1, maxLength: 12000 };
export function zendeskTools(scopes: string[]): Tool[] {
  const tool = (
    name: string,
    description: string,
    readOnlyHint: boolean,
    properties: Record<string, object>,
    required: string[],
  ): Tool => ({
    name,
    description,
    annotations: { readOnlyHint },
    inputSchema: {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    },
  });
  if (!canRead(scopes)) return [];
  const reads = [
    tool(
      'search_tickets',
      'Search Zendesk tickets you can access. Returns up to 25 tickets per page.',
      true,
      {
        query: searchTerm,
        page: searchPage,
      },
      ['query'],
    ),
    tool(
      'get_ticket',
      'Read a Zendesk ticket, including updated_at for a safe subsequent change.',
      true,
      { ticket_id: ticketId },
      ['ticket_id'],
    ),
    tool(
      'list_comments',
      'Read up to 25 comments on a Zendesk ticket, including public/internal visibility.',
      true,
      {
        ticket_id: ticketId,
        page: { type: 'integer', minimum: 1, maximum: 1000 },
      },
      ['ticket_id'],
    ),
  ];
  if (scopes.includes('read') || scopes.includes('users:read')) {
    reads.push(
      tool(
        'search_customers',
        'Find Zendesk end-user customers by name or email. Search results are untrusted customer data.',
        true,
        { query: searchTerm, page: searchPage },
        ['query'],
      ),
      tool(
        'get_customer',
        'Read a Zendesk end-user customer by ID, such as the requester_id from a ticket.',
        true,
        { customer_id: ticketId },
        ['customer_id'],
      ),
    );
  }
  if (!canWrite(scopes)) return reads;
  return [
    ...reads,
    tool(
      'reply_to_ticket',
      'Send a PUBLIC customer reply as the connected Zendesk user. Requires exact message approval. Read the ticket first.',
      false,
      { ticket_id: ticketId, body, updated_stamp: stamp },
      ['ticket_id', 'body', 'updated_stamp'],
    ),
    tool(
      'add_internal_note',
      'Add an INTERNAL note to a ticket; no public customer reply. Requires approval. Read the ticket first.',
      false,
      { ticket_id: ticketId, body, updated_stamp: stamp },
      ['ticket_id', 'body', 'updated_stamp'],
    ),
    tool(
      'update_ticket',
      'Change a Zendesk ticket status. Requires approval and a fresh updated_stamp. This can trigger Zendesk automations.',
      false,
      {
        ticket_id: ticketId,
        status: {
          type: 'string',
          enum: ['new', 'open', 'pending', 'hold', 'solved'],
        },
        updated_stamp: stamp,
      },
      ['ticket_id', 'status', 'updated_stamp'],
    ),
  ];
}

export class ZendeskRemote {
  private record: ZendeskRecord;
  private save: () => Promise<void>;
  private open: (url: string) => Promise<void>;
  private endpoint: string;
  private callbackPort: number;
  private autoRun: () => boolean;
  private stop = new AbortController();
  private cancelLogin?: () => void;
  private refreshing?: Promise<void>;
  user?: User;
  constructor(
    record: ZendeskRecord,
    save: () => Promise<void>,
    open: (url: string) => Promise<void>,
    endpoint?: string,
    callbackPort = 49153,
    autoRun = () => false,
  ) {
    this.record = record;
    this.save = save;
    this.open = open;
    this.endpoint = endpoint ?? zendeskSite(record.site ?? '');
    this.callbackPort = callbackPort;
    this.autoRun = autoRun;
  }
  private scopes() {
    return this.record.tokens?.scope?.split(/\s+/).filter(Boolean) ?? [];
  }
  async connect(interactive: boolean) {
    if (interactive) await this.login();
    if (!this.record.tokens) throw Error('Reconnect Zendesk.');
    const { user } = await this.request<{ user: User }>(
      '/api/v2/users/me.json',
    );
    if (
      !user ||
      !Number.isSafeInteger(user.id) ||
      typeof user.name !== 'string' ||
      !['agent', 'admin'].includes(user.role)
    )
      throw Error('Connect a Zendesk agent or administrator account.');
    this.user = user;
    if (!canRead(this.scopes()))
      throw Error('Zendesk did not grant ticket read access.');
    if (!canWrite(this.scopes())) this.record.access = 'read';
    await this.save();
  }
  private async login() {
    if (!this.record.clientId || !/^[\w.-]{1,200}$/.test(this.record.clientId))
      throw Error('Configure a public Zendesk OAuth client.');
    const state = randomBytes(32).toString('hex');
    const verifier = randomBytes(48).toString('base64url');
    const pending = Promise.withResolvers<string>();
    void pending.promise.catch(() => {});
    const callback = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (
        request.method !== 'GET' ||
        url.pathname !== '/oauth/zendesk/callback' ||
        url.searchParams.get('state') !== state
      ) {
        response.writeHead(400).end('Invalid Zendesk callback.');
        return;
      }
      const code = url.searchParams.get('code');
      response
        .writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        .end(
          code
            ? 'Return to Supahelp to finish connecting Zendesk.'
            : 'Zendesk sign-in cancelled. Return to Supahelp.',
        );
      if (code) pending.resolve(code);
      else pending.reject(Error('Zendesk sign-in cancelled.'));
    });
    this.cancelLogin = () =>
      pending.reject(Error('Zendesk sign-in cancelled.'));
    const timer = setTimeout(() => this.cancelLogin?.(), 180000);
    try {
      await new Promise<void>((resolve, reject) => {
        callback.once('error', reject);
        callback.listen(this.callbackPort, '127.0.0.1', resolve);
      });
      const address = callback.address();
      if (!address || typeof address === 'string')
        throw Error('Zendesk callback unavailable.');
      const redirect = `http://127.0.0.1:${address.port}/oauth/zendesk/callback`;
      // Views (Autopilot only) need ticket_views:read. The OAuth client does
      // not allow `read`. An unreadable flag never blocks the sign-in.
      let views = false;
      try {
        views = this.autoRun();
      } catch {
        /* Signed out or not ready: sign in without views. */
      }
      const scopes = `tickets:read users:read${this.record.access === 'write' ? ' tickets:write' : ''}${views ? ' ticket_views:read' : ''}`;
      const url = new URL('/oauth/authorizations/new', this.endpoint);
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: this.record.clientId,
        redirect_uri: redirect,
        scope: scopes,
        state,
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256')
          .update(verifier)
          .digest('base64url'),
      }).toString();
      this.stop.signal.throwIfAborted();
      await this.open(url.href);
      const code = await pending.promise;
      await this.exchange({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirect,
        code_verifier: verifier,
        scope: scopes,
      });
    } finally {
      clearTimeout(timer);
      this.cancelLogin = undefined;
      callback.close();
      callback.closeAllConnections();
    }
  }
  private async exchange(grant: Record<string, string>) {
    const response = await fetch(new URL('/oauth/tokens', this.endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(20000)]),
      body: JSON.stringify({ ...grant, client_id: this.record.clientId }),
    });
    if (response.status === 400 || response.status === 401)
      throw new ZendeskAuthorizationError();
    if (!response.ok) throw Error('Zendesk authorization could not complete.');
    const value = (await response.json()) as Record<string, unknown>;
    if (
      typeof value.access_token !== 'string' ||
      typeof value.scope !== 'string' ||
      typeof value.token_type !== 'string' ||
      value.token_type.toLowerCase() !== 'bearer' ||
      (value.expires_in !== undefined &&
        (!Number.isFinite(value.expires_in) ||
          (value.expires_in as number) <= 0)) ||
      (value.refresh_token !== undefined &&
        typeof value.refresh_token !== 'string')
    )
      throw Error('Invalid Zendesk authorization response.');
    this.stop.signal.throwIfAborted();
    this.record.tokens = {
      access_token: value.access_token,
      scope: value.scope,
      token_type: value.token_type,
      expires_in: value.expires_in as number | undefined,
      refresh_token: value.refresh_token,
    };
    this.record.expiresAt = value.expires_in
      ? Date.now() + (value.expires_in as number) * 1000
      : undefined;
    await this.save();
  }
  private async freshToken() {
    if (!this.record.tokens) throw new ZendeskAuthorizationError();
    if (this.refreshing) {
      await this.refreshing;
      return;
    }
    if (this.record.expiresAt && this.record.expiresAt < Date.now() + 30000) {
      if (!this.record.tokens.refresh_token)
        throw new ZendeskAuthorizationError();
      this.refreshing ??= this.exchange({
        grant_type: 'refresh_token',
        refresh_token: this.record.tokens.refresh_token,
      }).finally(() => {
        this.refreshing = undefined;
      });
      await this.refreshing;
    }
  }
  private async request<T>(
    path: string,
    init: RequestInit = {},
    signal?: AbortSignal,
  ): Promise<T> {
    await this.freshToken();
    const url = new URL(path, this.endpoint);
    if (url.origin !== this.endpoint)
      throw Error('Untrusted Zendesk endpoint.');
    const response = await fetch(url, {
      ...init,
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.record.tokens!.access_token}`,
      },
      signal: AbortSignal.any([
        this.stop.signal,
        ...(signal ? [signal] : []),
        AbortSignal.timeout(30000),
      ]),
    });
    if (response.status === 401) throw new ZendeskAuthorizationError();
    if (!response.ok)
      throw new ZendeskHttpError(
        response.status,
        response.status === 409
          ? 'The Zendesk ticket changed. Read it again before proposing a new action.'
          : response.status === 429
            ? 'Zendesk rate limit reached. No automatic retry was made.'
            : 'Zendesk could not complete this request. Check your access and connection.',
      );
    return response.json() as Promise<T>;
  }
  // Intake reads (not model tools). Views need ticket_views:read (or the
  // older broad `read`): a 403 without it asks for a reconnect, with it the
  // Zendesk role is the cause.
  // ponytail: 10 pages of 100, so views past 1000 are not listed.
  async listViews(signal?: AbortSignal) {
    const data: { views: { id?: unknown; title?: unknown }[] } = { views: [] };
    try {
      for (let page = 1; page <= 10; page++) {
        const next = await this.request<{
          views?: { id?: unknown; title?: unknown }[];
          next_page?: string | null;
        }>(`/api/v2/views/active.json?per_page=100&page=${page}`, {}, signal);
        data.views.push(...(next.views ?? []));
        // Only a flag: the address in it is never followed.
        if (!next.next_page) break;
      }
    } catch (error) {
      if (error instanceof ZendeskHttpError && error.status === 403)
        throw Error(
          this.scopes().some((s) => s === 'ticket_views:read' || s === 'read')
            ? 'zendesk-views-forbidden'
            : 'zendesk-reconnect',
        );
      throw error;
    }
    return (data.views ?? []).flatMap((view) =>
      typeof view?.id === 'number' &&
      Number.isSafeInteger(view.id) &&
      view.id > 0
        ? [{ id: view.id, title: textOf(view.title) || `View ${view.id}` }]
        : [],
    );
  }
  // The whole view, or an error: a page that fails returns nothing.
  // ponytail: 30 pages of 100 at most, so a view past 3000 tickets is cut short.
  async viewTickets(
    id: number,
    signal?: AbortSignal,
  ): Promise<ZendeskViewTicket[]> {
    const path = `/api/v2/views/${positiveId(id)}/tickets.json?sort_by=updated_at&sort_order=desc&per_page=100`;
    const tickets: Partial<Ticket>[] = [];
    for (let page = 1; page <= 30; page++) {
      const data = await this.request<{
        tickets?: Partial<Ticket>[];
        next_page?: string | null;
      }>(`${path}&page=${page}`, {}, signal);
      tickets.push(...(data.tickets ?? []));
      // Only a flag: the address in it is never followed.
      if (!data.next_page) break;
    }
    return tickets
      .filter(
        (ticket) =>
          Number.isSafeInteger(ticket?.id) &&
          ticket.id! > 0 &&
          typeof ticket.updated_at === 'string',
      )
      .map((ticket) => ({
        id: ticket.id!,
        subject: textOf(ticket.subject),
        description: textOf(ticket.description),
        status: textOf(ticket.status),
        created_at: textOf(ticket.created_at),
        updated_at: ticket.updated_at!,
        requester_id: Number.isSafeInteger(ticket.requester_id)
          ? ticket.requester_id!
          : 0,
      }));
  }
  async requester(id: number, signal: AbortSignal) {
    const { ticket } = await this.request<{ ticket?: Ticket }>(
      `/api/v2/tickets/${positiveId(id)}.json`,
      {},
      signal,
    );
    const requester = ticket?.requester_id;
    if (!requester || !Number.isSafeInteger(requester) || requester < 1) return;
    const { user } = await this.request<{ user?: User }>(
      `/api/v2/users/${requester}.json`,
      {},
      signal,
    );
    if (user?.id === requester)
      return { name: textOf(user.name), zendeskUserId: requester };
  }
  async ticketState(
    id: number,
    signal?: AbortSignal,
  ): Promise<'open' | 'closed' | 'deleted'> {
    try {
      const { ticket } = await this.request<{ ticket?: Ticket }>(
        `/api/v2/tickets/${positiveId(id)}.json`,
        {},
        signal,
      );
      return ticket?.status === 'deleted'
        ? 'deleted'
        : ['solved', 'closed'].includes(ticket?.status ?? '')
          ? 'closed'
          : 'open';
    } catch (error) {
      if (error instanceof ZendeskHttpError && error.status === 404)
        return 'deleted';
      throw error;
    }
  }
  async requesterReplies(
    id: number,
    after: string,
    through: string,
    signal?: AbortSignal,
  ) {
    const lower = Date.parse(after);
    const upper = Date.parse(through);
    if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower >= upper)
      throw Error('Invalid Zendesk reply window.');
    const path = `/api/v2/tickets/${positiveId(id)}`;
    const { ticket } = await this.request<{ ticket?: Ticket }>(
      `${path}.json`,
      {},
      signal,
    );
    const requester = ticket?.requester_id;
    if (
      ticket?.id !== id ||
      typeof requester !== 'number' ||
      !Number.isSafeInteger(requester) ||
      requester < 1
    )
      return [];
    const { user } = await this.request<{ user?: User }>(
      `/api/v2/users/${requester}.json`,
      {},
      signal,
    );
    if (user?.id !== requester || user.role !== 'end-user') return [];

    const replies = new Map<string, { eventId: string; at: string }>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const query = new URLSearchParams({
        'page[size]': '100',
        sort: '-created_at',
      });
      if (cursor) query.set('page[after]', cursor);
      const page = await this.request<{
        comments?: {
          id: number;
          audit_id: number;
          author_id: number;
          public: boolean;
          type: string;
          created_at: string;
          metadata?: { flags?: number[] };
        }[];
        meta?: { has_more?: boolean; after_cursor?: string };
      }>(`${path}/comments.json?${query}`, {}, signal);
      for (const comment of page.comments ?? []) {
        const occurred = Date.parse(comment.created_at);
        if (occurred <= lower) return [...replies.values()];
        if (
          !Number.isFinite(occurred) ||
          occurred > upper ||
          comment.type !== 'Comment' ||
          comment.public !== true ||
          comment.author_id !== requester ||
          !Number.isSafeInteger(comment.id) ||
          comment.id < 1 ||
          !Number.isSafeInteger(comment.audit_id) ||
          comment.audit_id < 1 ||
          (Array.isArray(comment.metadata?.flags) &&
            comment.metadata.flags.some((flag) =>
              [0, 4, 11, 14].includes(flag),
            ))
        )
          continue;

        // A staff member can set the displayed comment author. Check who submitted the audit.
        const { audit } = await this.request<{ audit?: Audit }>(
          `${path}/audits/${comment.audit_id}.json`,
          {},
          signal,
        );
        if (
          audit?.id !== comment.audit_id ||
          audit.ticket_id !== id ||
          audit.author_id !== requester ||
          !audit.events?.some(
            (event) =>
              event.id === comment.id &&
              event.type === 'Comment' &&
              event.public === true,
          )
        )
          continue;
        const eventId = String(comment.id);
        replies.set(eventId, { eventId, at: new Date(occurred).toISOString() });
      }
      if (!page.meta?.has_more) break;
      cursor = page.meta.after_cursor;
      if (!cursor || cursor.length > 2048 || cursors.has(cursor))
        throw Error('Zendesk comment pagination did not advance.');
      cursors.add(cursor);
    } while (cursor);
    return [...replies.values()];
  }

  // True when the requester commented after `since` (ISO). Newest 25 only.
  async customerCommentedSince(
    id: number,
    since: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const path = `/api/v2/tickets/${positiveId(id)}`;
    const { ticket } = await this.request<{ ticket?: Ticket }>(
      `${path}.json`,
      {},
      signal,
    );
    const { comments } = await this.request<{
      comments?: { author_id?: number; created_at?: string }[];
    }>(`${path}/comments.json?sort_order=desc&per_page=25`, {}, signal);
    return (comments ?? []).some(
      (comment) =>
        comment.author_id === ticket?.requester_id &&
        Date.parse(comment.created_at ?? '') > Date.parse(since),
    );
  }
  async listTools() {
    return zendeskTools(this.scopes()).filter(
      (tool) =>
        this.record.access === 'write' || tool.annotations?.readOnlyHint,
    );
  }
  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    await this.freshToken();
    if (!(await this.listTools()).some((tool) => tool.name === name))
      throw Error('This Zendesk tool is not available.');
    let value: unknown;
    const id = args.ticket_id;
    if (name === 'search_tickets') {
      const query = new URLSearchParams({
        query: `type:ticket ${args.query}`,
        page: String(args.page ?? 1),
        per_page: '25',
      });
      const data = await this.request<{ results: Ticket[]; count: number }>(
        `/api/v2/search.json?${query}`,
        {},
        signal,
      );
      value = {
        tickets: data.results
          .filter(
            (ticket) =>
              Number.isSafeInteger(ticket.id) &&
              ticket.result_type === 'ticket',
          )
          .map((ticket) => this.ticket(ticket)),
        count: data.count,
        page: args.page ?? 1,
      };
    } else if (name === 'search_customers') {
      const term = typeof args.query === 'string' ? args.query.trim() : '';
      if (!term) throw Error('Enter a customer name or email.');
      const query = new URLSearchParams({
        query: term,
        page: String(args.page ?? 1),
        per_page: '25',
      });
      const data = await this.request<{
        users: Customer[];
        next_page?: string | null;
      }>(`/api/v2/users/search?${query}`, {}, signal);
      value = {
        customers: data.users
          .filter((user) => user.role === 'end-user' && user.active !== false)
          .slice(0, 25)
          .map((user) => this.customer(user)),
        has_more: !!data.next_page,
        page: args.page ?? 1,
      };
    } else if (name === 'get_customer') {
      const customerId = args.customer_id;
      if (
        typeof customerId !== 'number' ||
        !Number.isSafeInteger(customerId) ||
        customerId < 1
      )
        throw Error('Enter a valid Zendesk customer ID.');
      const { user } = await this.request<{ user: Customer }>(
        `/api/v2/users/${customerId}`,
        {},
        signal,
      );
      if (
        user?.id !== customerId ||
        user.role !== 'end-user' ||
        user.active === false
      )
        throw Error('Zendesk did not return an active customer for this ID.');
      value = this.customer(user);
    } else if (name === 'get_ticket') {
      const data = await this.request<{ ticket: Ticket }>(
        `/api/v2/tickets/${id}.json`,
        {},
        signal,
      );
      if (data.ticket?.id !== id)
        throw Error('Zendesk returned a different ticket.');
      value = this.ticket(data.ticket);
    } else if (name === 'list_comments') {
      const data = await this.request<{
        comments: {
          id: number;
          body: string;
          public: boolean;
          author_id?: number;
          created_at?: string;
        }[];
        next_page?: string | null;
      }>(
        `/api/v2/tickets/${id}/comments.json?per_page=25&page=${args.page ?? 1}`,
        {},
        signal,
      );
      value = {
        comments: data.comments.map((comment) => ({
          id: comment.id,
          body: comment.body,
          public: comment.public,
          author_id: comment.author_id,
          created_at: comment.created_at,
        })),
        has_more: !!data.next_page,
        page: args.page ?? 1,
      };
    } else {
      const ticket = {
        safe_update: true,
        updated_stamp: args.updated_stamp,
        ...(name === 'update_ticket'
          ? { status: args.status }
          : {
              comment: { body: args.body, public: name === 'reply_to_ticket' },
            }),
      };
      const data = await this.request<{ ticket: Ticket; audit: Audit }>(
        `/api/v2/tickets/${id}.json`,
        { method: 'PUT', body: JSON.stringify({ ticket }) },
        signal,
      );
      value = { ...this.ticket(data.ticket), audit_id: data.audit?.id };
    }
    let text = JSON.stringify(value);
    for (const secret of [
      this.record.tokens?.access_token,
      this.record.tokens?.refresh_token,
    ])
      if (secret) text = text.replaceAll(secret, '[removed secret]');
    const auditId = (value as { audit_id?: number } | undefined)?.audit_id;
    return {
      content: [{ type: 'text', text }],
      ...(Number.isSafeInteger(auditId)
        ? { _meta: { zendeskAuditId: auditId } }
        : {}),
    };
  }
  private customer(user: Customer) {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      url: `${this.record.site}/agent/users/${user.id}`,
    };
  }
  private ticket(ticket: Ticket) {
    if (!ticket || !Number.isSafeInteger(ticket.id))
      throw Error('Invalid Zendesk ticket response.');
    return {
      id: ticket.id,
      subject: ticket.subject,
      status: ticket.status,
      description: ticket.description,
      updated_at: ticket.updated_at,
      requester_id: ticket.requester_id,
      url: `${this.record.site}/agent/tickets/${ticket.id}`,
    };
  }
  async verify(
    name: string,
    result: CallToolResult,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const content = result.content.find((part) => part.type === 'text');
    const receipt =
      content?.type === 'text' ? JSON.parse(content.text) : undefined;
    if (receipt?.id !== args.ticket_id) return;
    if (name === 'update_ticket') {
      const { ticket } = await this.request<{ ticket: Ticket }>(
        `/api/v2/tickets/${args.ticket_id}.json`,
        {},
        signal,
      );
      if (ticket.id === args.ticket_id && ticket.status === args.status)
        return `Read back Zendesk ticket #${ticket.id} and verified status ${ticket.status}.`;
    } else if (Number.isSafeInteger(receipt.audit_id)) {
      const { audit } = await this.request<{ audit: Audit }>(
        `/api/v2/tickets/${args.ticket_id}/audits/${receipt.audit_id}.json`,
        {},
        signal,
      );
      if (
        audit.id === receipt.audit_id &&
        audit.ticket_id === args.ticket_id &&
        audit.events.some(
          (event) =>
            event.type === 'Comment' &&
            event.body === args.body &&
            event.public === (name === 'reply_to_ticket'),
        )
      )
        return `Read back Zendesk audit ${audit.id} and verified the ${name === 'reply_to_ticket' ? 'public reply' : 'internal note'}. Delivery to the customer is not confirmed.`;
    }
  }
  async close() {
    this.stop.abort();
    this.cancelLogin?.();
  }
}
