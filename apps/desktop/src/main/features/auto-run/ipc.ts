import { parseRequestKey } from '@supahelp/contracts/auto-run';
import type { BrowserWindow, IpcMain } from 'electron';
import type { ContextStamp } from '../../../contracts/accounts';
import {
  mailProvider,
  type AutoRunSnapshot,
  type MailSource,
  type TeamInsights,
  type SourceOption,
} from '../../../contracts/auto-run.ts';
import type { ModelsSettings } from '../../../contracts/chat';
import { isTrustedSender } from '../../ipc/trusted-sender.ts';
import { zendeskSubdomain } from '../../integrations/zendesk.ts';
import { publicCaseError } from '../cases/errors.ts';
import type { CaseService } from '../cases/service.ts';
import type { Connections } from '../connections/service.ts';
import type { ZendeskConnector } from '../zendesk/service.ts';
import { decisionStats, insights } from './insights.ts';
import type { RunQueue } from './queue.ts';
import {
  resolveAutoRunModel,
  sourceKey,
  type AutoRunSettingsStore,
} from './settings.ts';

type Deps = {
  accounts: {
    assertCurrentContext(stamp: unknown): void;
  };
  settings: AutoRunSettingsStore;
  // AutoRunState.available: the one availability rule.
  available: () => boolean;
  models: () => Promise<ModelsSettings>;
  // Source key to items older than the catch-up window (from intake).
  skipped: () => Record<string, number>;
  // Drops what intake remembers about source keys no longer saved.
  forget: (sources: string[]) => Promise<void>;
  zendesk: Pick<ZendeskConnector, 'snapshot' | 'listViews'>;
  connections: Pick<
    Connections,
    'slackSource' | 'readForIntake' | 'mailFolders' | 'mailLink'
  >;
  cases: Pick<
    CaseService,
    | 'run'
    | 'dismiss'
    | 'requestKey'
    | 'operationSignal'
    | 'insightEvents'
    | 'insightHandoffs'
  >;
  queue: Pick<RunQueue, 'enqueue' | 'resume'>;
  // GET /insights for `context`: the team server's own numbers.
  teamInsights: (
    context: ContextStamp,
    from: string,
    to: string,
  ) => Promise<TeamInsights>;
  openExternal: (url: string) => Promise<void>;
  // Milliseconds of Slack name lookups before the rest show as IDs (tests).
  lookupTimeout?: number;
};

// The request's own page, built only from the validated parts of a stored key.
export function sourceUrl(key: unknown): string | undefined {
  const ref = parseRequestKey(key);
  if (ref?.kind === 'zendesk')
    return `https://${ref.subdomain}.zendesk.com/agent/tickets/${ref.ticketId}`;
  if (ref?.kind === 'slack')
    return `https://slack.com/archives/${ref.channel}/p${ref.ts.replace('.', '')}`;
}

// Codes the renderer maps itself; everything else gets one generic line.
const CODES = new Set([
  'settings-changed',
  'invalid-input',
  'duplicate-source',
  'zendesk-reconnect',
  'zendesk-views-forbidden',
  'zendesk-views-unavailable',
]);
const messages: Record<string, string> = {
  context: 'The account or workspace changed. Try again.',
  unavailable: 'Auto run is not available in this workspace.',
  'model-not-connected':
    'Connect the AI model for Auto run in Settings → Models.',
  'zendesk-disconnected': 'Connect Zendesk to list views.',
  'slack-disconnected': 'Connect Slack to list channels.',
  'insights-unavailable':
    'Supahelp couldn’t load Team Insights for this date range. Select Try again to reload the results.',
  forbidden: 'Only workspace owners and admins change Auto run settings.',
  'device-unavailable':
    "Supahelp could not save this computer's id. Check that its data folder is writable, then restart Supahelp.",
  'gmail-disconnected': 'Connect the Gmail mailbox in Settings → Connections.',
  'outlook-disconnected':
    'Connect the Outlook mailbox in Settings → Connections.',
  'gmail-labels-unavailable':
    'Gmail labels could not be listed. Try again or check the connection.',
  'outlook-folders-unavailable':
    'Outlook folders could not be listed. Try again or check the connection.',
};
// A case code ('case-changed', 'unknown-case' …) keeps its public message.
const caseMessage = (error: unknown) => {
  const text = publicCaseError(error);
  return text === publicCaseError(undefined) ? undefined : text;
};
const unconfirmedActions: Record<string, string> = {
  run: 'this case was queued for Auto run',
  dismiss: 'this case was dismissed',
  resume: 'Auto run was requeued',
};
const failure = (error: unknown, name: string) => {
  const code = error instanceof Error ? error.message : '';
  const unconfirmed = code === 'claim-unconfirmed' && unconfirmedActions[name];
  return {
    ok: false as const,
    error: unconfirmed
      ? `Supahelp couldn’t confirm that ${unconfirmed}. Check the case status before trying again.`
      : CODES.has(code)
        ? code
        : (messages[code] ??
          caseMessage(error) ??
          'Auto run could not complete this request.'),
  };
};
// A year, with the leap day.
const MAX_RANGE = 366 * 24 * 60 * 60 * 1000;
// Exactly the form events are stored in.
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

