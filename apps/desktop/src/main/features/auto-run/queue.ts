import type { ModelSelection, ProviderId } from '../../../contracts/chat';
import type { ContextStamp } from '../../../contracts/accounts';
import type { CaseRecord } from '../../../contracts/cases';
import type { CaseOperation, CaseService } from '../cases/service';
import {
  stoppedHandoff,
  USAGE_LIMIT_DETAIL,
  type RunResult,
} from './runner.ts';

export const SLOTS = 3;

export class RunSlots {
  private active = 0;
  private readonly available = new Set<() => void>();
  private readonly limited = new Set<(provider: ProviderId) => Promise<void>>();

  tryAcquire() {
    if (this.active >= SLOTS) return;
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      for (const wake of this.available) wake();
    };
  }

  onAvailable(wake: () => void) {
    this.available.add(wake);
    return () => {
      this.available.delete(wake);
    };
  }

  onLimit(pause: (provider: ProviderId) => Promise<void>) {
    this.limited.add(pause);
    return () => {
      this.limited.delete(pause);
    };
  }

  async pause(provider: ProviderId) {
    await Promise.allSettled([...this.limited].map((pause) => pause(provider)));
  }
}
// ponytail: a case waiting for a missing source, connection or sign-in is
// checked again on this timer; a change event would start it sooner.
export const RETRY_EVERY = 5_000;
// Sign-out waits at most this long for a team run to hand off (T19).
export const SIGN_OUT_WAIT = 5_000;

// Who holds a team run: a synced change of any of these stops it.
const authority = (c: CaseRecord) =>
  `${c.ownerId}/${c.ownerRevision ?? 0}/${c.runDevice?.id ?? ''}`;

type Deps = {
  cases: Pick<
    CaseService,
    | 'read'
    | 'setRunStatus'
    | 'runCases'
    | 'releaseRuns'
    | 'resume'
    | 'runStatusWaiting'
  >;
  runOne: (
    caseId: string,
    signal: AbortSignal,
    selection?: ModelSelection,
  ) => Promise<RunResult>;
  selection?: () => Promise<ModelSelection | undefined>;
  slots?: RunSlots;
  // Why a queued case cannot start yet; undefined when it can.
  missing: (
    caseId: string,
    op: CaseOperation,
    selection?: ModelSelection,
  ) => Promise<string | undefined>;
  context: () => ContextStamp;
  // `context` is the workspace the run belonged to.
  notify: (caseId: string, text: string, context: ContextStamp) => void;
  // Returns the cancel function.
  setTimer: (run: () => void, ms: number) => () => void;
};

type Live = {
  controller: AbortController;
  settled?: Promise<void>;
  finishing?: boolean;
  // A team run: its owner, owner revision and device when it started.
  authority?: string;
  provider?: ProviderId;
};

/** Runs queued cases, 3 at a time, in the order Run was clicked. */
export class RunQueue {
  private deps: Deps;
  // Set by recover(); undefined while closed.
  private context?: ContextStamp;
  private waiting: string[] = [];
  // Stranded runs synced() already released while this queue is open: a
  // refused hand-off then waits for the next recover(), never a resend loop.
  private released = new Set<string>();
  private live = new Map<string, Live>();
  private pumping = false;
  private again = false;
  private cancelRetry?: () => void;
  private stopListening?: () => void;
  private paused = 0;
  private readonly slots: RunSlots;

  constructor(deps: Deps) {
    this.deps = deps;
    this.slots = deps.slots ?? new RunSlots();
  }

  // Writes use the context the queue opened in and a signal nothing aborts:
  // window close and account switches cancel `operationSignal()`.
  private op(context = this.context): CaseOperation {
    if (!context) throw Error('auto-run-closed');
    return { context, signal: new AbortController().signal };
  }
  /** For the runner: the queue's context. Throws while closed. */
  operation(): CaseOperation {
    return this.op();
  }
  /** The account the queue is open for; undefined while closed. */
  account() {
    return this.context?.accountId;
  }

  /** True while a run is going. */
  active() {
    return this.live.size > 0;
  }
  /** True while a run is starting or running this case. */
  holds(caseId: string) {
    return this.live.has(caseId);
  }

  enqueue(caseId: string): void {
    if (!this.context || this.live.has(caseId)) return;
    if (!this.waiting.includes(caseId)) this.waiting.push(caseId);
    this.pump();
  }

  /**
   * Opens the queue. Interrupted runs hand off; waiting cases start in Run
   * order. A team opens only this person's runs on this install.
   */
  async recover(): Promise<void> {
    let context = this.deps.context();
    this.released.clear();
    // Open already for this context: keep it, or live runs would look stale.
    if (JSON.stringify(this.context) === JSON.stringify(context))
      context = this.context!;
    this.context = context;
    if (!this.stopListening) {
      const wake = this.slots.onAvailable(() => this.pump());
      const limit = this.slots.onLimit(async (provider) => {
        if (this.context) await this.pauseForLimit(this.context, provider);
      });
      this.stopListening = () => {
        wake();
        limit();
      };
    }
    const ids = await this.deps.cases.runCases(this.op(context));
    if (this.context !== context) return;
    const lost = ids.filter((id) => !this.live.has(id));
    this.deps.cases.releaseRuns(
      lost,
      (c) =>
        stoppedHandoff(
          c,
          'stopped',
          'Autopilot ended before Supahelp could finish the investigation.',
        ),
      false,
      context,
    );
    for (const id of lost)
      if (!this.waiting.includes(id)) this.waiting.push(id);
    this.pump();
  }

