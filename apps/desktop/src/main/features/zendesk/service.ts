import type {
  DraftReview,
  ZendeskDecision,
} from '../../../contracts/connections.ts';
import type { ZendeskSetup, ZendeskSnapshot } from '../../../contracts/zendesk';
import {
  ZendeskAuthorizationError,
  ZendeskRemote,
  zendeskSite,
  zendeskSubdomain,
  zendeskTools,
  type ZendeskRecord,
} from '../../integrations/zendesk.ts';
import {
  actionReceipt,
  ConnectionActions,
  verifiedWrites,
} from '../connections/actions.ts';

type Remote = Pick<
  ZendeskRemote,
  | 'connect'
  | 'listTools'
  | 'callTool'
  | 'verify'
  | 'close'
  | 'user'
  | 'listViews'
  | 'viewTickets'
  | 'ticketState'
  | 'requester'
  | 'customerCommentedSince'
  | 'requesterReplies'
>;
type Store = {
  load(): Promise<ZendeskRecord | undefined>;
  save(value: ZendeskRecord): Promise<void>;
};
const effect = (args: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(args).filter(([key]) => key !== 'updated_stamp'),
  );

export class ZendeskConnector {
  private record: ZendeskRecord = { access: 'read', actions: [] };
  private remote?: Remote;
  private state: ZendeskSnapshot['state'] = 'disconnected';
  private message?: string;
  private revision = 0;
  private epoch = 0;
  private connecting = false;
  private loaded: Promise<void>;
  private saving = Promise.resolve();
  private store: Store;
  private open: (url: string) => Promise<void>;
  private changed: (snapshot: ZendeskSnapshot) => void;
  private createRemote: (
    record: ZendeskRecord,
    save: () => Promise<void>,
    open: (url: string) => Promise<void>,
  ) => Remote;
  private actions: ConnectionActions;
  private accountContext?: {
    principal(): string | null;
    generation(): number;
    canUse(): Promise<boolean>;
    canManage?(): Promise<boolean>;
  };
  private restoring?: Promise<void>;
  private defaultClientId?: string;
  constructor(
    store: Store,
    open: (url: string) => Promise<void>,
    changed: (snapshot: ZendeskSnapshot) => void,
    createRemote = (
      record: ZendeskRecord,
      save: () => Promise<void>,
      open: (url: string) => Promise<void>,
    ): Remote => new ZendeskRemote(record, save, open),
    defaultClientId?: string,
    accountContext?: {
      principal(): string | null;
      generation(): number;
      canUse(): Promise<boolean>;
      canManage?(): Promise<boolean>;
    },
  ) {
    this.accountContext = accountContext;
    this.store = store;
    this.open = open;
    this.changed = changed;
    this.createRemote = createRemote;
    this.record.clientId = defaultClientId;
    this.defaultClientId = defaultClientId;
    this.actions = new ConnectionActions(
      'Zendesk',
      () => this.record.actions,
      () => this.save(),
      () => this.publish(),
      () => ({
        account: `${this.record.site}${this.remote?.user?.name ? ` · ${this.remote.user.name}` : ''}`,
        scope: this.record.site,
        ...(accountContext?.principal()
          ? { principal: accountContext.principal()! }
          : {}),
      }),
    );
    this.loaded = this.load();
  }
  private async load() {
    try {
      const saved = await this.store.load();
      if (!saved) return;
      this.record = saved;
      this.actions.recover();
      await this.save();
      if (
        saved.tokens &&
        (!this.accountContext || (await this.accountContext.canUse()))
      )
        await this.establish(false);
    } catch {
      this.state = 'error';
      this.message =
        'Zendesk could not reconnect. Check the OAuth client and your access. Saved action receipts are kept.';
    }
    this.publish();
  }
  private save() {
    const value = structuredClone(this.record);
    const next = this.saving.catch(() => {}).then(() => this.store.save(value));
    this.saving = next;
    return next;
  }
  private scopes() {
    return this.record.tokens?.scope?.split(/\s+/).filter(Boolean) ?? [];
  }
  snapshot(): ZendeskSnapshot {
    const scopes = this.scopes();
    const write =
      this.record.access === 'write' &&
      scopes.some((scope) => scope === 'write' || scope === 'tickets:write');
    return structuredClone({
      revision: this.revision,
      state: this.state,
      access: write ? 'write' : 'read',
      site: this.record.site,
      ...(this.record.site
        ? {
            setup: { site: this.record.site, access: this.record.access },
            setupBy: this.record.setupBy,
          }
        : {}),
      clientId: this.defaultClientId,
      account: this.remote?.user?.name,
      role: this.remote?.user?.role,
      scopes,
      message: this.message,
      tools:
        this.state === 'connected'
          ? zendeskTools(scopes)
              .filter((tool) => write || tool.annotations?.readOnlyHint)
              .map((tool) => ({
                name: tool.name,
                description: tool.description,
                readOnly: tool.annotations?.readOnlyHint === true,
              }))
          : [],
      actions: this.record.actions,
    });
  }
  private publish() {
    this.revision++;
    this.changed(this.snapshot());
  }
  async status() {
    await this.loaded;
    if (
      this.state === 'disconnected' &&
      this.record.tokens &&
      (!this.accountContext ||
        (await (this.accountContext.canManage?.() ??
          this.accountContext.canUse())))
    ) {
      this.restoring ??= this.establish(false)
        .catch(() => {
          this.state = 'error';
          this.message = 'Zendesk could not reconnect. Reconnect in Settings.';
        })
        .finally(() => {
          this.restoring = undefined;
          this.publish();
        });
      await this.restoring;
    }
    return this.snapshot();
  }
  private async establish(interactive: boolean, guard?: () => void) {
    const epoch = this.epoch;
    this.record.site = zendeskSite(this.record.site ?? '');
    const remote = this.createRemote(
      this.record,
      async () => {
        if (epoch !== this.epoch) throw Error('Zendesk disconnected.');
        if (this.state === 'connecting') guard?.();
        await this.save();
        this.publish();
      },
      this.open,
    );
    this.remote = remote;
    // Read before the await: the account may switch while it runs.
    const by = this.accountContext?.principal();
    const generation = this.accountContext?.generation();
    await remote.connect(interactive);
    guard?.();
    if (epoch !== this.epoch) {
      await remote.close();
      throw Error('Zendesk disconnected.');
    }
    this.state = 'connected';
    this.message = undefined;
    // A record saved before setupBy existed: every caller checked that this
    // account may use the connection, so it is this account's setup, unless
    // the account changed meanwhile.
    if (
      this.record.setupBy === undefined &&
      this.accountContext &&
      by !== undefined &&
      this.accountContext.principal() === by &&
      this.accountContext.generation() === generation
    )
      this.record.setupBy = by;
  }
  async connect(setup: ZendeskSetup, guard?: () => void) {
    await this.loaded;
    await this.restoring;
    const site = zendeskSite(setup.site);
    const clientId = this.defaultClientId;
    if (!clientId)
      throw Error(
        'Supahelp’s Zendesk sign-in is not configured in this build. Contact Supahelp support.',
      );
    if (
      !/^[\w.-]{1,200}$/.test(clientId) ||
      !['read', 'write'].includes(setup.access)
    )
      throw Error('Choose valid Zendesk OAuth settings.');
    if (this.connecting) throw Error('Zendesk sign-in is already in progress.');
    this.connecting = true;
    try {
      await this.disconnect(guard);
      guard?.();
      this.record.site = site;
      this.record.clientId = clientId;
      this.record.access = setup.access;
      // Explicit null for the guest, so it never reads as an older record.
      this.record.setupBy = this.accountContext
        ? this.accountContext.principal()
        : undefined;
      this.state = 'connecting';
      this.publish();
      const epoch = this.epoch;
      try {
        await this.establish(true, guard);
        guard?.();
        await this.save();
      } catch {
        if (epoch === this.epoch) {
          this.state = 'error';
          this.message =
            'Zendesk did not connect. Check the public OAuth client ID, registered callback and agent access, then try again.';
          await this.remote?.close();
        }
      }
      this.publish();
      return this.snapshot();
    } finally {
      this.connecting = false;
    }
  }
  // Signs in again with the stored site and access, so a failed or cancelled
  // attempt never falls back to a blank form or to read-only.
  async reconnect(guard?: () => void) {
    await this.loaded;
    const { site, access, setupBy } = this.record;
    const context = this.accountContext;
    // An older record has no setupBy: only the stored owner may reuse it.
    const mine =
      !context ||
      (setupBy === undefined
        ? await (context.canManage?.() ?? context.canUse())
        : setupBy === context.principal());
    if (!site || !mine)
      throw Error('Connect Zendesk in Settings → Connections.');
    return this.connect({ site, access }, guard);
  }
  async disconnect(guard?: () => void) {
    await this.loaded;
    guard?.();
    this.epoch++;
    this.actions.cancelAll();
    const remote = this.remote;
    this.remote = undefined;
    this.record = {
      access: this.record.access,
      actions: this.record.actions,
      site: this.record.site,
      clientId: this.record.clientId,
      setupBy: this.record.setupBy,
    };
    this.state = 'disconnected';
    this.message = undefined;
    await this.save();
    await remote?.close();
    this.publish();
  }
  resumeChat(id: string) {
    this.actions.resumeChat(id);
  }
  cancelCase(id: string) {
    return this.actions.cancelCase(id);
  }
  cancelChat(id: string) {
    this.actions.cancelChat(id);
  }
  async decide(id: string, decision: ZendeskDecision) {
    await this.loaded;
    return this.actions.decide(id, decision);
  }
  private async authorized<T>(
    remote: Remote,
    epoch: number,
    run: () => Promise<T>,
  ) {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ZendeskAuthorizationError && epoch === this.epoch) {
        this.epoch++;
        this.state = 'error';
        this.message =
          'Zendesk authorization expired or was revoked. Sign in again to restore access.';
        this.actions.cancelAll();
        this.publish();
        await remote.close();
      }
      throw error;
    }
  }
  async agent(
    chatId: string,
    source?: { caseId: string; resolutionId: string },
    guard?: () => void,
    pending?: (id: string) => void,
    replyIndex?: () => number | undefined,
  ) {
    const accountGeneration = this.accountContext?.generation();
    if (this.accountContext && !(await this.accountContext.canUse())) return;
    await this.status();
    await this.loaded;
    if (this.state !== 'connected' || !this.remote) return;
    const epoch = this.epoch;
    const remote = this.remote;
    const tools = await this.authorized(remote, epoch, () =>
      remote.listTools(),
    );
    const active = () => {
      guard?.();
      if (
        accountGeneration !== this.accountContext?.generation() ||
        epoch !== this.epoch ||
        this.state !== 'connected' ||
        this.actions.isCancelled(chatId)
      )
        throw Error('Zendesk disconnected or the request was cancelled.');
    };
    return {
      tools: [
        ...tools,
        {
          name: 'check_reply_receipt',
          description:
            'Check an earlier public reply in this chat using its saved Zendesk audit.',
          annotations: { readOnlyHint: true },
          inputSchema: {
            type: 'object' as const,
            properties: { id: { type: 'string' } },
            required: ['id'],
            additionalProperties: false,
          },
        },
      ],
      call: async (
        name: string,
        args: Record<string, unknown>,
        signal?: AbortSignal,
        draftReview?: DraftReview,
      ) => {
        active();
        if (name === 'check_reply_receipt') {
          signal?.throwIfAborted();
          const action = this.record.actions.find(
            (item) =>
              item.id === args.id &&
              item.chatId === chatId &&
              item.tool === 'reply_to_ticket' &&
              item.scope === this.record.site &&
              (item.principal ?? null) ===
                (this.accountContext?.principal() ?? null),
          );
          if (!action) throw Error('Reply receipt unavailable.');
          if (action.status === 'unknown' && action.zendeskAuditId) {
            try {
              const evidence = {
                id: action.arguments.ticket_id,
                audit_id: action.zendeskAuditId,
              };
              const message = await this.authorized(remote, epoch, () =>
                remote.verify(
                  action.tool,
                  {
                    content: [{ type: 'text', text: JSON.stringify(evidence) }],
                  },
                  action.arguments,
                  signal ?? new AbortController().signal,
                ),
              );
              active();
              signal?.throwIfAborted();
              if (message && action.status === 'unknown') {
                action.status = 'verified';
                action.message = message;
                await this.save();
                this.publish();
                if (!action.source)
                  verifiedWrites.listener?.(chatId, actionReceipt(action));
              }
            } catch {
              signal?.throwIfAborted();
            }
          }
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({ receipt: actionReceipt(action) }),
              },
            ],
          };
        }
        const tool = tools.find((item) => item.name === name);
        if (!tool) throw Error('This Zendesk tool is not available.');
        return this.actions.run(
          chatId,
          tool,
          args,
          active,
          (input, callSignal) =>
            this.authorized(remote, epoch, () =>
              remote.callTool(name, input, callSignal),
            ),
          signal,
          tool.annotations?.readOnlyHint === true
            ? undefined
            : (result, input, callSignal) =>
                this.authorized(remote, epoch, () =>
                  remote.verify(name, result, input, callSignal),
                ),
          effect,
          source,
          pending,
          replyIndex?.(),
          draftReview,
        );
      },
    };
  }
  // Autopilot intake reads: not model tools, so no chat, approval or receipt.
  listViews(signal?: AbortSignal) {
    return this.intake((remote) => remote.listViews(signal));
  }
  viewTickets(id: number, signal?: AbortSignal) {
    return this.intake((remote) => remote.viewTickets(id, signal));
  }
  requester(site: string, id: number, signal: AbortSignal) {
    return this.intake((remote) =>
      this.record.site && zendeskSubdomain(this.record.site) === site
        ? remote.requester(id, signal)
        : Promise.resolve(undefined),
    );
  }
  requesterReplies(
    site: string,
    id: number,
    after: string,
    through: string,
    signal: AbortSignal,
  ) {
    return this.intake((remote) => {
      if (!this.record.site || zendeskSubdomain(this.record.site) !== site)
        throw Error('The Zendesk connection changed.');
      return remote.requesterReplies(id, after, through, signal);
    });
  }

  ticketState(id: number, signal?: AbortSignal) {
    return this.intake((remote) => remote.ticketState(id, signal));
  }
  customerCommentedSince(id: number, since: string, signal?: AbortSignal) {
    return this.intake((remote) =>
      remote.customerCommentedSince(id, since, signal),
    );
  }
  private async intake<T>(read: (remote: Remote) => Promise<T>) {
    const accountGeneration = this.accountContext?.generation();
    if (this.accountContext && !(await this.accountContext.canUse()))
      throw Error('Zendesk is not connected.');
    await this.loaded;
    const remote = this.remote;
    if (this.state !== 'connected' || !remote)
      throw Error('Zendesk is not connected.');
    const epoch = this.epoch;
    const value = await this.authorized(remote, epoch, () => read(remote));
    if (
      accountGeneration !== this.accountContext?.generation() ||
      epoch !== this.epoch
    )
      throw Error('Zendesk disconnected or the request was cancelled.');
    return value;
  }
  async close() {
    await this.loaded;
    this.actions.cancelAll();
    await this.remote?.close();
    await this.saving;
  }
}
