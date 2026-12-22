import {
  checkedAutoRunSettings,
  type TeamAutoRun,
} from '@supahelp/contracts/auto-run';
import type {
  AccountSnapshot,
  ContextStamp,
} from '../../../contracts/accounts';
import {
  sourceKey,
  type AutoRunSettings,
} from '../../../contracts/auto-run.ts';
import type { ModelsSettings } from '../../../contracts/chat.ts';

export { sourceKey };

type Store = {
  get<T>(id: string): T | undefined;
  put(id: string, value: unknown): void;
};
const KEY = 'auto-run/settings';
// ChatModels' own last resort; auto-run:get shows the live chat default
// instead until the first save.
const FALLBACK_MODEL = { provider: 'claude', model: 'sonnet' } as const;

export function resolveAutoRunModel(
  settings: AutoRunSettings,
  catalog: Pick<ModelsSettings, 'models' | 'defaults' | 'selected'>,
) {
  const configured = settings.version ? settings.model : catalog.selected;
  const sameProvider = catalog.defaults[configured.provider];
  const configuredAvailable =
    sameProvider &&
    catalog.models.some(
      (model) =>
        model.provider === configured.provider &&
        model.model === configured.model,
    );
  const effective = configuredAvailable
    ? configured
    : (sameProvider ?? catalog.defaults.claude ?? catalog.defaults.chatgpt);
  return { configured, effective };
}

// The build switch for signed-out dogfood; Vite defines it in packaged builds.
export const autoRunBuild = () =>
  typeof __SUPAHELP_AUTO_RUN__ === 'undefined'
    ? process.env.SUPAHELP_AUTO_RUN === '1'
    : __SUPAHELP_AUTO_RUN__;

// The Personal rule. A team asks its server instead (AutoRunState).
export const autoRunAvailable = ({
  context,
  view,
}: Pick<AccountSnapshot, 'context' | 'view'>) =>
  context.context.kind === 'personal' &&
  (view?.featureFlags?.['release.auto-run'] === true || autoRunBuild());

const sameContext = (a: ContextStamp, b: ContextStamp) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether Autopilot is on here, and a team's settings. Personal applies the
 * account flag; a team keeps its server's last answer to GET /auto-run (200
 * on, 404 off) for the context that asked. Nothing here decides access.
 */
export class AutoRunState {
  private deps: {
    snapshot(): Pick<AccountSnapshot, 'context' | 'view'>;
    // GET and PUT /auto-run for `context`; they throw once it is not current.
    read(context: ContextStamp): Promise<TeamAutoRun>;
    write(
      context: ContextStamp,
      settings: AutoRunSettings,
    ): Promise<TeamAutoRun>;
    changed(): void;
  };
  private cached?: { context: ContextStamp; value: TeamAutoRun | null };
  constructor(deps: AutoRunState['deps']) {
    this.deps = deps;
  }
  /** The one synchronous availability rule. */
  available() {
    const snapshot = this.deps.snapshot();
    return snapshot.context.context.kind === 'personal'
      ? autoRunAvailable(snapshot)
      : !!this.team();
  }
  inTeam() {
    return this.deps.snapshot().context.context.kind === 'team';
  }
  /** The current team context's last answer; undefined when off or unknown. */
  team(): TeamAutoRun | undefined {
    const { context } = this.deps.snapshot();
    if (context.context.kind !== 'team' || !this.cached) return;
    if (!sameContext(this.cached.context, context)) return;
    return this.cached.value ?? undefined;
  }
  /** Asks the server again; a failure other than an answer keeps the last one. */
  async refresh() {
    const { context } = this.deps.snapshot();
    if (context.context.kind !== 'team') return;
    let value: TeamAutoRun | null;
    try {
      value = checkedTeamAutoRun(await this.deps.read(context));
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      // 404: Autopilot is off. 401/403: not a member here any more.
      if (status !== 404 && status !== 401 && status !== 403) return;
      value = null;
    }
    this.store(context, value);
  }
  /** PUT; the server checks the role and the version. */
  async save(settings: AutoRunSettings) {
    const { context } = this.deps.snapshot();
    if (!this.team()) throw Error('unavailable');
    let value: TeamAutoRun;
    try {
      value = checkedTeamAutoRun(await this.deps.write(context, settings));
    } catch (error) {
      const { status, code } = error as { status?: unknown; code?: unknown };
      if (status === 404) this.store(context, null);
      // The page says the settings were reloaded; make it so.
      else await this.refresh();
      // AccountApiError's message is a sentence; callers map the code.
      throw typeof code === 'string' ? Error(code) : error;
    }
    this.store(context, value);
    return value;
  }
  // Answers can arrive out of order. Settings versions only grow, so an
  // older version never replaces a newer one; off (null) always applies.
  private store(context: ContextStamp, value: TeamAutoRun | null) {
    if (!sameContext(context, this.deps.snapshot().context)) return;
    const held = this.cached?.value;
    if (
      value &&
      held &&
      sameContext(this.cached!.context, context) &&
      held.settings.version > value.settings.version
    )
      return;
    const before = JSON.stringify(this.cached);
    this.cached = { context, value };
    if (JSON.stringify(this.cached) !== before) this.deps.changed();
  }
}

function checkedTeamAutoRun(input: TeamAutoRun): TeamAutoRun {
  if (
    !input ||
    typeof input.canEdit !== 'boolean' ||
    typeof input.ownerName !== 'string'
  )
    throw Error('invalid-input');
  const settings = checkedAutoRunSettings(input.settings);
  return {
    settings,
    canEdit: input.canEdit,
    ownerName: input.ownerName,
  };
}

/**
 * Personal settings live in the current personal workspace's encrypted store;
 * a team's are its server's (through AutoRunState).
 */
export class AutoRunSettingsStore {
  private store: () => Store;
  private state?: AutoRunState;
  constructor(store: () => Store, state?: AutoRunState) {
    this.store = store;
    this.state = state;
  }
  /** False only when a team's server says this person cannot change them. */
  canEdit() {
    if (!this.state?.inTeam()) return true;
    return this.state.team()?.canEdit ?? false;
  }
  get(): AutoRunSettings {
    // A team never reads the personal store, even before its server answers.
    if (this.state?.inTeam()) {
      const team = this.state.team();
      return team
        ? structuredClone(team.settings)
        : { model: { ...FALLBACK_MODEL }, sources: [], version: 0 };
    }
    const saved = this.store().get<unknown>(KEY);
    if (saved !== undefined)
      try {
        return checkedAutoRunSettings(saved);
      } catch {
        /* Unreadable settings start over; the next save replaces them. */
      }
    return { model: { ...FALLBACK_MODEL }, sources: [], version: 0 };
  }
  /** Personal saves at once; a team's save is the server's answer. */
  save(
    next: unknown,
    expectedVersion: number,
  ): AutoRunSettings | Promise<AutoRunSettings> {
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
    // The server stores version + 1 when `version` is the one it holds.
    if (this.state?.inTeam())
      return this.state!.save({ ...value, version: expectedVersion }).then(
        (saved) => saved.settings,
      );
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