const plain = (value: unknown, keys: string[]) => {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Object.keys(value).every((key) => keys.includes(key))
  )
    throw Error('invalid-input');
  return value as Record<string, unknown>;
};

function handlersFor(deps: Deps) {
  const { settings, available } = deps;
  const requireModel = async (guard: () => void) => {
    const catalog = await deps.models();
    guard();
    if (!available()) throw Error('unavailable');
    if (!resolveAutoRunModel(settings.get(), catalog).effective)
      throw Error('model-not-connected');
  };
  const snapshot = async (): Promise<AutoRunSnapshot> => {
    const catalog = await deps.models();
    const saved = settings.get();
    const on = available();
    const { configured, effective } = resolveAutoRunModel(saved, catalog);
    return {
      available: on,
      modelReady: on && !!effective,
      canEdit: settings.canEdit(),
      settings: saved.version ? saved : { ...saved, model: configured },
      skipped: deps.skipped(),
    };
  };
  const zendeskOptions = async (signal: AbortSignal) => {
    const { state, site } = deps.zendesk.snapshot();
    if (state !== 'connected' || !site) throw Error('zendesk-disconnected');
    const subdomain = zendeskSubdomain(site);
    return (await deps.zendesk.listViews(signal)).map(
      (view): SourceOption => ({
        source: {
          kind: 'zendesk-view',
          site: subdomain,
          id: view.id,
          name: view.title.slice(0, 200),
        },
        detail: 'Zendesk view',
      }),
    );
  };
  // ponytail: one channel_info per channel; past the lookup limit the rest
  // show as IDs. A single conversations.list call would name them all.
  const slackOptions = async (signal: AbortSignal) => {
    const slack = deps.connections.slackSource();
    if (!slack) throw Error('slack-disconnected');
    const lookup = AbortSignal.any([
      signal,
      AbortSignal.timeout(deps.lookupTimeout ?? 25000),
    ]);
    const options: SourceOption[] = [];
    for (const channel of slack.channels) {
      let info: { name?: unknown; is_private?: unknown } = {};
      if (!lookup.aborted)
        try {
          const result = await deps.connections.readForIntake(
            'slack',
            'channel_info',
            { channel },
            lookup,
          );
          const part = result.content.find((part) => part.type === 'text');
          if (!result.isError && part?.type === 'text')
            info = JSON.parse(part.text)?.channel ?? {};
        } catch {
          /* No channels:read/groups:read grant, or out of time: the ID. */
        }
      signal.throwIfAborted();
      const name =
        typeof info.name === 'string' && info.name ? info.name : channel;
      options.push({
        source: {
          kind: 'slack-channel',
          team: slack.team,
          id: channel,
          name: name.slice(0, 200),
        },
        detail:
          info.is_private === true
            ? 'Private channel'
            : info.is_private === false
              ? 'Public channel'
              : 'Slack channel',
      });
    }
    return options;
  };
  const mailOptions = async (kind: MailSource['kind'], signal: AbortSignal) => {
    const provider = mailProvider(kind);
    try {
      const folders = await deps.connections.mailFolders(
        provider,
        AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      );
      return folders.map(
        ({ id, name, target }): SourceOption => ({
          source: { kind, id, name: name.slice(0, 200), mailbox: target.key },
          detail: target.address,
        }),
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === `${provider}-disconnected`
      )
        throw error;
      throw Error(
        kind === 'gmail-label'
          ? 'gmail-labels-unavailable'
          : 'outlook-folders-unavailable',
      );
    }
  };
  // A person's click, so the case operation may be cancelled with the window.
  const caseInput = (input: unknown, context: ContextStamp) => {
    const { caseId } = plain(input, ['caseId']);
    if (typeof caseId !== 'string' || !caseId || caseId.length > 200)
      throw Error('invalid-input');
    return {
      caseId,
      op: { context, signal: deps.cases.operationSignal() },
    };
  };
  const handlers: Record<
    string,
    (
      input: unknown,
      guard: () => void,
      context: ContextStamp,
    ) => Promise<unknown>
  > = {
    run: async (input, guard, context) => {
      const { caseId, op } = caseInput(input, context);
      await requireModel(guard);
      const result = await deps.cases.run(caseId, op);
      // A team case another Mac won is not this Mac's to run.
      if (result && 'status' in result) deps.queue.enqueue(caseId);
      return result;
    },
    dismiss: async (input, _guard, context) => {
      const { caseId, op } = caseInput(input, context);
      return await deps.cases.dismiss(caseId, op);
    },
    resume: async (input, guard, context) => {
      const { caseId, op } = caseInput(input, context);
      await requireModel(guard);
      await deps.queue.resume(caseId, op);
      return { status: 'queued' as const };
    },
    // The renderer names a case, never a URL.
    'open-source': async (input, guard, context) => {
      const { caseId, op } = caseInput(input, context);
      const key = deps.cases.requestKey(caseId, op);
      const ref = parseRequestKey(key);
      const url =
        ref?.kind === 'gmail' || ref?.kind === 'outlook'
          ? await deps.connections.mailLink(
              ref.kind,
              ref.mailbox,
              ref.messageId,
              op.signal,
            )
          : sourceUrl(key);
      if (!url) throw Error('invalid-input');
      guard();
      op.signal.throwIfAborted();
      await deps.openExternal(url);
    },
    // Ships to everyone, with or without Auto run (T13).
    insights: async (input, _guard, context) => {
      const { from, to } = plain(input, ['from', 'to']);
      if (!timestamp(from) || !timestamp(to)) throw Error('invalid-input');
      const span = Date.parse(to) - Date.parse(from);
      if (span < 0 || span > MAX_RANGE) throw Error('invalid-input');
      if (context.context.kind === 'team')
        return await deps.teamInsights(context, from, to).catch(() => {
          throw Error('insights-unavailable');
        });
      const op = { context, signal: deps.cases.operationSignal() };
      const events = await deps.cases.insightEvents(op);
      // Cases handed off in the period; a dismissed case is left out.
      // ponytail: a case keeps only its latest hand-off, so one handed off
      // twice counts once, with its latest decision.
      const dismissed = new Set(
        events.filter((e) => e.kind === 'dismissed').map((e) => e.caseId),
      );
      const start = Date.parse(from),
        end = Date.parse(to);
      const handedOff = new Set(
        events
          .filter(
            (e) =>
              e.kind === 'handed_off' &&
              !dismissed.has(e.caseId) &&
              Date.parse(e.at) >= start &&
              Date.parse(e.at) < end,
          )
          .map((e) => e.caseId),
      );
      return {
        ...insights(events, from, to),
        decisions: decisionStats(
          deps.cases.insightHandoffs([...handedOff], op),
        ),
      };
    },
    get: () => snapshot(),
    save: async (input) => {
      const next = plain(input, ['model', 'sources', 'version']);
      const before = settings.get().sources.map(sourceKey);
      const kept = new Set(
        (await settings.save(next, next.version as number)).sources.map(
          sourceKey,
        ),
      );
      const removed = before.filter((key) => !kept.has(key));
      if (removed.length) await deps.forget(removed);
      return snapshot();
    },
    'source-options': async (input, guard) => {
      const { kind } = plain(input, ['kind']);
      if (
        kind !== 'zendesk-view' &&
        kind !== 'slack-channel' &&
        kind !== 'gmail-label' &&
        kind !== 'outlook-folder'
      )
        throw Error('invalid-input');
      // A person's click, so a cancel stops it; Slack ends with IDs instead.
      const cancel = deps.cases.operationSignal();
      const options =
        kind === 'zendesk-view'
          ? await zendeskOptions(
              AbortSignal.any([cancel, AbortSignal.timeout(30000)]),
            )
          : kind === 'slack-channel'
            ? await slackOptions(cancel)
            : await mailOptions(kind, cancel);
      guard();
      return options;
    },
  };
  return handlers;
}

