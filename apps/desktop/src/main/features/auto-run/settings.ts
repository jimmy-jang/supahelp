import { checkedAutoRunSettings } from '@supahelp/contracts/auto-run';
import type { AccountSnapshot } from '../../../contracts/accounts';
import {
  sourceKey,
  type AutoRunSettings,
} from '../../../contracts/auto-run.ts';

export { sourceKey };

type Store = {
  get<T>(id: string): T | undefined;
  put(id: string, value: unknown): void;
};
const KEY = 'auto-run/settings';
// ChatModels' own last resort; auto-run:get shows the live chat default
// instead until the first save.
const FALLBACK_MODEL = { provider: 'claude', model: 'sonnet' } as const;

// The build switch for signed-out dogfood; Vite defines it in packaged builds.
export const autoRunBuild = () =>
  typeof __SUPAHELP_AUTO_RUN__ === 'undefined'
    ? process.env.SUPAHELP_AUTO_RUN === '1'
    : __SUPAHELP_AUTO_RUN__;

// Personal only: a team workspace never sees Auto run (R2).
export const autoRunAvailable = ({
  context,
  view,
}: Pick<AccountSnapshot, 'context' | 'view'>) =>
  context.context.kind === 'personal' &&
  (view?.featureFlags?.['release.auto-run'] === true || autoRunBuild());

// Personal settings, kept in the current personal workspace's encrypted store.
export class AutoRunSettingsStore {
  private store: () => Store;
  constructor(store: () => Store) {
    this.store = store;
  }
  get(): AutoRunSettings {
    const saved = this.store().get<unknown>(KEY);
    if (saved !== undefined)
      try {
        return checkedAutoRunSettings(saved);
      } catch {
        /* Unreadable settings start over; the next save replaces them. */
      }
    return { model: { ...FALLBACK_MODEL }, sources: [], version: 0 };
  }
  save(next: unknown, expectedVersion: number): AutoRunSettings {
    if (
      !next ||
      typeof next !== 'object' ||
      Array.isArray(next) ||
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 0
    )
      throw Error('invalid-input');
    const value = checkedAutoRunSettings({
      ...next,
      version: expectedVersion + 1,
    });
    if (new Set(value.sources.map(sourceKey)).size !== value.sources.length)
      throw Error('duplicate-source');
    const previous = this.get();
    if (previous.version !== expectedVersion) throw Error('settings-changed');
    const started = new Map(
      previous.sources.flatMap((source) =>
        'mailbox' in source ? [[sourceKey(source), source.since] as const] : [],
      ),
    );
    const now = Date.now();
    for (const source of value.sources)
      if ('mailbox' in source)
        source.since = started.get(sourceKey(source)) ?? now;
    this.store().put(KEY, value);
    return value;
  }
}