  /**
   * Resume: `resume` goes back to `queued`. A team case is queued here only
   * after its server moved the run to this install.
   */
  async resume(caseId: string, op: CaseOperation) {
    if (op.context.context.kind === 'team') {
      if (this.live.has(caseId)) throw Error('case-changed');
      await this.deps.cases.resume(caseId, op);
      this.enqueue(caseId);
      return;
    }
    if (
      this.live.has(caseId) ||
      this.deps.cases.read(caseId, op).status !== 'resume' ||
      !(await this.deps.cases.setRunStatus(caseId, 'queued', op))
    )
      throw Error('case-changed');
    this.enqueue(caseId);
  }

  /**
   * After every team sync. A run whose owner, owner revision or device
   * changed, or whose status left queued or running, stops and writes
   * nothing. A claim this install won is picked up even when its reply was
   * lost; fill() starts only what is still queued.
   */
  synced() {
    const context = this.context;
    if (context?.context.kind !== 'team') return;
    const op = this.op(context);
    for (const [id, run] of this.live) {
      if (!run.authority || run.finishing || run.controller.signal.aborted)
        continue;
      try {
        const c = this.deps.cases.read(id, op);
        if (
          authority(c) !== run.authority ||
          (c.status !== 'queued' && c.status !== 'running')
        )
          run.controller.abort();
      } catch (error) {
        if (error instanceof Error && error.message === 'unknown-case')
          run.controller.abort();
      }
    }
    void this.deps.cases
      .runCases(op)
      .then((ids) => {
        if (this.context !== context) return;
        // Running here with no run live or starting, and no hand-off waiting:
        // a lost `running` reply, a failed last write, or a run from before a
        // switch. It hands off as recover() does.
        const keys = new Map<string, string>();
        const stranded = ids.filter((id) => {
          if (this.live.has(id)) return false;
          try {
            const c = this.deps.cases.read(id, op);
            const key = `${id}/${c.ownerRevision ?? 0}/${c.runStartedAt ?? ''}`;
            if (c.status !== 'running' || this.released.has(key)) return false;
            keys.set(id, key);
            return true;
          } catch {
            return false;
          }
        });
        // Marked only once queued: a read-only or locked cache retries later.
        for (const id of this.deps.cases.releaseRuns(
          stranded,
          (c) =>
            stoppedHandoff(
              c,
              'stopped',
              'Autopilot ended before Supahelp could finish the investigation.',
            ),
          false,
          context,
        ))
          this.released.add(keys.get(id)!);
        for (const id of ids) if (!stranded.includes(id)) this.enqueue(id);
      })
      .catch(() => {});
  }

  /**
   * Sign-out (T19): a team run hands off and is sent while the sign-in still
   * works. Bounded by SIGN_OUT_WAIT; no wait at all without a live team run.
   */
  signOut(flush: () => Promise<unknown>): Promise<void> {
    // A second sign-out click waits for the same release.
    if (this.releasing) return this.releasing;
    const context = this.context;
    if (
      context?.context.kind !== 'team' ||
      (!this.live.size && !this.deps.cases.runStatusWaiting(context))
    )
      return Promise.resolve();
    let cancel = () => {};
    const releasing = Promise.race<void>([
      this.close('Supahelp sign-in removed')
        .then(flush)
        .then(() => {})
        .catch(() => {}),
      new Promise<void>((resolve) => {
        cancel = this.deps.setTimer(resolve, SIGN_OUT_WAIT);
      }),
    ]).finally(() => {
      cancel();
      this.releasing = undefined;
    });
    this.releasing = releasing;
    return releasing;
  }
  private releasing?: Promise<void>;

  /** Stop active runs and hold the requests that were still waiting. */
  private async pauseForLimit(context: ContextStamp, provider?: ProviderId) {
    this.paused++;
    const op = this.op(context);
    const active = [...this.live].filter(
      ([, run]) =>
        !run.finishing &&
        !run.controller.signal.aborted &&
        (!provider || run.provider === provider),
    );
    try {
      await Promise.allSettled([
        ...active.map(async ([id, run]) => {
          run.controller.abort();
          const record = this.deps.cases.read(id, op);
          await this.deps.cases.setRunStatus(id, 'handoff', op, {
            handoff: stoppedHandoff(record, 'stopped', USAGE_LIMIT_DETAIL),
          });
        }),
        (async () => {
          if (
            provider &&
            (await this.deps.selection?.())?.provider !== provider
          )
            return;
          if (this.context !== context) return;
          const waiting = this.waiting;
          this.waiting = [];
          await Promise.allSettled(
            waiting.map((id) => this.deps.cases.setRunStatus(id, 'resume', op)),
          );
        })(),
      ]);
    } finally {
      this.paused--;
      this.pump();
    }
  }

