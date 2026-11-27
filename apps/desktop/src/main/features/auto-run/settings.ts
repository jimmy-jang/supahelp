import { checkedAutoRunSettings } from '@supahelp/contracts/auto-run';
import type { AccountSnapshot } from '../../../contracts/accounts';
import type {
  AutoRunSettings,
  AutoRunSource,
} from '../../../contracts/auto-run';

type Store = {
  get<T>(id: string): T | undefined;
  put(id: string, value: unknown): void;
};
const KEY = 'auto-run/settings';
// ChatModels' own last resort; auto-run:get shows the live chat default
// instead until the first save.
const FALLBACK_MODEL = { provider: 'claude', model: 'sonnet' } as const;

// `zd:<site>:view:<id>` or `sl:<team>:<channel>`.
export const sourceKey = (source: AutoRunSource) =>
  source.kind === 'zendesk-view'
    ? `zd:${source.site}:view:${source.id}`
    : `sl:${source.team}:${source.id}`;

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
    if (this.get().version !== expectedVersion) throw Error('settings-changed');
    this.store().put(KEY, value);
    return value;
  }
}
