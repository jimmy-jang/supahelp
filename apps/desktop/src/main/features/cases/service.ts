import {
  caseEntryTextLimit,
  isCaseEntryKind,
} from '../../../contracts/cases.ts';
import { normalizeLookup } from '../playbooks/search-index.ts';
import { randomUUID } from 'node:crypto';
import {
  checkedDecision,
  checkedHandoff,
  parseRequestKey,
  type Decision,
  type DecisionOutcome,
  type Handoff,
  type RequestKey,
  type RequestRef,
  type RunDevice,
  type RunLogItem,
} from '@supahelp/contracts/auto-run';
import type { ContextStamp } from '../../../contracts/accounts';
import type {
  CaseRecord,
  CaseSnapshot,
  CaseUpdate,
  Customer,
  CaseRequester,
  CustomerDirectory,
  CustomerSave,
  EntryValue,
  SectionKey,
} from '../../../contracts/cases';
import type { ModelSelection } from '../../../contracts/chat';
import { checkedTitle, type TitleEdit } from '../../../contracts/titles.ts';
import type { Encryption } from '../../platform/auth-store';
import {
  maskCasePatterns,
  maskForTeam,
  type CaseMaskingField,
} from './masking.ts';
import {
  checkedCustomerSelection,
  customerEmailKey,
  customerUsernameKey,
  isManualCaseStatus,
  type CustomerInput,
} from '@supahelp/contracts/cases';
import { liveStatus, type LiveInputs } from './status.ts';
import { PERSONAL, type CaseRows, type CaseStore } from './store.ts';

// Personal records belong to this computer; signing in never relabels their owner.
export const LOCAL_PERSON = 'local';
export const CHANGED_SINCE = 'Changed since. Edit it instead.';
// A source item the server would not store as it was.
const UNSTORED = 'This request could not be stored. Open it in the source.';
const PILLS = {
  findings: ['Confirmed', 'Ruled out', 'Guess'],
  actions: ['Proposed'],
  questions: ['Open', 'Answered'],
};
const VALUE_KEYS = ['section', 'kind', 'label', 'text', 'detail', 'pill'];
export type CaseOperation = {
  // Set only by the trusted human-edit IPC, never by model tool arguments.
  humanEditRequestId?: string;
  context: ContextStamp;
  selection?: ModelSelection;
  signal: AbortSignal;
  guard?: () => void;
  committed?: (update: CaseUpdate) => void;
  undone?: (caseId: string, changeId: string) => void;
  // A team Auto run's writes: the owner revision the run started with (T20).
  runOwnerRevision?: number;
};
type RequesterDetails = {
  name?: string;
  email?: string;
  zendeskUserId?: number;
  slackUserId?: string;
};

function sourceCustomer(
  ref: RequestRef,
  requester: RequesterDetails | undefined,
): CustomerInput | undefined {
  const name = requester?.name;
  if (!name) return;
  if (ref.kind === 'zendesk' && requester.zendeskUserId)
    return {
      name,
      username: String(requester.zendeskUserId),
      usernameScope: `Zendesk / ${ref.subdomain}`,
    };
  if (ref.kind === 'slack' && requester.slackUserId)
    return {
      name,
      username: requester.slackUserId,
      usernameScope: `Slack / ${ref.team}`,
    };
  if ((ref.kind === 'gmail' || ref.kind === 'outlook') && requester.email)
    return { name, email: requester.email };
}

export type CaseEnvironment = {
  context(): ContextStamp;
  assertContext(context: ContextStamp): void;
  encryption: Encryption;
  // The connected Zendesk site's subdomain, such as `acme`.
  zendeskSubdomain?: () => string | undefined;
  lookupRequester?: (
    request: RequestRef,
    signal: AbortSignal,
  ) => RequesterDetails | undefined | Promise<RequesterDetails | undefined>;
};

// A claim the server refused or never answered, as a code IPC can word.
function claimError(error: unknown) {
  const code = (error as { code?: unknown }).code;
  // The server's Auto run gate: off for this workspace.
  if (code === 'forbidden') return Error('unavailable');
  // No answer (fetch failed or timed out, or the server was unavailable): the claim may
  // or may not have landed.
  if (
    error instanceof TypeError ||
    (error as { name?: unknown }).name === 'TimeoutError' ||
    code === 'unavailable'
  )
    return Error('claim-unconfirmed');
  return error;
}

// A release hand-off, masked and cut back to the stored limits.
function maskedHandoff(value: Handoff, masking = maskCasePatterns): Handoff {
  const mask = (text: string, max: number) => masking(text).slice(0, max);
  return {
    ...value,
    found: value.found.map((line) => mask(line, 500)),
    notDone: value.notDone.map((line) => mask(line, 500)),
    next: mask(value.next, 1000),
    ...(value.draftReply === undefined
      ? {}
      : { draftReply: mask(value.draftReply, 4000) }),
    ...(value.stoppedDetail === undefined
      ? {}
      : { stoppedDetail: mask(value.stoppedDetail, 500) }),
  };
}

// The API's copy of checkedHandoff refuses unknown keys, and a refused
// run-status is dropped whole: a team hand-off is sent without the decision.
// ponytail: remove when the API copy of checkedHandoff accepts decision (R18)
export function withoutDecision(h: Handoff): Handoff {
  const { decision: _, ...rest } = h;
  return rest;
}

type RunUpdate = {
  handoff?: Handoff;
  log?: RunLogItem[];
  titleEdit?: TitleEdit;
};

export function checkedCaseEntry(input: unknown): EntryValue {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !VALUE_KEYS.includes(key))
  )
    throw Error('invalid-entry');
  const v = input as Record<string, unknown>,
    section = v.section as SectionKey;
  if (!isCaseEntryKind(section, v.kind)) throw Error('invalid-entry');
  const text = (key: string, max: number, required = false) => {
    const value = v[key];
    if (value === undefined && !required) return undefined;
    if (
      typeof value !== 'string' ||
      value.length > max ||
      (required && !value.trim())
    )
      throw Error('invalid-entry');
    return value;
  };
  const kind = v.kind as EntryValue['kind'];
  const isRequestText = section === 'problem' && kind === 'text';
  const detail = text('detail', 2000);
  const summary =
    text('text', caseEntryTextLimit(section), !isRequestText) ?? '';
  const value: EntryValue = {
    section,
    kind,
    label: text('label', 120, kind === 'row'),
    text: isRequestText && !summary.trim() ? '' : summary,
    detail: isRequestText && !detail?.trim() ? undefined : detail,
    pill:
      section === 'questions'
        ? (text('pill', 40) ?? 'Open')
        : text('pill', 40, kind === 'item'),
  };
  if (
    isRequestText &&
    (value.label !== undefined || (!value.text && !value.detail))
  )
    throw Error('invalid-entry');
  if (value.kind !== 'item' && value.pill !== undefined)
    throw Error('invalid-entry');
  if (
    value.kind === 'item' &&
    !PILLS[section as keyof typeof PILLS].includes(value.pill!)
  )
    throw Error('reserved-field');
  return value;
}

// Only stable pilot-provider object links/references and recorded reads count as evidence.
export function caseEvidence(input?: string): string | undefined {
  if (!input) return;
  const value = input.trim();
  if (
    /^(?:Stripe (?:in|ch|pi|cus|sub|re)_[A-Za-z0-9_]+|(?:Zendesk|ZD) #?\d+|Linear [A-Z][A-Z0-9_]*-\d+)$/.test(
      value,
    ) ||
    // A recorded read's label (`readLabel` in chat/evidence.ts).
    /^Read: [A-Za-z][\w .-]{0,30} [A-Za-z0-9_.-]{1,120}(?: [\w:#./@-]{1,100})? at \d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(
      value,
    )
  )
    return value;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.port
    )
      return;
    if (
      /^[a-z0-9-]+\.zendesk\.com$/.test(url.hostname) &&
      /^\/agent\/tickets\/\d+$/.test(url.pathname)
    )
      return value;
    if (
      url.hostname === 'dashboard.stripe.com' &&
      /^\/(?:test\/)?(?:payments|invoices|customers|subscriptions|refunds)\/[A-Za-z0-9_]+$/.test(
        url.pathname,
      )
    )
      return value;
    if (
      url.hostname === 'linear.app' &&
      /^\/[a-z0-9-]+\/issue\/[A-Z][A-Z0-9]*-\d+$/.test(url.pathname)
    )
      return value;
  } catch {
    /* Invalid links provide no evidence. */
  }
}
function evidence(value: EntryValue) {
  if (value.section === 'findings') {
    value.detail = caseEvidence(value.detail);
    if (!value.detail && /^(Confirmed|Ruled out)$/.test(value.pill ?? ''))
      value.pill = 'Guess';
  }
  return value;
}
const valueOf = (e: EntryValue): EntryValue => ({
  section: e.section,
  kind: e.kind,
  label: e.label,
  text: e.text,
  detail: e.detail,
  pill: e.pill,
});
const same = (a: EntryValue, b: EntryValue) =>
  JSON.stringify(valueOf(a)) === JSON.stringify(valueOf(b));