  /**
   * Quit or an account switch. Hand off active runs before their personal
   * database or team cache closes or switches. Cases still waiting stay
   * queued. True when a team run was handed off (into its outbox).
   */
  async close(
    detail = 'Supahelp closed before Autopilot finished.',
    handoff = true,
  ): Promise<boolean> {
    const context = this.context;
    this.context = undefined;
    this.stopListening?.();
    this.stopListening = undefined;
    this.cancelRetry?.();
    this.waiting = [];
    const live = [...this.live];
    for (const [, run] of live) run.controller.abort();
    // An aborted run settles at once; this only bounds a slow model lookup.
    let cancel = () => {};
    await Promise.race([
      Promise.allSettled(live.map(([, run]) => run.settled)),
      new Promise<void>((resolve) => {
        cancel = this.deps.setTimer(resolve, 5_000);
      }),
    ]);
    cancel();
    // A run still settling after the bound must not make recover() skip it.
    for (const [id, run] of live)
      if (this.live.get(id) === run) this.live.delete(id);
    if (!handoff) return false;
    this.deps.cases.releaseRuns(
      live.map(([id]) => id),
      (c) => stoppedHandoff(c, 'stopped', detail),
      true,
      context,
    );
    return context?.context.kind === 'team' && live.length > 0;
  }

  private pump() {
    if (!this.context || this.paused) return;
    if (this.pumping) {
      this.again = true;
      return;
    }
    this.pumping = true;
    void this.fill().finally(() => {
      this.pumping = false;
      this.cancelRetry?.();
      this.cancelRetry = undefined;
      if (this.context && this.waiting.length && this.live.size < SLOTS)
        this.cancelRetry = this.deps.setTimer(() => this.pump(), RETRY_EVERY);
    });
  }

  private async fill() {
    do {
      this.again = false;
      for (const id of this.waiting) {
        const context = this.context;
        if (!context || this.paused || this.live.size >= SLOTS) return;
        let missing: string | undefined;
        let record: CaseRecord;
        let selection: ModelSelection | undefined;
        try {
          record = this.deps.cases.read(id, this.op(context));
          if (record.status !== 'queued') {
            this.drop(id);
            continue;
          }
          selection = await this.deps.selection?.();
          if (this.deps.selection && !selection) continue;
          missing = await this.deps.missing(id, this.op(context), selection);
        } catch (error) {
          if (error instanceof Error && error.message === 'unknown-case')
            this.drop(id);
          continue;
        }
        if (
          missing ||
          this.context !== context ||
          this.paused ||
          !this.waiting.includes(id) ||
          this.live.size >= SLOTS
        )
          continue;
        const release = this.slots.tryAcquire();
        if (!release) return;
        this.drop(id);
        this.start(
          id,
          context,
          context.context.kind === 'team' ? authority(record) : undefined,
          selection,
          release,
        );
      }
    } while (this.again);
  }

  private drop(id: string) {
    this.waiting = this.waiting.filter((other) => other !== id);
  }

  private start(
    id: string,
    context: ContextStamp,
    owner: string | undefined,
    selection: ModelSelection | undefined,
    release: () => void,
  ) {
    const run: Live = {
      controller: new AbortController(),
      authority: owner,
      provider: selection?.provider,
    };
    const { signal } = run.controller;
    this.live.set(id, run);
    const current = () => !signal.aborted && this.context === context;
    run.settled = Promise.resolve()
      .then(() => this.deps.runOne(id, signal, selection))
      .then(async (result) => {
        if (!current()) return;
        run.finishing = true;
        const paused =
          result.kind !== 'limit'
            ? undefined
            : run.provider
              ? this.slots.pause(run.provider)
              : this.pauseForLimit(context);
        const { handoff, log, titleEdit } = result;
        const applied = await this.deps.cases.setRunStatus(
          id,
          'handoff',
          this.op(context),
          { handoff, log, titleEdit },
        );
        await paused;
        if (applied && current())
          this.deps.notify(
            id,
            result.kind === 'limit'
              ? "Autopilot paused at the provider's usage limit"
              : `${this.deps.cases.read(id, this.op(context)).title} is handed off`,
            context,
          );
      })
      .catch(async (error) => {
        if (
          !current() ||
          (error instanceof Error &&
            ['case-changed', 'unknown-case'].includes(error.message))
        )
          return;
        // A team `running` the server never answered: still queued; try again.
        if (error instanceof Error && error.message === 'run-unconfirmed') {
          this.deps.setTimer(() => this.enqueue(id), RETRY_EVERY);
          return;
        }
        const op = this.op(context);
        try {
          const record = this.deps.cases.read(id, op);
          if (
            await this.deps.cases.setRunStatus(id, 'handoff', op, {
              handoff: stoppedHandoff(record, 'provider-error'),
            })
          )
            this.deps.notify(id, `${record.title} is handed off`, context);
        } catch {
          // The case or its workspace is no longer writable.
        }
      })
      .finally(() => {
        if (this.live.get(id) === run) this.live.delete(id);
        release();
        this.pump();
      });
  }
}
