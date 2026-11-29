import type { ContextStamp } from '../../../contracts/accounts';
import type { CaseRecord } from '../../../contracts/cases';
import type { Handoff } from '../../../contracts/auto-run';
import type { CaseOperation, CaseService } from '../cases/service';
import type { RunResult } from './runner.ts';

export const SLOTS = 3;
// ponytail: a case waiting for a missing source, connection or sign-in is
// checked again on this timer; a change event would start it sooner.
export const RETRY_EVERY = 5_000;

type Deps = {
  cases: Pick<
    CaseService,
    'read' | 'setRunStatus' | 'runCases' | 'releaseRuns'
  >;
  runOne: (caseId: string, signal: AbortSignal) => Promise<RunResult>;
  // Why a queued case cannot start yet; undefined when it can.
  missing: (caseId: string, op: CaseOperation) => Promise<string | undefined>;
  context: () => ContextStamp;
  // `accountId` is the account the run belonged to.
  notify: (caseId: string, text: string, accountId: string | null) => void;
  // Returns the cancel function.
  setTimer: (run: () => void, ms: number) => () => void;
};

type Live = { controller: AbortController; settled?: Promise<void> };

/** Runs queued cases, 3 at a time, in the order Run was clicked. */
export class RunQueue {
  private deps: Deps;
  // Set by recover(); undefined while closed.
  private context?: ContextStamp;
  private waiting: string[] = [];
  private live = new Map<string, Live>();
  private pumping = false;
  private again = false;
  private cancelRetry?: () => void;

  constructor(deps: Deps) {
    this.deps = deps;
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
   * Opens the queue in the current personal context. Every `running` case
   * with no live run, and every `queued` one, is queued again in Run order.
   */
  async recover(): Promise<void> {
    let context = this.deps.context();
    if (context.context.kind !== 'personal') return;
    // Open already for this context: keep it, or live runs would look stale.
    if (JSON.stringify(this.context) === JSON.stringify(context))
      context = this.context!;
    this.context = context;
    const ids = await this.deps.cases.runCases(this.op(context));
    if (this.context !== context) return;
    const lost = ids.filter((id) => !this.live.has(id));
    this.deps.cases.releaseRuns(lost);
    for (const id of lost)
      if (!this.waiting.includes(id)) this.waiting.push(id);
    this.pump();
  }

  /** Resume: `resume` goes back to `queued`. */
  async resume(caseId: string, op: CaseOperation) {
    if (
      this.live.has(caseId) ||
      this.deps.cases.read(caseId, op).status !== 'resume' ||
      !(await this.deps.cases.setRunStatus(caseId, 'queued', op))
    )
      throw Error('case-changed');
    this.enqueue(caseId);
  }

  /** At a usage limit: running and queued cases go to `resume`. */
  pauseForLimit(): void {
    const context = this.context;
    if (!context) return;
    const ids = [...this.live.keys(), ...this.waiting];
    this.waiting = [];
    // Their results are dropped; a run aborted here never hands off.
    for (const live of this.live.values()) live.controller.abort();
    void (async () => {
      let moved: string | undefined;
      for (const id of ids)
        if (
          await this.deps.cases
            .setRunStatus(id, 'resume', this.op(context))
            .catch(() => false)
        )
          moved ??= id;
      if (moved)
        this.deps.notify(
          moved,
          "Auto run paused at the provider's usage limit",
          context.accountId,
        );
    })();
  }

  /**
   * Quit or an account switch. Stops the runs and puts their cases back in
   * the queue, or hands them off with `handoff` (the Supahelp sign-in was
   * removed). Call it before the personal database closes or switches.
   */
  async close(handoff?: (c: CaseRecord) => Handoff): Promise<void> {
    this.context = undefined;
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
    this.deps.cases.releaseRuns(
      live.map(([id]) => id),
      handoff,
    );
  }

  private pump() {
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
        if (!context || this.live.size >= SLOTS) return;
        let missing: string | undefined;
        try {
          if (this.deps.cases.read(id, this.op(context)).status !== 'queued') {
            this.drop(id);
            continue;
          }
          missing = await this.deps.missing(id, this.op(context));
        } catch (error) {
          if (error instanceof Error && error.message === 'unknown-case')
            this.drop(id);
          continue;
        }
        if (
          missing ||
          this.context !== context ||
          !this.waiting.includes(id) ||
          this.live.size >= SLOTS
        )
          continue;
        this.drop(id);
        this.start(id, context);
      }
    } while (this.again);
  }

  private drop(id: string) {
    this.waiting = this.waiting.filter((other) => other !== id);
  }

  private start(id: string, context: ContextStamp) {
    const run: Live = { controller: new AbortController() };
    const { signal } = run.controller;
    this.live.set(id, run);
    const current = () => !signal.aborted && this.context === context;
    run.settled = this.deps
      .runOne(id, signal)
      .then(async (result) => {
        if (!current()) return;
        if (result.kind === 'limit') return this.pauseForLimit();
        const { handoff, log } = result;
        if (
          await this.deps.cases.setRunStatus(id, 'handoff', this.op(context), {
            handoff,
            log,
          })
        )
          this.deps.notify(
            id,
            `${this.deps.cases.read(id, this.op(context)).title} is handed off`,
            context.accountId,
          );
      })
      .catch(async (error) => {
        if (
          !current() ||
          (error instanceof Error &&
            ['case-changed', 'unknown-case'].includes(error.message))
        )
          return;
        // Never leave a case Investigating with nothing running it.
        await this.deps.cases
          .setRunStatus(id, 'handoff', this.op(context), {
            handoff: {
              found: [],
              notDone: [],
              next: 'The run could not finish. Continue in the case chat.',
              stoppedReason: 'provider-error',
            },
          })
          .catch(() => {});
      })
      .finally(() => {
        if (this.live.get(id) === run) this.live.delete(id);
        this.pump();
      });
  }
}