export function registerAutoRunIpc(
  ipc: Pick<IpcMain, 'handle'>,
  getWindow: () => BrowserWindow | undefined,
  location: string,
  options:
    | Deps
    | {
        accounts: Deps['accounts'];
        workspace: (context: ContextStamp) => Deps;
      },
) {
  const { accounts } = options;
  for (const name of [
    'run',
    'dismiss',
    'resume',
    'open-source',
    'insights',
    'get',
    'save',
    'source-options',
  ])
    ipc.handle(`auto-run:${name}`, async (event, request: unknown) => {
      if (!isTrustedSender(event, getWindow()?.webContents, location))
        return { ok: false, error: 'This window cannot access Auto run.' };
      try {
        const envelope = plain(request, ['context', 'input']);
        const guard = () => {
          try {
            accounts.assertCurrentContext(envelope.context as ContextStamp);
          } catch {
            throw Error('context');
          }
        };
        guard();
        const context = envelope.context as ContextStamp;
        const deps =
          'workspace' in options ? options.workspace(context) : options;
        if (
          name !== 'get' &&
          name !== 'insights' &&
          name !== 'open-source' &&
          !deps.available()
        )
          throw Error('unavailable');
        const value = await handlersFor(deps)[name](
          envelope.input,
          guard,
          context,
        );
        guard();
        return { ok: true, value };
      } catch (error) {
        return failure(error, name);
      }
    });
}