export function ticketIn(text: string): string {
  const explicit =
    text.match(/\b(?:zendesk(?:\s+ticket)?|zd)\s+#?(\d+)\b/i) ??
    text.match(/tickets\/(\d+)\b/);
  const legacy =
    explicit ??
    Array.from(text.matchAll(/#(\d{3,})\b/g)).find(
      (match) => !/\bcase\s*$/i.test(text.slice(0, match.index)),
    );
  return legacy ? `ZD #${legacy[1]}` : '';
}

function linearIssueIn(text: string) {
  const issue =
    text.match(/\blinear(?:\s+(?:issue|ticket))?\s+([a-z][a-z0-9]*-\d+)\b/i) ??
    text.match(
      /https:\/\/linear\.app\/[a-z0-9-]+\/issue\/([a-z][a-z0-9]*-\d+)\b/i,
    );
  return issue ? `Linear ${issue[1].toUpperCase()}` : undefined;
}

export class CaseService {
  team?: import('../sync/documents').TeamDocuments;
  /** Team cases are shared; their link to a local chat lives on the chat. */
  teamChats?: {
    get(chatId: string): string | undefined;
    link(chatId: string, caseId: string | undefined): void;
    chats(caseId: string): string[];
  };
  private revision = 0;
  readonly store: CaseStore;
  private changed: (snapshot: CaseSnapshot) => void;
  private environment: CaseEnvironment;
  private now: () => string;
  private preparation: { current?: Promise<void> } = {};
  private lifetime = new AbortController();
  private pending = new AbortController();
  private customerWrites: Promise<unknown> = Promise.resolve();
  private customerRevision = 0;

  constructor(
    store: CaseStore,
    changed: (snapshot: CaseSnapshot) => void,
    environment: CaseEnvironment,
    now = () => new Date().toISOString(),
  ) {
    this.store = store;
    this.changed = changed;
    this.environment = environment;
    this.now = now;
  }
  forBackground(context: ContextStamp, assert: (stamp: ContextStamp) => void) {
    const scoped = new CaseService(
      this.store,
      () => this.emit(),
      {
        ...this.environment,
        context: () => context,
        assertContext: (stamp) => {
          if (stamp !== context) throw Error('case-context');
          assert(stamp);
        },
      },
      this.now,
    );
    scoped.preparation = this.preparation;
    scoped.device = this.device;
    scoped.teamChats = this.teamChats;
    return scoped;
  }

  context() {
    return this.environment.context();
  }
  operationSignal() {
    return this.pending.signal;
  }
  cancelPending() {
    this.pending.abort();
    this.pending = new AbortController();
  }
  async activate(file: string) {
    this.cancelPending();
    await this.preparation.current?.catch(() => {});
    this.preparation.current = undefined;
    await this.store.activate(file);
  }
  assertContext(context: ContextStamp) {
    this.environment.assertContext(context);
  }
  private guard(op: CaseOperation) {
    this.lifetime.signal.throwIfAborted();
    op.signal.throwIfAborted();
    this.environment.assertContext(op.context);
    if (op.context.context.kind !== 'personal') {
      if (!this.team) throw Error('case-context');
      this.team.guard(op);
      return;
    }
    op.guard?.();
    op.signal.throwIfAborted();
  }
  private authorize(caseId: string, op: CaseOperation) {
    this.guard(op);
    const owner = this.store.owner(caseId);
    if (
      !owner ||
      owner.workspace_id !== PERSONAL ||
      owner.owner_id !== LOCAL_PERSON
    )
      throw Error('unknown-case');
    if (!this.store.ready) throw Error('case-masking-required');
  }
  snapshot(): CaseSnapshot {
    const live = this.liveInputs?.();
    const shown = (c: CaseRecord) => {
      const status = live ? liveStatus(c, live) : c.status;
      return status === c.status
        ? c
        : { ...c, status, workflowStatus: c.status };
    };
    if (this.context().context.kind === 'team') {
      const cases = this.team?.sync.cases() ?? [];
      return {
        revision: this.revision,
        customerRevision: this.customerRevision,
        pendingChangeIds: cases.length
          ? this.team!.sync.outbox().flatMap((op) =>
              (op.type === 'undo' || op.type === 'redo') && op.changeId
                ? [op.changeId]
                : [],
            )
          : [],
        cases: cases.map((c) => {
          const source = parseRequestKey(c.requestKey)?.kind;
          return shown({
            ...this.withChats(c),
            ...(source ? { requestSource: source } : {}),
          });
        }),
      };
    }
    return {
      revision: this.revision,
      customerRevision: this.customerRevision,
      cases: this.store
        .cases()
        .filter(
          (record) =>
            record.workspaceId === PERSONAL && record.ownerId === LOCAL_PERSON,
        )
        .map(shown),
      maskingRequired: !this.store.ready,
    };
  }
  emit() {
    this.revision++;
    this.changed(this.snapshot());
  }
  /** Chats and connection actions that drive the live statuses. */
  liveInputs?: () => LiveInputs;
  private liveKey = '';
  // Chat and action snapshots publish often (every streamed reply); re-send
  // cases only when something a live status depends on actually changed.
  refresh() {
    const live = this.liveInputs?.();
    if (!live) return;
    const key = JSON.stringify([
      live.actions
        .filter((a) => a.status === 'pending' || a.status === 'unknown')
        .map((a) => [a.chatId, a.source?.caseId, a.status]),
      live.chats.map((c) => [c.id, c.status, !!c.error]),
    ]);
    if (key === this.liveKey) return;
    this.liveKey = key;
    this.emit();
  }
  setStatus(caseId: string, status: unknown, op: CaseOperation) {
    if (!isManualCaseStatus(status)) throw Error('invalid-case-status');
    const before = this.read(caseId, op);
    if (before.status === 'done') throw Error('case-resolved');
    // A run owns the status until it ends.
    if (this.runHeld(before)) throw Error('case-changed');
    // `new` is an unclaimed source request; nothing moves back to it.
    if (status === 'new' && before.status !== 'new')
      throw Error('invalid-case-status');
    if (op.context.context.kind === 'team') {
      const lease = this.team!.guard(op, true);
      if (before.ownerId !== lease.accountId) throw Error('case-status-owner');
      if (before.status !== status)
        this.team!.sync.queue('case-status', caseId, {
          status,
          expectedStatus: before.status,
          ownerRevision: before.ownerRevision ?? 0,
        });
      return {
        status,
        pendingSync:
          this.team!.read(caseId, op).syncState === 'Waiting to sync',
      };
    }
    if (before.status !== status) {
      this.store.setStatus(caseId, status, this.now());
      this.emit();
    }
    return { status, pendingSync: false };
  }

  /** Set by the run queue: true while a run is starting or running the case. */
  runLive?: (caseId: string) => boolean;
  /**
   * A run holds `running`, and a `queued` case it is starting. A queued case
   * nothing is running (its source or sign-in is gone) is the person's again.
   */
  runHeld(c: Pick<CaseRecord, 'id' | 'status'>) {
    return (
      c.status === 'running' ||
      (c.status === 'queued' && !!this.runLive?.(c.id))
    );
  }

  // Auto run is Personal only until R2.
  private personalOnly(op: CaseOperation) {
    if (op.context.context.kind !== 'personal')
      throw Error('sync-unavailable-operation');
  }

  /** Stores a request from a watched source, once per request key. */
  async intake(
    request: {
      requestKey: RequestKey;
      title: string;
      ticket: string;
      text: string;
      receivedAt: string;
    },
    op: CaseOperation,
  ): Promise<{ caseId?: string; created: boolean }> {
    const { requestKey } = request;
    const ref = parseRequestKey(requestKey);
    if (!ref) throw Error('invalid-entry');
    const at = new Date(request.receivedAt).toISOString();
    if (op.context.context.kind === 'team')
      return this.teamIntake(request, ref, op);
    await this.prepare(op);
    const [title, ticket, text] = await this.mask(
      [
        { id: 'title', text: request.title },
        { id: 'ticket', text: request.ticket },
        { id: 'text', text: request.text },
      ],
      op,
    );
    this.guard(op);
    const existing = this.store.caseIdForRequest(requestKey);
    if (existing) return { caseId: existing, created: false };
    const requester = await this.readRequester(ref, op);
    const customer = sourceCustomer(ref, requester);
    const result = await this.serializeCustomerWrite(async () => {
      this.guard(op);
      const existing = this.store.caseIdForRequest(requestKey);
      if (existing) return { caseId: existing, created: false };
      const caseId = randomUUID();
      let linked: { id: string; encrypted?: Buffer } | undefined;
      let cachedRequester: Buffer | undefined;
      if (requester) {
        try {
          if (customer) linked = await this.prepareCustomer(customer, op);
          cachedRequester = await this.encryptCustomerValue(
            `\n${JSON.stringify(requester)}`,
          );
        } catch (error) {
          if (
            !(error instanceof Error) ||
            ![
              'customer-storage-unavailable',
              'customer-identity-conflict',
            ].includes(error.message)
          )
            throw error;
        }
      }
      this.guard(op);
      const inserted = this.store.transaction(() => {
        const created = this.store.insertRequestCase({
          id: caseId,
          // Cut after masking, so no half of a private value is kept.
          title:
            title.text.replace(/\s+/g, ' ').trim().slice(0, 120) ||
            'Untitled case',
          ticket: ticket.text,
          requestKey,
          text: text.text.slice(0, 4000),
          at,
        });
        if (!created)
          return {
            caseId: this.store.caseIdForRequest(requestKey)!,
            created: false,
          };
        if (linked) this.writeCustomerLink(caseId, linked);
        if (cachedRequester)
          this.store
            .customerDb()
            .prepare(
              'INSERT INTO case_requesters (case_id, encrypted) VALUES (?, ?)',
            )
            .run(caseId, cachedRequester);
        return { caseId, created: true };
      });
      if (inserted.created && linked) this.customerRevision++;
      return inserted;
    });
    if (result.created) this.emit();
    return result;
  }

  /**
   * A team source case, created on the server now and never left in the
   * outbox. A key the workspace already holds is a plain success that changes
   * nothing, so two Macs polling one source make one case.
   */
  private async teamIntake(
    request: {
      requestKey: RequestKey;
      title: string;
      ticket: string;
      text: string;
      receivedAt: string;
    },
    ref: RequestRef,
    op: CaseOperation,
  ) {
    this.guard(op);
    const team = this.team!;
    team.guard(op, true);
    const [title, ticket, text] = await this.mask(
      [
        { id: 'title', text: request.title },
        { id: 'ticket', text: request.ticket },
        { id: 'text', text: request.text },
      ],
      op,
    );
    const customer = sourceCustomer(ref, await this.readRequester(ref, op));
    if (customer)
      customer.name = maskForTeam(customer.name).slice(0, 120).toWellFormed();
    const send = (
      fields: {
        title: string;
        ticket: string;
        requestText: string;
      },
      sourceCustomer?: CustomerInput,
    ) => {
      team.guard(op, true);
      return team.sync.sendNow(op.context, 'create-case', randomUUID(), {
        requestKey: request.requestKey,
        // Cut after masking, so no half of a private value is kept.
        // A cut can split an emoji; the server cannot store half of one.
        title:
          fields.title
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 120)
            .toWellFormed() || 'Untitled case',
        ticket: fields.ticket.slice(0, 200).toWellFormed(),
        requestText: fields.requestText.slice(0, 4000).toWellFormed(),
        receivedAt: new Date(request.receivedAt).toISOString(),
        ...(sourceCustomer && { sourceCustomer }),
        base: 0,
        generation: 1,
      });
    };
    const sendCompatible = (fields: Parameters<typeof send>[0]) =>
      send(fields, customer).catch((error) => {
        // Older servers may not accept a structured customer on intake yet.
        if (!customer || (error as { code?: unknown }).code !== 'invalid-input')
          throw error;
        return send(fields);
      });
    let receipt;
    try {
      receipt = await sendCompatible({
        title: title.text,
        ticket: ticket.text,
        requestText: text.text,
      });
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'invalid-input') throw error;
      // Something masking missed; this placeholder keeps the source moving.
      receipt = await sendCompatible({
        title: UNSTORED,
        ticket: UNSTORED,
        requestText: UNSTORED,
      });
    }
    void team.sync.sync().catch(() => {});
    return { caseId: undefined, created: receipt.version > 0 };
  }

  // A team's cursor and seen ids, read once per source per poll. Seen ids
  // wait here until the poll's last step posts them with the cursor.
  private progress = new Map<
    string,
    { context: string; seen: Set<number>; accepted: number[] }
  >();
  private teamProgress(source: string, op: CaseOperation) {
    const entry = this.progress.get(source);
    if (!entry || entry.context !== JSON.stringify(op.context))
      throw Error('case-context');
    return entry;
  }

  // Intake's bookkeeping. Each checks the context in the same tick as its
  // database access, which an account switch replaces.
  async cursor(source: string, op: CaseOperation) {
    if (op.context.context.kind === 'team') {
      this.guard(op);
      // Writers only: a viewer's Mac never polls.
      this.team!.guard(op, true);
      this.progress.delete(source);
      const value = await this.team!.sync.onlineFor(op.context, (t, w, s) =>
        t.progress!(w, source, AbortSignal.any([s, op.signal])),
      );
      this.guard(op);
      this.progress.set(source, {
        context: JSON.stringify(op.context),
        seen: new Set(value.seen),
        accepted: [],
      });
      return value.cursor ?? undefined;
    }
    await this.prepare(op);
    this.guard(op);
    return this.store.cursor(source);
  }
  async setCursor(source: string, at: string, op: CaseOperation) {
    if (op.context.context.kind === 'team') {
      this.guard(op);
      const { accepted } = this.teamProgress(source, op);
      this.progress.delete(source);
      // Within the server's 1,000 per request; the cursor goes with the last.
      for (let i = 0; i === 0 || i < accepted.length; i += 1000) {
        const last = i + 1000 >= accepted.length;
        const body = {
          source,
          seen: accepted.slice(i, i + 1000),
          ...(last ? { cursor: at } : {}),
        };
        await this.team!.sync.onlineFor(op.context, (t, w, s) =>
          t.saveProgress!(w, body, AbortSignal.any([s, op.signal])),
        );
      }
      return;
    }
    this.guard(op);
    this.store.setCursor(source, at);
  }
  hasRequest(requestKey: RequestKey, op: CaseOperation) {
    this.guard(op);
    if (op.context.context.kind === 'team')
      return this.team!.sync.cases().some((c) => c.requestKey === requestKey);
    return this.store.caseIdForRequest(requestKey) !== undefined;
  }
  seen(source: string, op: CaseOperation) {
    this.guard(op);
    if (op.context.context.kind === 'team')
      return new Set(this.teamProgress(source, op).seen);
    return this.store.seen(source);
  }
  markSeen(source: string, ticketIds: number[], op: CaseOperation) {
    this.guard(op);
    if (op.context.context.kind === 'team') {
      this.teamProgress(source, op).accepted.push(...ticketIds);
      return;
    }
    this.store.markSeen(source, ticketIds);
  }
  async forgetSources(sources: string[], op: CaseOperation) {
    // A team's server drops them when the settings are saved.
    if (op.context.context.kind === 'team') {
      this.guard(op);
      for (const source of sources) this.progress.delete(source);
      return;
    }
    await this.prepare(op);
    this.guard(op);
    this.store.forgetSources(sources);
  }

  // Takes a source request nobody has claimed yet.
  private claim(
    caseId: string,
    status: 'queued' | 'dismissed',
    kind: 'run' | 'dismissed',
    op: CaseOperation,
  ) {
    this.personalOnly(op);
    const c = this.read(caseId, op);
    if (!c.fromSource || c.status !== 'new') throw Error('case-changed');
    this.store.setStatus(caseId, status, this.now(), {
      kind,
      actor: LOCAL_PERSON,
    });
    this.emit();
  }

  run(caseId: string, op: CaseOperation) {
    if (op.context.context.kind === 'team')
      return this.teamClaim(caseId, 'run', op);
    this.claim(caseId, 'queued', 'run', op);
    return { status: 'queued' as const };
  }

  dismiss(caseId: string, op: CaseOperation) {
    if (op.context.context.kind === 'team')
      return this.teamClaim(caseId, 'dismiss', op);
    this.claim(caseId, 'dismissed', 'dismissed', op);
  }

  /** This install, as a team run names it. Set at launch. */
  device?: RunDevice;

  /**
   * A team claim: sent now, never queued or shown before the server answers.
   * The server alone decides who wins; a loser syncs and names the winner.
   */
  private async teamClaim(
    caseId: string,
    type: 'run' | 'dismiss',
    op: CaseOperation,
  ) {
    const team = this.team!;
    const device = this.device;
    if (!device) throw Error('device-unavailable');
    // Won: this person holds it, and a run is on this install.
    const outcome = (c: CaseRecord, accountId: string) => {
      const here = c.ownerId === accountId && c.runDevice?.id === device.id;
      if (type === 'run' && here) {
        // A run on this install that has since ended is not a win.
        if (c.status !== 'queued' && c.status !== 'running')
          throw Error('case-changed');
        return { status: 'queued' as const };
      }
      if (
        type === 'dismiss' &&
        c.ownerId === accountId &&
        c.status === 'dismissed'
      )
        return undefined;
      if (c.ownerId === null || !c.ownerName) throw Error('case-changed');
      return { takenBy: c.ownerName };
    };
    const lease = team.guard(op, true);
    const c = this.read(caseId, op);
    if (!c.fromSource) throw Error('case-changed');
    // Already taken, as far as this Mac has synced.
    if (c.status !== 'new' || c.ownerId !== null)
      return outcome(c, lease.accountId);
    try {
      await team.sync.sendNow(op.context, type, caseId, {
        ownerRevision: c.ownerRevision ?? 0,
        ...(type === 'run' ? { device } : {}),
      });
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code !== 'case-taken') throw claimError(error);
      await team.sync.sync().catch((e) => {
        throw claimError(e);
      });
      return outcome(this.read(caseId, op), lease.accountId);
    }
    await team.sync.sync().catch(() => {});
    return type === 'run' ? { status: 'queued' as const } : undefined;
  }

  /**
   * Team Resume: a person's click that moves the run to this install. Sent
   * now; the case is queued here only once the server accepted.
   */
  async resume(caseId: string, op: CaseOperation) {
    if (op.context.context.kind !== 'team')
      throw Error('sync-unavailable-operation');
    const team = this.team!;
    const device = this.device;
    if (!device) throw Error('device-unavailable');
    const lease = team.guard(op, true);
    // Already moved here: a lost reply, or a second click.
    const moved = (r: CaseRecord) =>
      r.status === 'queued' &&
      r.ownerId === lease.accountId &&
      r.runDevice?.id === device.id;
    const c = this.read(caseId, op);
    if (moved(c)) return;
    if (c.status !== 'resume' || c.ownerId !== lease.accountId)
      throw Error('case-changed');
    try {
      await team.sync.sendNow(op.context, 'run-status', caseId, {
        status: 'queued',
        expectedStatus: 'resume',
        ownerRevision: c.ownerRevision ?? 0,
        device,
      });
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'case-changed')
        throw claimError(error);
      await team.sync.sync().catch((e) => {
        throw claimError(e);
      });
      if (!moved(this.read(caseId, op))) throw Error('case-changed');
      return;
    }
    await team.sync.sync().catch(() => {});
  }

  /** Every recorded event of the cases not removed, oldest first. */
  async insightEvents(op: CaseOperation) {
    this.personalOnly(op);
    await this.prepare(op);
    this.guard(op);
    // ponytail: reads the whole event table; filter in SQL if it gets slow.
    return this.store.events('', '9999-12-31T23:59:59.999Z');
  }

  /** The stored hand-off of each of these cases in the Personal workspace. */
  insightHandoffs(caseIds: string[], op: CaseOperation): Handoff[] {
    this.personalOnly(op);
    this.guard(op);
    return caseIds.flatMap((id) => {
      const c = this.store.case(id);
      return c?.handoff &&
        c.workspaceId === PERSONAL &&
        c.ownerId === LOCAL_PERSON
        ? [c.handoff]
        : [];
    });
  }

  /**
   * For the runner only, never IPC. False when a person has since changed the
   * case: a finishing run must not overwrite that.
   */
  async setRunStatus(
    caseId: string,
    status: 'running' | 'resume' | 'handoff' | 'queued',
    op: CaseOperation,
    extra: RunUpdate = {},
  ): Promise<boolean> {
    if (op.context.context.kind === 'team')
      return this.teamRunStatus(caseId, status, op, extra);
    this.authorize(caseId, op);
    const { handoff, log, titleEdit } = await this.cleanRun(extra, op, 200);
    // Check again: masking yields, and a person may have acted meanwhile.
    this.authorize(caseId, op);
    // Migrate outside the transaction below.
    this.store.preparePlaybooks();
    const at = this.now();
    const applied = this.store.transaction(() => {
      const record = this.store.case(caseId)!;
      const current = record.status;
      if (
        status === 'queued'
          ? current !== 'resume'
          : status === 'running'
            ? current !== 'queued'
            : current !== 'queued' && current !== 'running'
      )
        return false;
      if (
        status === 'handoff' &&
        current === 'running' &&
        titleEdit?.expectedTitle === record.title &&
        titleEdit.title !== record.title
      )
        this.store.renameCase(caseId, record.title, titleEdit.title, at);
      this.store.setStatus(
        caseId,
        status,
        at,
        status === 'handoff'
          ? { kind: 'handed_off' }
          : status === 'resume'
            ? { kind: 'resume' }
            : undefined,
      );
      this.store.setRun(
        caseId,
        status === 'running'
          ? // A new run starts clean.
            { startedAt: at, handoff: handoff ?? null, log: log ?? null }
          : status === 'handoff' && current === 'queued'
            ? // Handed off before it ran: nothing of an earlier run is kept.
              { startedAt: null, handoff, log: log ?? null }
            : { handoff, log },
      );
      return true;
    });
    if (applied) this.emit();
    return applied;
  }

  /**
   * A person's answer to the hand-off's decision, when it is still that
   * decision. False otherwise.
   * ponytail: team outcome sync arrives with R18
   */
  async setDecisionOutcome(
    caseId: string,
    decisionId: string,
    outcome: DecisionOutcome,
    op: CaseOperation,
  ): Promise<boolean> {
    this.personalOnly(op);
    this.authorize(caseId, op);
    const current = this.store.case(caseId)!.handoff;
    if (current?.decision?.id !== decisionId) return false;
    // Masked like the rest of the hand-off.
    const { handoff } = await this.cleanRun(
      { handoff: { ...current, decision: { ...current.decision, outcome } } },
      op,
      200,
    );
    const decision = handoff?.decision;
    if (!decision) return false;
    // Check again: masking yields, and the case may have moved on.
    this.authorize(caseId, op);
    const applied = this.store.transaction(() => {
      const latest = this.store.case(caseId)!.handoff;
      if (latest?.decision?.id !== decisionId) return false;
      this.store.setRun(caseId, {
        handoff: {
          ...latest,
          decision: { ...latest.decision, outcome: decision.outcome },
        },
      });
      return true;
    });
    if (applied) this.emit();
    return applied;
  }

  // Masked and cut back to the stored limits: masking can lengthen a string.
  private async cleanRun(
    extra: RunUpdate,
    op: CaseOperation,
    deviceMax: number,
  ) {
    const clean = async (text: string, max: number) =>
      (await this.mask([{ id: 'run', text }], op))[0].text
        .slice(0, max)
        .toWellFormed();
    const lines = (list: string[], max = 500) =>
      Promise.all(list.map((line) => clean(line, max)));
    // Masked like the rest; one that no longer validates is dropped.
    const decision = async (d: Decision) => {
      try {
        return checkedDecision({
          ...d,
          conclusion: await clean(d.conclusion, 500),
          ...(d.rootCause === undefined
            ? {}
            : { rootCause: await clean(d.rootCause, 500) }),
          evidence: await lines(d.evidence, 300),
          notChecked: await lines(d.notChecked, 300),
          options: await Promise.all(
            d.options.map(async (o) => ({
              ...o,
              label: await clean(o.label, 80),
              reason: await clean(o.reason, 300),
              ...(o.risk === undefined
                ? {}
                : { risk: await clean(o.risk, 300) }),
              ...(o.reply === undefined
                ? {}
                : { reply: await clean(o.reply, 4000) }),
            })),
          ),
          ...(d.outcome?.reason === undefined
            ? {}
            : {
                outcome: {
                  ...d.outcome,
                  reason: await clean(d.outcome.reason, 500),
                },
              }),
        });
      } catch {
        return undefined;
      }
    };
    const raw = extra.handoff;
    const masked = raw?.decision && (await decision(raw.decision));
    const handoff: Handoff | undefined = raw && {
      found: await lines(raw.found),
      notDone: await lines(raw.notDone),
      next: await clean(raw.next, 1000),
      ...(raw.draftReply === undefined
        ? {}
        : { draftReply: await clean(raw.draftReply, 4000) }),
      ...(raw.stoppedReason ? { stoppedReason: raw.stoppedReason } : {}),
      ...(raw.stoppedDetail === undefined
        ? {}
        : { stoppedDetail: await clean(raw.stoppedDetail, 500) }),
      ...(masked ? { decision: masked } : {}),
    };
    const log =
      extra.log &&
      (await Promise.all(
        extra.log.map(async ({ tool, at, device }) => ({
          tool: await clean(tool, 200),
          at,
          ...(device ? { device: await clean(device, deviceMax) } : {}),
        })),
      ));
    const title = extra.titleEdit
      ? (await clean(extra.titleEdit.title, 120)).trim()
      : '';
    const titleEdit =
      title && extra.titleEdit ? { ...extra.titleEdit, title } : undefined;
    return { handoff, log, titleEdit };
  }

  // Team runs on this install: the status this install last wrote, so a
  // hand-off expects what the server holds before the next page shows it.
  private written = new Map<string, 'running'>();
  // A `running` that may have landed: its reply never came.
  private unconfirmed = new Set<string>();

  /**
   * Team: `running` is sent now (online only). A hand-off or a pause is
   * queued encrypted; the server refuses it, and the outbox drops it, once
   * the owner, owner revision, status or device moved on.
   */
  private async teamRunStatus(
    caseId: string,
    status: 'running' | 'resume' | 'handoff' | 'queued',
    op: CaseOperation,
    extra: RunUpdate,
  ) {
    const team = this.team!;
    const device = this.device;
    if (!device) throw Error('device-unavailable');
    // `queued` is a person's Resume: `resume()`.
    if (status === 'queued') throw Error('sync-unavailable-operation');
    const lease = team.guard(op, true);
    const c = this.read(caseId, op);
    const here = (r: CaseRecord) =>
      r.ownerId === lease.accountId && r.runDevice?.id === device.id;
    if (!here(c)) return false;
    if (status === 'running') {
      const landed = (r: CaseRecord) =>
        this.unconfirmed.has(caseId) &&
        here(r) &&
        r.status === 'running' &&
        r.ownerRevision === c.ownerRevision;
      const started = () => {
        this.unconfirmed.delete(caseId);
        this.written.set(caseId, 'running');
        return true;
      };
      if (landed(c)) return started();
      if (c.status !== 'queued') return false;
      try {
        await team.sync.sendNow(op.context, 'run-status', caseId, {
          status: 'running',
          expectedStatus: 'queued',
          ownerRevision: c.ownerRevision ?? 0,
          device,
        });
      } catch (error) {
        if ((error as { code?: unknown }).code === 'case-changed') {
          await team.sync.sync().catch(() => {});
          if (landed(this.read(caseId, op))) return started();
          this.unconfirmed.delete(caseId);
          return false;
        }
        const failure = claimError(error);
        if ((failure as Error).message === 'claim-unconfirmed') {
          this.unconfirmed.add(caseId);
          throw Error('run-unconfirmed');
        }
        throw failure;
      }
      started();
      await team.sync.sync().catch(() => {});
      return true;
    }
    const expected = this.written.get(caseId) ?? c.status;
    if (expected !== 'queued' && expected !== 'running') return false;
    const { handoff, log, titleEdit } = await this.cleanRun(extra, op, 120);
    // Masking yields: a synced change of owner wins.
    const now = this.read(caseId, op);
    if (!here(now) || now.ownerRevision !== c.ownerRevision) return false;
    team.guard(op, true);
    // The server checks the title operation against the current document version.
    if (
      status === 'handoff' &&
      expected === 'running' &&
      now.status === expected &&
      titleEdit?.expectedTitle === now.title &&
      titleEdit.title !== now.title
    )
      team.sync.queue('title', caseId, { title: titleEdit.title });
    team.sync.queue('run-status', caseId, {
      status,
      expectedStatus: expected,
      ownerRevision: c.ownerRevision ?? 0,
      device,
      ...(handoff ? { handoff: withoutDecision(handoff) } : {}),
      ...(log?.length ? { runLog: log } : {}),
    });
    this.written.delete(caseId);
    this.unconfirmed.delete(caseId);
    return true;
  }

  requestKey(caseId: string, op: CaseOperation) {
    if (op.context.context.kind === 'team')
      return this.read(caseId, op).requestKey;
    this.authorize(caseId, op);
    return this.store.requestKey(caseId);
  }
  /**
   * Queued and running cases, in the order Run was clicked. A team returns
   * this person's cases whose run is on this install and whose hand-off is
   * not already waiting in the outbox.
   */
  async runCases(op: CaseOperation) {
    if (op.context.context.kind === 'team') {
      const lease = this.team!.guard(op);
      const device = this.device;
      if (!device) return [];
      const sync = this.team!.sync;
      // ponytail: a team keeps no Run order locally; cases come in list order.
      return sync
        .cases()
        .filter(
          (c) =>
            c.ownerId === lease.accountId &&
            c.runDevice?.id === device.id &&
            (c.status === 'queued' || c.status === 'running') &&
            !sync.outbox(c.id).some((o) => o.type === 'run-status'),
        )
        .map((c) => c.id);
    }
    this.guard(op);
    // A legacy database holds no run, and its upgrade is the person's to start.
    if (this.store.legacy) return [];
    // Launch and account switches reach this before any IPC prepares the store.
    await this.prepare(op);
    this.guard(op);
    return this.store.runCases();
  }
  /**
   * For the runner only, and only before the personal database or the team
   * cache switches: the account context may already be the next one, so it is
   * not checked. Hand off interrupted runs. On an orderly close the queue also
   * knows which cases were starting and had yet to reach `running`. A team
   * hand-off is queued in the outbox of the workspace the queue ran in.
   * Returns the team cases whose hand-off was queued.
   */
  releaseRuns(
    caseIds: string[],
    handoff: (c: CaseRecord) => Handoff,
    includeStarting = false,
    context?: ContextStamp,
  ): string[] {
    if (!caseIds.length) return [];
    if (context?.context.kind === 'team')
      return this.releaseTeamRuns(caseIds, handoff, includeStarting, context);
    if (!this.store.ready) return [];
    this.store.preparePlaybooks();
    const at = this.now();
    for (const id of caseIds) {
      const c = this.store.case(id);
      if (
        !c ||
        (c.status !== 'running' && !(includeStarting && c.status === 'queued'))
      )
        continue;
      const value = maskedHandoff(checkedHandoff(handoff(c)));
      this.store.transaction(() => {
        this.store.setStatus(id, 'handoff', at, { kind: 'handed_off' });
        this.store.setRun(id, {
          ...(c.status === 'queued' ? { startedAt: null, log: null } : {}),
          handoff: value,
        });
      });
    }
    this.emit();
    return [];
  }

  /** True while a team run's status or hand-off waits in that workspace's outbox. */
  runStatusWaiting(context: ContextStamp) {
    if (context.context.kind !== 'team' || !this.team) return false;
    try {
      this.team.sync.assertContext(context);
      return this.team.sync.outbox().some((op) => op.type === 'run-status');
    } catch {
      return false;
    }
  }

  private releaseTeamRuns(
    caseIds: string[],
    handoff: (c: CaseRecord) => Handoff,
    includeStarting: boolean,
    context: ContextStamp,
  ) {
    const sync = this.team?.sync;
    const device = this.device;
    const queued: string[] = [];
    if (!sync || !device) return queued;
    try {
      // The team cache must still be the one the runs belong to.
      sync.assertContext(context);
      const lease = sync.guard(true);
      for (const id of caseIds) {
        const c = sync.caseRecord(id);
        if (
          !c ||
          c.ownerId !== lease.accountId ||
          c.runDevice?.id !== device.id
        )
          continue;
        const expected = this.written.get(id) ?? c.status;
        if (
          expected !== 'running' &&
          !(includeStarting && expected === 'queued')
        )
          continue;
        sync.queue('run-status', id, {
          status: 'handoff',
          expectedStatus: expected,
          ownerRevision: c.ownerRevision ?? 0,
          device,
          handoff: withoutDecision(
            maskedHandoff(checkedHandoff(handoff(c)), maskForTeam),
          ),
        });
        this.written.delete(id);
        this.unconfirmed.delete(id);
        queued.push(id);
      }
    } catch {
      // Locked, read-only or gone: the server keeps it running; a later
      // sync or recover() on this install hands it off.
    }
    return queued;
  }

  markInProgress(caseId: string, op: CaseOperation) {
    if (op.context.context.kind === 'team') {
      const c = this.read(caseId, op);
      const lease = this.team!.guard(op, true);
      // Only the owner's message moves it.
      if (c.status !== 'handoff' || c.ownerId !== lease.accountId) return;
      this.team!.sync.queue('case-status', caseId, {
        status: 'inv',
        expectedStatus: 'handoff',
        ownerRevision: c.ownerRevision ?? 0,
      });
      return;
    }
    if (this.read(caseId, op).status !== 'handoff') return;
    this.store.setStatus(caseId, 'inv', this.now());
    this.emit();
  }

  /** A person wrote in a chat. Never throws: the message is already sent. */
  chatSent(chatId: string) {
    try {
      const context = this.context();
      const caseId = this.caseForChat(chatId);
      if (caseId)
        this.markInProgress(caseId, { context, signal: this.pending.signal });
    } catch {
      // The case keeps its status; a person can still change it by hand.
    }
  }

  async prepare(op: CaseOperation) {
    if (op.context.context.kind === 'team') {
      this.environment.assertContext(op.context);
      await this.team?.sync.prepareRead();
      return;
    }
    this.guard(op);
    if (this.store.ready) return;
    if (this.preparation.current) {
      await this.preparation.current;
      this.guard(op);
      return;
    }
    const run = async () => {
      const guard = () => this.guard(op);
      await this.store.recover(this.environment.encryption, guard);
      guard();
      if (!this.store.ready) {
        if (!(await this.environment.encryption.isEncryptionAvailable()))
          throw Error('case-recovery');
        guard();
        const rows = structuredClone(this.store.rows());
        await this.maskRows(rows, op);
        guard();
        await this.store.upgrade(rows, this.environment.encryption, guard);
      }
      guard();
      this.emit();
    };
    this.preparation.current = run();
    try {
      await this.preparation.current;
    } finally {
      this.preparation.current = undefined;
    }
  }

  private async maskRows(rows: CaseRows, op: CaseOperation) {
    // Preserve opaque actor IDs; unknown legacy display names need an explicit identity mapping.
    const actor = (value: unknown) =>
      value == null ||
      value === 'local' ||
      value === 'system' ||
      (typeof value === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          value,
        ));
    if (
      rows.cases.some((row) => !actor(row.owner_id)) ||
      rows.entries.some(
        (row) => !actor(row.author_id) || !actor(row.on_behalf_of),
      ) ||
      rows.changes.some((row) => !actor(row.by) || !actor(row.on_behalf_of))
    )
      throw Error('case-recovery');
    const cells: {
      target: Record<string, unknown>;
      key: string;
      text: string;
    }[] = [];
    const collect = (target: Record<string, unknown>, keys: string[]) => {
      for (const key of keys)
        if (typeof target[key] === 'string')
          cells.push({ target, key, text: target[key] as string });
    };
    for (const row of rows.workspaces) collect(row, ['name']);
    for (const row of rows.cases)
      collect(row, [
        'title',
        'ticket',
        'issue',
        'customer_name',
        'customer_ref',
      ]);
    for (const row of rows.entries)
      collect(row, ['label', 'text', 'detail', 'pill']);
    const history: {
      row: CaseRows['changes'][number];
      key: string;
      value: EntryValue;
    }[] = [];
    for (const row of rows.changes)
      for (const key of ['before', 'after']) {
        if (row[key] == null) continue;
        const value = JSON.parse(String(row[key])) as EntryValue;
        if (
          !value ||
          typeof value !== 'object' ||
          Object.keys(value).some((key) => !VALUE_KEYS.includes(key)) ||
          !isCaseEntryKind(value.section, value.kind) ||
          typeof value.text !== 'string' ||
          ['label', 'detail', 'pill'].some(
            (key) =>
              value[key as keyof EntryValue] != null &&
              typeof value[key as keyof EntryValue] !== 'string',
          )
        )
          throw Error('case-recovery');
        collect(value, ['label', 'text', 'detail', 'pill']);
        history.push({ row, key, value });
      }
    for (let i = 0; i < cells.length; ) {
      const batch: typeof cells = [];
      let length = 0;
      while (
        i < cells.length &&
        batch.length < 32 &&
        length + cells[i].text.length <= 24000
      ) {
        if (cells[i].text.length > 8000) throw Error('case-recovery');
        length += cells[i].text.length;
        batch.push(cells[i++]);
      }
      if (!batch.length) throw Error('case-recovery');
      const masked = await this.mask(
        batch.map((cell, index) => ({ id: `f${index}`, text: cell.text })),
        op,
      );
      masked.forEach((field, index) => {
        batch[index].target[batch[index].key] = field.text;
      });
    }
    for (const row of rows.entries)
      if (row.section === 'findings') {
        row.detail =
          caseEvidence(row.detail == null ? undefined : String(row.detail)) ??
          null;
        if (!row.detail && /^(Confirmed|Ruled out)$/.test(String(row.pill)))
          row.pill = 'Guess';
      }
    for (const item of history)
      item.row[item.key] = JSON.stringify(evidence(item.value));
  }

  // Pattern masking only (emails, phones, cards, secrets, credential links); names and addresses are kept.
  async mask(fields: CaseMaskingField[], op: CaseOperation) {
    this.guard(op);
    const masking =
      op.context.context.kind === 'team' ? maskForTeam : maskCasePatterns;
    return fields.map((field) => ({
      id: field.id,
      text: masking(field.text),
    }));
  }

  async create(
    chat: {
      id: string;
      title: string;
      messages: { role: string; text: string }[];
    },
    op: CaseOperation,
  ): Promise<string> {
    if (op.context.context.kind === 'team') {
      const existing = this.caseForChat(chat.id);
      if (existing) return existing;
      if (!this.teamChats) throw Error('sync-unavailable-operation');
      const [title, ticket] = await this.mask(
        [
          {
            id: 'title',
            text: chat.title.trim().slice(0, 120) || 'Untitled case',
          },
          { id: 'ticket', text: ticketIn(this.userText(chat)) },
        ],
        op,
      );
      // The server keeps the key only when no case holds it yet.
      const requestKey = this.ticketKey(ticket.text);
      const id = this.team!.create(title.text, op, {
        ticket: ticket.text,
        requestKey,
      });
      this.teamChats.link(chat.id, id);
      await this.team!.sync.sync();
      this.assertContext(op.context);
      return id;
    }
    await this.prepare(op);
    this.guard(op);
    const existing = this.store.caseForChat(chat.id);
    if (existing) {
      this.authorize(existing, op);
      return existing;
    }
    const userText = this.userText(chat);
    const issueReference = linearIssueIn(userText);
    const [title, ticket, issue] = await this.mask(
      [
        {
          id: 'title',
          text: chat.title.trim().slice(0, 120) || 'Untitled case',
        },
        { id: 'ticket', text: ticketIn(userText) },
        ...(issueReference ? [{ id: 'issue', text: issueReference }] : []),
      ],
      op,
    );
    this.guard(op);
    const linked = this.store.caseForChat(chat.id);
    if (linked) {
      this.authorize(linked, op);
      return linked;
    }
    // The ticket's request key stops intake opening a second case for it. Made
    // from the masked ticket, so nothing masked reaches the key.
    let requestKey = this.ticketKey(ticket.text);
    // A source case that came first keeps the key.
    if (requestKey && this.store.caseIdForRequest(requestKey))
      requestKey = undefined;
    const id = randomUUID();
    this.store.insertCase({
      id,
      workspaceId: PERSONAL,
      title: title.text,
      ownerId: LOCAL_PERSON,
      ticket: ticket.text,
      issue: issue?.text,
      chatId: chat.id,
      at: this.now(),
      requestKey,
    });
    this.emit();
    return id;
  }
  private userText(chat: { messages: { role: string; text: string }[] }) {
    return chat.messages
      .filter((m) => m.role === 'user')
      .map((m) => m.text)
      .join(' ');
  }
  // The request key of a masked `ZD #n` ticket on the connected Zendesk site.
  private ticketKey(ticket: string): RequestKey | undefined {
    const number = /^ZD #(\d+)$/.exec(ticket)?.[1];
    const site = this.environment.zendeskSubdomain?.();
    const key = number && site ? `zd:${site}:${Number(number)}` : undefined;
    return key && parseRequestKey(key) ? (key as RequestKey) : undefined;
  }
  caseForChat(chatId: string) {
    if (this.context().context.kind === 'team') {
      const id = this.teamChats?.get(chatId);
      return id && this.team?.sync.cases().some((c) => c.id === id)
        ? id
        : undefined;
    }
    return this.store.caseForChat(chatId);
  }

  async customers(
    op: CaseOperation,
    caseId?: string,
    linkedOnly = false,
  ): Promise<CustomerDirectory> {
    this.guard(op);
    if (op.context.context.kind === 'team') {
      if (!caseId || !this.team) throw Error('team-customers-unavailable');
      this.team.read(caseId, op);
      return this.team.sync.onlineFor(
        op.context,
        (transport, workspace, signal) => {
          this.guard(op);
          if (!transport.customers) throw Error('team-customers-unavailable');
          return transport.customers(
            workspace,
            caseId,
            AbortSignal.any([signal, op.signal]),
            linkedOnly,
          );
        },
      );
    }
    if (linkedOnly && !caseId) throw Error('unknown-case');
    await this.prepare(op);
    this.guard(op);
    const db = this.store.customerDb();
    const links = db
      .prepare(
        `SELECT l.case_id AS caseId, l.customer_id AS customerId
         FROM case_customers l JOIN cases c ON c.id = l.case_id
         WHERE c.workspace_id = ? AND c.owner_id = ? AND c.deleted_at IS NULL
         ${linkedOnly ? 'AND l.case_id = ?' : ''}`,
      )
      .all(PERSONAL, LOCAL_PERSON, ...(linkedOnly ? [caseId!] : []))
      .map((link) => ({
        caseId: String(link.caseId),
        customerId: String(link.customerId),
      }));
    const records = linkedOnly
      ? links.flatMap(({ customerId }) =>
          db
            .prepare('SELECT id, encrypted FROM customers WHERE id = ?')
            .all(customerId),
        )
      : db.prepare('SELECT id, encrypted FROM customers ORDER BY rowid').all();
    const customers: Customer[] = [];
    for (const row of records) {
      const encrypted = Buffer.from(row.encrypted as Uint8Array);
      const value = JSON.parse(
        await this.environment.encryption.decryptString(encrypted),
      ) as Omit<Customer, 'id'>;
      this.guard(op);
      customers.push({ ...value, id: String(row.id) });
    }
    return { customers, links };
  }

  async setCustomer(
    caseId: string,
    input: unknown,
    op: CaseOperation,
  ): Promise<CustomerSave> {
    const selection = checkedCustomerSelection(input);
    let saved: CustomerSave;
    if (op.context.context.kind === 'team') {
      if (!this.team) throw Error('team-customers-unavailable');
      this.team.guard(op, true);
      this.team.read(caseId, op);
      saved = await this.team.sync.onlineFor(
        op.context,
        (transport, workspace, signal) => {
          this.guard(op);
          if (!transport.saveCustomer)
            throw Error('team-customers-unavailable');
          return transport.saveCustomer(
            workspace,
            caseId,
            selection,
            AbortSignal.any([signal, op.signal]),
          );
        },
      );
    } else {
      await this.prepare(op);
      saved = await this.serializeCustomerWrite(async () => {
        this.authorize(caseId, op);
        const customer =
          'customerId' in selection
            ? { id: selection.customerId }
            : await this.prepareCustomer(selection, op);
        this.authorize(caseId, op);
        if (customer.match) return { match: customer.match };
        this.store.transaction(() => this.writeCustomerLink(caseId, customer));
        return { linked: true };
      });
    }
    if ('linked' in saved) {
      this.customerRevision++;
      this.emit();
    }
    return saved;
  }

  // Secure storage decrypts asynchronously, so serialize matching through the link write.
  private serializeCustomerWrite<T>(write: () => Promise<T>): Promise<T> {
    const saved = this.customerWrites.then(write);
    this.customerWrites = saved.catch(() => {});
    return saved;
  }

  private async prepareCustomer(
    input: CustomerInput,
    op: CaseOperation,
  ): Promise<{ id: string; encrypted?: Buffer; match?: Customer }> {
    const email = customerEmailKey(input.email ?? input.reference);
    const username = customerUsernameKey(input);
    if (email || username) {
      const { customers } = await this.customers(op);
      const matches = customers.filter(
        (customer) =>
          (email &&
            customerEmailKey(customer.email ?? customer.reference) === email) ||
          (username && customerUsernameKey(customer) === username),
      );
      // Legacy records could only store an email in Reference. Reuse the oldest
      // exact match while keeping every existing association in place.
      if (
        matches.length > 1 &&
        matches.some((customer) => customer.email || customer.username)
      )
        throw Error('customer-identity-conflict');
      if (matches[0]) return { id: matches[0].id, match: matches[0] };
    }
    return {
      id: randomUUID(),
      encrypted: await this.encryptCustomerValue(input),
    };
  }

  private writeCustomerLink(
    caseId: string,
    { id, encrypted }: { id: string; encrypted?: Buffer },
  ) {
    const db = this.store.customerDb();
    if (encrypted)
      db.prepare('INSERT INTO customers (id, encrypted) VALUES (?, ?)').run(
        id,
        encrypted,
      );
    else if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(id))
      throw Error('unknown-customer');
    db.prepare(`
      INSERT INTO case_customers (case_id, customer_id) VALUES (?, ?)
      ON CONFLICT (case_id) DO UPDATE SET customer_id = excluded.customer_id
    `).run(caseId, id);
  }

  async requester(
    caseId: string,
    op: CaseOperation,
    cachedOnly = false,
  ): Promise<CaseRequester | undefined> {
    const details = await this.requesterDetails(caseId, op, cachedOnly);
    if (!details) return;
    return {
      source: details.ref.kind,
      ...(details.name ? { name: details.name } : {}),
      ...(details.zendeskUserId ? { profileAvailable: true } : {}),
    };
  }

  async requesterProfile(caseId: string, op: CaseOperation) {
    const details = await this.requesterDetails(caseId, op);
    if (details?.ref.kind !== 'zendesk' || !details.zendeskUserId)
      throw Error('requester-profile-unavailable');
    return `https://${details.ref.subdomain}.zendesk.com/agent/users/${details.zendeskUserId}`;
  }

  private async requesterDetails(
    caseId: string,
    op: CaseOperation,
    cachedOnly = false,
  ) {
    const personal = op.context.context.kind === 'personal';
    if (cachedOnly && !personal) return;
    if (personal) await this.prepare(op);
    const key = this.requestKey(caseId, op);
    const ref = parseRequestKey(key);
    if (!ref) return;
    const checkSource = () => {
      if (this.requestKey(caseId, op) !== key) throw Error('case-changed');
    };

    // Team identities are read using the viewer's connection on each open.
    const db = personal ? this.store.customerDb() : undefined;
    const cached = db
      ?.prepare('SELECT encrypted FROM case_requesters WHERE case_id = ?')
      .get(caseId);
    let legacyName: string | undefined;
    if (cached) {
      const value = await this.environment.encryption.decryptString(
        Buffer.from(cached.encrypted as Uint8Array),
      );
      checkSource();
      // Legacy rows contain a single line with just the requester's name.
      if (value.startsWith('\n')) {
        const details = JSON.parse(value) as RequesterDetails;
        return { ...details, ref };
      }
      if (cachedOnly || ref.kind === 'slack') return { ref, name: value };
      legacyName = value;
    }
    if (cachedOnly) return;

    const result = await this.readRequester(ref, op);
    checkSource();
    if (!result) return { ref, name: legacyName };
    const details = { ...result, name: result.name || legacyName };
    if (db && (await this.environment.encryption.isEncryptionAvailable())) {
      checkSource();
      const encrypted = await this.environment.encryption.encryptString(
        `\n${JSON.stringify(details)}`,
      );
      checkSource();
      db.prepare(`
        INSERT INTO case_requesters (case_id, encrypted) VALUES (?, ?)
        ON CONFLICT (case_id) DO UPDATE SET encrypted = excluded.encrypted
      `).run(caseId, encrypted);
    }
    checkSource();
    return { ...details, ref };
  }

  private async readRequester(
    ref: RequestRef,
    op: CaseOperation,
  ): Promise<RequesterDetails | undefined> {
    let result: RequesterDetails | undefined;
    try {
      result = await this.environment.lookupRequester?.(ref, op.signal);
    } catch {
      // The case can still be imported when the source can't resolve its requester.
    }
    this.guard(op);
    if (!result) return;
    const name = result.name
      ?.replace(/[\s\p{Cc}]+/gu, ' ')
      .trim()
      .slice(0, 120)
      .toWellFormed();
    const id = result.zendeskUserId;
    const zendeskUserId =
      ref.kind === 'zendesk' && id && Number.isSafeInteger(id) && id > 0
        ? id
        : undefined;
    const slackUserId =
      ref.kind === 'slack' &&
      /^[UW][A-Z0-9]{4,29}$/.test(result.slackUserId ?? '')
        ? result.slackUserId
        : undefined;
    const address = result.email?.trim();
    const email =
      address && !/\p{Cc}/u.test(address) && customerEmailKey(address)
        ? address.toWellFormed()
        : undefined;
    return name || zendeskUserId
      ? { name, zendeskUserId, slackUserId, email }
      : undefined;
  }

  private async encryptCustomerValue(value: string | Omit<Customer, 'id'>) {
    const { encryption } = this.environment;
    if (!(await encryption.isEncryptionAvailable()))
      throw Error('customer-storage-unavailable');
    return encryption.encryptString(
      typeof value === 'string' ? value : JSON.stringify(value),
    );
  }

  async searchReferences(
    kind: 'customer' | 'ticket',
    query: string,
    op: CaseOperation,
  ) {
    const search = normalizeLookup(query);
    if (!search || query.length > 120) throw Error('invalid-reference-search');
    this.guard(op);
    const personal = op.context.context.kind === 'personal';
    if (personal) await this.prepare(op);
    const matches = (...fields: (string | undefined)[]) =>
      fields.some((field) => field && normalizeLookup(field).includes(search));
    const directory =
      personal && kind === 'customer'
        ? (await this.customers(op)).customers
        : [];
    this.guard(op);
    const index = personal
      ? this.store.searchIndex()
      : this.team!.sync.searchIndex();
    const cases = index.metadata('case');
    this.guard(op);
    return kind === 'customer'
      ? {
          customers: directory
            .filter(({ name, reference }) => matches(name, reference))
            .slice(0, 10)
            .map(({ name, reference }) => ({ name, reference })),
          cases: cases
            .filter(({ customer }) =>
              matches(customer.name, customer.reference),
            )
            .slice(0, 10)
            .map(({ number, title, customer }) => ({
              number,
              title,
              customer,
            })),
        }
      : {
          cases: cases
            .filter(
              ({ title, ticket, issue }) =>
                (ticket || issue) && matches(title, ticket, issue),
            )
            .slice(0, 10)
            .map(({ number, title, ticket, issue }) => ({
              number,
              title,
              ticket,
              issue,
            })),
        };
  }

  read(caseId: string, op: CaseOperation) {
    if (op.context.context.kind === 'team')
      return this.withChats(this.team!.read(caseId, op));
    this.authorize(caseId, op);
    return this.store.case(caseId)!;
  }

  // Team cases are shared, but which local chats they attach to stays on
  // this computer (on the chat), so callers see one chatIds field in both kinds.
  private withChats<T extends { id: string; chatIds: string[] }>(c: T): T {
    return { ...c, chatIds: this.teamChats?.chats(c.id) ?? [] };
  }

  linkChat(caseId: string, chatId: string, op: CaseOperation) {
    if (this.read(caseId, op).chatIds.includes(chatId)) return;
    if (this.caseForChat(chatId)) throw Error('chat-has-case');
    if (op.context.context.kind === 'team') {
      if (!this.teamChats) throw Error('sync-unavailable-operation');
      this.teamChats.link(chatId, caseId);
    } else this.store.linkChat(caseId, chatId, this.now());
    this.emit();
  }

  unlinkChat(caseId: string, chatId: string, op: CaseOperation) {
    if (!this.read(caseId, op).chatIds.includes(chatId))
      throw Error('invalid-entry');
    if (op.context.context.kind === 'team')
      this.teamChats!.link(chatId, undefined);
    else this.store.unlinkChat(caseId, chatId);
    this.emit();
  }

  async people(op: CaseOperation) {
    this.guard(op);
    if (op.context.context.kind === 'team') {
      const { members } = await this.team!.sync.collaboration();
      this.guard(op);
      return members;
    }
    return [{ id: LOCAL_PERSON, name: 'You', role: 'on this computer' }];
  }

  async assign(
    caseId: string,
    action: unknown,
    recipientId: unknown,
    ownerRevision: unknown,
    op: CaseOperation,
  ) {
    this.guard(op);
    if (
      typeof action !== 'string' ||
      !['bring-in', 'handoff'].includes(action) ||
      typeof recipientId !== 'string' ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(recipientId) ||
      !Number.isSafeInteger(ownerRevision) ||
      Number(ownerRevision) < 0
    )
      throw Error('invalid-entry');
    const before = this.read(caseId, op);
    if ((before.ownerRevision ?? 0) !== ownerRevision)
      throw Error('case-changed');
    if (op.context.context.kind === 'team') {
      const lease = this.team!.guard(op, true);
      if (before.ownerId !== lease.accountId && recipientId !== lease.accountId)
        throw Error('case-assignment-denied');
      const people = await this.people(op);
      this.guard(op);
      if (!people.some((p) => p.id === recipientId && p.role !== 'viewer'))
        throw Error('case-assignment-denied');
      if (JSON.stringify(before) !== JSON.stringify(this.read(caseId, op)))
        throw Error('case-changed');
      await this.team!.sync.collaborate({
        id: randomUUID(),
        caseId,
        type: action as 'bring-in' | 'handoff',
        recipientId,
        ownerRevision: Number(ownerRevision),
      });
      this.guard(op);
      const saved = this.read(caseId, op);
      if (
        action === 'handoff'
          ? saved.ownerId !== recipientId
          : !saved.contributorIds?.includes(recipientId)
      )
        throw Error('case-assignment-unconfirmed');
      return saved;
    }
    this.authorize(caseId, op);
    if (recipientId !== LOCAL_PERSON) throw Error('case-assignment-denied');
    if (action === 'bring-in')
      this.store.addContributor(caseId, recipientId, this.now());
    this.emit();
    return this.read(caseId, op);
  }

  remove(caseId: string, op: CaseOperation) {
    if (op.context.context.kind === 'team')
      return this.team!.remove(caseId, op);
    this.authorize(caseId, op);
    this.store.removeCase(caseId, this.now());
    this.emit();
  }

  async rename(
    caseId: string,
    input: unknown,
    expectedTitle: unknown,
    op: CaseOperation,
  ): Promise<string> {
    if (op.context.context.kind === 'team')
      return this.team!.rename(caseId, input, expectedTitle, op);
    const title = checkedTitle(input);
    const before = this.read(caseId, op);
    if (before.title !== expectedTitle) throw Error('case-changed');
    if (title === before.title) return title;
    const [masked] = await this.mask([{ id: 'title', text: title }], op);
    const clean = checkedTitle(masked.text);
    this.authorize(caseId, op);
    this.store.renameCase(caseId, before.title, clean, this.now());
    this.emit();
    return clean;
  }

  async edit(
    caseId: string,
    entryId: string | undefined,
    input: unknown,
    op: CaseOperation,
    expectedVersion?: number,
  ) {
    if (op.context.context.kind === 'team')
      return this.team!.edit(caseId, entryId, input, op, expectedVersion);
    this.authorize(caseId, op);
    if (
      op.humanEditRequestId &&
      (!/^[0-9a-f-]{36}$/i.test(op.humanEditRequestId) ||
        (entryId &&
          (!Number.isSafeInteger(expectedVersion) || expectedVersion! < 1)))
    )
      throw Error('invalid-entry');
    const before = entryId ? this.store.entry(caseId, entryId) : undefined;
    if (entryId && !before) throw Error('unknown-entry');
    if (
      before?.systemOwned ||
      (before?.section === 'actions' && before.pill !== 'Proposed')
    )
      throw Error('reserved-field');
    const version = entryId ? this.store.version(caseId, entryId) : 0;
    if (expectedVersion !== undefined && version !== expectedVersion)
      throw Error('case-changed');
    let value = input === undefined ? undefined : checkedCaseEntry(input);
    if (before?.section === 'resolution' || value?.section === 'resolution')
      throw Error('reserved-field');
    if (!value && !before) throw Error('invalid-entry');
    if (before && value && value.section !== before.section)
      throw Error('invalid-entry');
    if (value) {
      const fields = ['label', 'text', 'detail'].filter(
        (key) => value![key as keyof EntryValue] !== undefined,
      );
      const masked = await this.mask(
        fields.map((key) => ({
          id: key,
          text: String(value![key as keyof EntryValue]),
        })),
        op,
      );
      const clean = { ...value };
      for (const field of masked)
        (clean as Record<string, unknown>)[field.id] = field.text;
      value = evidence(checkedCaseEntry(clean));
      if (before && same(before, value)) throw Error('case-unchanged');
    }
    this.authorize(caseId, op);
    if (entryId && this.store.entry(caseId, entryId)?.systemOwned)
      throw Error('reserved-field');
    const id = entryId ?? op.humanEditRequestId ?? randomUUID(),
      changeId = randomUUID();
    this.store.writeEntry({
      caseId,
      entryId: id,
      value,
      position:
        before?.position ?? this.store.nextPosition(caseId, value!.section),
      version: version + 1,
      expectedVersion: version,
      by: LOCAL_PERSON,
      onBehalfOf: op.humanEditRequestId ? undefined : LOCAL_PERSON,
      at: this.now(),
      change: { id: changeId, before: before && valueOf(before) },
    });
    const source = value ?? before!;
    const update: CaseUpdate = {
      caseId,
      changeId,
      entryId: id,
      section: source.section,
      text: `${!before ? '+1 · ' : value ? 'Edited · ' : 'Removed · '}${(source.text || source.detail || '').slice(0, 140)}`,
    };
    op.committed?.(update);
    this.emit();
    return { ...update, version: version + 1 };
  }

  undo(
    caseId: string,
    changeId: string,
    op: CaseOperation,
  ): { ok: true } | { error: string } {
    return this.reverseChange(caseId, changeId, op, 'undo');
  }

  reverseChange(
    caseId: string,
    changeId: string,
    op: CaseOperation,
    action: 'undo' | 'redo',
  ): { ok: true } | { error: string } {
    if (op.context.context.kind === 'team')
      return this.team!.reverseChange(caseId, changeId, op, action);
    this.authorize(caseId, op);
    const change = this.store.change(caseId, changeId);
    if (!change) throw Error('unknown-change');
    const redo = action === 'redo';
    if (redo && !change.undoneAt) throw Error('case-changed');
    if (!redo && change.undoneAt) throw Error('already-undone');
    const owner = this.store.owner(caseId)!;
    if (
      ![change.by, change.onBehalfOf, owner.owner_id].includes(LOCAL_PERSON) ||
      change.systemOwned ||
      [change.before, change.after].some(
        (value) =>
          value?.section === 'resolution' ||
          (value?.section === 'actions' && value.pill !== 'Proposed'),
      )
    )
      throw Error('reserved-field');
    const version = this.store.version(caseId, change.entryId);
    if (
      change.version === undefined ||
      version !== change.version + (redo ? 1 : 0)
    )
      return { error: CHANGED_SINCE };
    this.guard(op);
    this.store.writeEntry({
      caseId,
      entryId: change.entryId,
      value: redo ? change.after : change.before,
      position: this.store.position(caseId, change.entryId) ?? 0,
      version: version + 1,
      expectedVersion: version,
      by: LOCAL_PERSON,
      at: this.now(),
      reversal: { id: changeId, action },
    });
    this.emit();
    return { ok: true };
  }
  close() {
    this.pending.abort();
    this.lifetime.abort();
    this.store.close();
  }
}
