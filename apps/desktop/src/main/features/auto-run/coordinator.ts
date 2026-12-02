import type {
  AccountSnapshot,
  ActiveContext,
  ContextStamp,
} from '../../../contracts/accounts';
import type { SyncService } from '../sync/service';
import { workspaceKey } from '../sync/workspaces.ts';
import type { Intake } from './intake';
import type { RunQueue } from './queue';
import type { AutoRunState, AutoRunSettingsStore } from './settings';

export type AutoRunWorkspace = {
  context: ContextStamp;
  state: AutoRunState;
  settings: AutoRunSettingsStore;
  intake: Intake;
  queue: RunQueue;
  sync?: SyncService;
};

type Entry = {
  workspace: AutoRunWorkspace;
  pending?: Promise<void>;
  running: boolean;
  opened: boolean;
};

type Dependencies = {
  context(context: ActiveContext): ContextStamp;
  create(stamp: ContextStamp): AutoRunWorkspace;
  release(stamp: ContextStamp, revoke: boolean): Promise<void>;
  flush?(sync: SyncService): Promise<void>;
};

export class AutoRunCoordinator {
  private readonly entries = new Map<string, Entry>();
  private readonly closing = new Map<string, Promise<void>>();
  private readonly deps: Dependencies;
  private suspended = false;

  constructor(deps: Dependencies) {
    this.deps = deps;
  }

  scope(context: ActiveContext) {
    return this.entries.get(workspaceKey(this.deps.context(context)))
      ?.workspace;
  }

  get active() {
    return [...this.entries.values()].some(({ workspace }) => {
      try {
        return workspace.state.available();
      } catch {
        return false;
      }
    });
  }

  holds(caseId: string, context: ActiveContext) {
    return this.scope(context)?.queue.holds(caseId) ?? false;
  }

  resume() {
    this.suspended = false;
  }

  async reconcile(
    snapshot: Pick<AccountSnapshot, 'context' | 'view'>,
    refreshExisting = false,
  ) {
    if (this.suspended) return;
    const principal = this.deps.context({ kind: 'personal' });
    const contexts = [principal];
    const view = snapshot.view;
    if (principal.accountId && view?.account.id === principal.accountId) {
      const allowed = new Set(
        view.organizations
          .filter(
            (org) => org.access === 'active' || org.access === 'read-only',
          )
          .map((org) => org.id),
      );
      for (const team of view.workspaces)
        if (allowed.has(team.organizationId))
          contexts.push(
            this.deps.context({
              kind: 'team',
              organizationId: team.organizationId,
              workspaceId: team.id,
            }),
          );
    }
    const wanted = new Map(
      contexts.map((context) => [workspaceKey(context), context]),
    );
    const refresh = [];
    for (const [key, entry] of this.entries)
      if (!wanted.has(key)) {
        const stamp = entry.workspace.context;
        const team = stamp.context;
        const revoke =
          team.kind === 'team' &&
          !!view &&
          view.account.id === stamp.accountId &&
          stamp.accountId === principal.accountId &&
          stamp.generation === principal.generation &&
          (!view.workspaces.some(
            (item) =>
              item.id === team.workspaceId &&
              item.organizationId === team.organizationId,
          ) ||
            view.organizations.some(
              (item) =>
                item.id === team.organizationId && item.access === 'revoked',
            ));
        refresh.push(
          this.remove(key, entry, 'Workspace access removed', revoke),
        );
      }
    for (const [key, stamp] of wanted) {
      if (this.closing.has(key)) continue;
      let entry = this.entries.get(key);
      if (!entry) {
        entry = {
          workspace: this.deps.create(stamp),
          running: false,
          opened: false,
        };
        this.entries.set(key, entry);
      }
      if (refreshExisting || !entry.opened || stamp.context.kind === 'personal')
        refresh.push(this.refreshEntry(key, entry));
    }
    await Promise.allSettled(refresh);
  }

  private refreshEntry(key: string, entry: Entry): Promise<void> {
    if (entry.pending) return entry.pending;
    const { context, state, intake, queue, sync } = entry.workspace;
    const current = () => !this.suspended && this.entries.get(key) === entry;
    entry.pending = Promise.resolve()
      .then(async () => {
        if (!current()) return;
        if (sync) {
          await sync.activate(context);
          if (entry.opened) await sync.sync();
          entry.opened = true;
          if (!current()) return;
          await state.refresh();
        }
        if (!current()) return;
        if (!state.available()) {
          if (entry.running) {
            intake.stop();
            entry.running = false;
          }
          return;
        }
        if (sync) sync.guard(true);
        if (!entry.running) {
          await queue.recover();
          if (!current()) return;
          entry.running = true;
          intake.start();
        }
      })
      .finally(() => {
        entry.pending = undefined;
      });
    return entry.pending;
  }

  private remove(
    key: string,
    entry: Entry,
    reason: string,
    revoke: boolean,
    flush = false,
  ) {
    this.entries.delete(key);
    const { context, intake, queue, sync } = entry.workspace;
    intake.stop();
    const done = Promise.resolve()
      .then(async () => {
        try {
          const released = await queue.close(reason, flush);
          if (
            flush &&
            sync &&
            (released || sync.outbox().some((op) => op.type === 'run-status'))
          )
            await this.deps.flush?.(sync);
        } finally {
          await this.deps.release(context, revoke);
        }
      })
      .finally(() => this.closing.delete(key));
    this.closing.set(key, done);
    return done;
  }

  async close(reason: string, flush = false) {
    this.suspended = true;
    const closing = [...this.entries].map(([key, entry]) =>
      this.remove(key, entry, reason, false, flush),
    );
    await Promise.allSettled([...closing, ...this.closing.values()]);
  }
}
