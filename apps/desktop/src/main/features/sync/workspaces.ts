import type { ContextStamp } from '../../../contracts/accounts';
import type { SyncService } from './service';

export function workspaceKey({ accountId, generation, context }: ContextStamp) {
  return JSON.stringify([
    accountId,
    generation,
    context.kind,
    context.kind === 'team' ? context.organizationId : null,
    context.kind === 'team' ? context.workspaceId : null,
  ]);
}

export class WorkspaceSync {
  private readonly instances = new Map<
    string,
    { stamp: ContextStamp; sync: SyncService }
  >();
  private readonly closing = new Map<string, Promise<void>>();
  private readonly create: (stamp: ContextStamp) => SyncService;

  constructor(create: (stamp: ContextStamp) => SyncService) {
    this.create = create;
  }

  find(stamp: ContextStamp) {
    return this.instances.get(workspaceKey(stamp))?.sync;
  }

  get(stamp: ContextStamp) {
    const key = workspaceKey(stamp);
    if (this.closing.has(key)) throw Error('case-context');
    const current = this.instances.get(key);
    if (current) return current.sync;
    const sync = this.create(stamp);
    this.instances.set(key, { stamp, sync });
    return sync;
  }

  hasCache(accountId: string, workspaceId: string) {
    return [...this.instances.values()].some(
      ({ stamp }) =>
        stamp.accountId === accountId &&
        stamp.context.kind === 'team' &&
        stamp.context.workspaceId === workspaceId,
    );
  }

  async release(stamp: ContextStamp, revoke = false) {
    const key = workspaceKey(stamp);
    const pending = this.closing.get(key);
    if (pending) return pending;
    const entry = this.instances.get(key);
    if (!entry) return;
    const closing = Promise.resolve()
      .then(async () => {
        await entry.sync.deactivate({ revoke });
      })
      .finally(() => {
        this.instances.delete(key);
        this.closing.delete(key);
      });
    this.closing.set(key, closing);
    return closing;
  }

  async close() {
    await Promise.allSettled(
      [...this.instances.values()].map(({ stamp }) => this.release(stamp)),
    );
  }
}
