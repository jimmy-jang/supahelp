import { useCallback, useEffect, useRef, useState } from 'react';
import {
  sourceKey,
  type AutoRunSettings,
  type AutoRunSnapshot,
} from '../../../contracts/auto-run';
import type { ModelsSettings } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { PageSkeleton, SkeletonLine } from '../../components/PageSkeleton';
import { useAccount } from '../accounts/AccountProvider';
import {
  cardClass,
  limitLine,
  SourceBrowser,
  SourcePicker,
  type Link,
  type LinkStatus,
} from './AutoRunSources';
import {
  MAX_SOURCES,
  namesLine,
  saveSettings,
  SOURCE_TOOLS,
  sourceName,
  sourcesHeading,
  toolOf,
  units,
  type SourceKind,
} from './autoRunModel';
import { ModelPicker } from './Models';
import type { OpenSettingsPage, SourceSetup } from './pages';
import { Card, Group, PageHeader, Pill, Row, ToolTile } from './parts';
import { useConnections } from './useConnections';
import { reconnectZendesk, useZendesk } from './useZendesk';

type View =
  | { page: 'home' }
  | { page: 'browse' }
  | { page: 'tool'; kind: SourceKind; from: 'home' | 'browse' };

const linkStatus = (state?: string): LinkStatus =>
  state === 'connected'
    ? 'connected'
    : state === 'error'
      ? 'reconnect'
      : state === 'connecting'
        ? 'connecting'
        : 'off';

const lockClass = 'm-0 flex items-center gap-2 text-meta text-ink-2';

function AutoRunSkeleton({ team }: { team: boolean }) {
  return (
    <PageSkeleton label="Loading Autopilot settings…">
      <div className="flex flex-col gap-[22px]">
        <Group label="Default model">
          <Card>
            <Row
              title={<SkeletonLine className="my-1.5 h-2 w-28 max-w-full" />}
              description={
                <SkeletonLine className="mt-2 h-2 w-52 max-w-full" />
              }
            >
              <SkeletonLine className="h-7 w-24" />
            </Row>
          </Card>
        </Group>
        <Group label={sourcesHeading(team)}>
          <div className="grid grid-cols-2 gap-2">
            {['w-16', 'w-20'].map((width) => (
              <div key={width} className={cardClass}>
                <SkeletonLine className="size-8 shrink-0" />
                <div className="flex min-w-0 flex-1 flex-col gap-2 py-1">
                  <SkeletonLine className={`h-2 max-w-full ${width}`} />
                  <SkeletonLine className="h-2 w-24 max-w-full" />
                </div>
              </div>
            ))}
          </div>
        </Group>
      </div>
    </PageSkeleton>
  );
}

// Settings › Autopilot (docs/mockups/auto-run-sources-v2.html). In a team only
// owners and admins change it; the server enforces that and members read it.
// Add source and a tool's page are views of this page, like a Connections
// detail.
export function AutoRun({
  onPage,
  sourceSetup,
}: {
  onPage: OpenSettingsPage;
  sourceSetup?: SourceSetup;
}) {
  const { snapshot: account, isCurrent } = useAccount();
  const personalFlag = account.view?.featureFlags?.['release.auto-run'];
  const team = account.context.context.kind === 'team';
  const zendesk = useZendesk().snapshot;
  const connectionsSnapshot = useConnections().snapshot;
  const [state, setState] = useState<AutoRunSnapshot>();
  const [models, setModels] = useState<ModelsSettings>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View>(() =>
    sourceSetup
      ? { page: 'tool', kind: sourceSetup, from: 'browse' }
      : { page: sourceSetup === null ? 'browse' : 'home' },
  );
  const pending = useRef(false);

  const load = useCallback(async () => {
    const context = account.context;
    try {
      const reply = await window.supahelp.getAutoRun();
      if (!isCurrent(context)) return;
      if (reply.ok) setState(reply.value);
      else setError(reply.error);
    } catch {
      setError('Autopilot settings could not load. Try again.');
    }
  }, [account.context.generation, isCurrent, personalFlag]);

  // A team's settings or role changed on the server.
  useEffect(() => window.supahelp.onAutoRunChanged(() => void load()), [load]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void window.supahelp
      .getModelsSettings()
      .then((reply) => {
        if (!reply.ok) setError(reply.error);
        else if (isCurrent(reply.value.context)) setModels(reply.value);
      })
      .catch(() => setError('Models could not be checked. Try again.'));
  }, [account.context.generation]);

  // One save at a time: a second one would carry the same version.
  const save = async (
    change: Partial<Pick<AutoRunSettings, 'model' | 'sources'>>,
  ) => {
    if (!state || pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError('');
    const context = account.context;
    try {
      const reply = await saveSettings(window.supahelp, state.settings, change);
      if (!isCurrent(context)) return false;
      if (reply.ok) {
        setState(reply.value);
        return true;
      }
      setError(reply.error);
      // Whatever failed, the stored version may have moved.
      await load();
    } catch {
      setError('Autopilot settings could not be saved. Try again.');
      await load();
    } finally {
      pending.current = false;
      setBusy(false);
    }
    return false;
  };

  if (state && !state.available) return null;
  const readOnly = !!state && !state.canEdit;
  const notice = error && (
    <p role="alert" className="m-0 text-bad">
      {error}
    </p>
  );
  const linkOf = (kind: SourceKind): Link => {
    if (kind === 'zendesk-view')
      return {
        status: linkStatus(zendesk?.state),
        account: zendesk?.site?.replace(/^https?:\/\//, ''),
      };
    const connection = connectionsSnapshot?.connections.find(
      (c) => c.id === toolOf(kind).id,
    );
    return {
      status: linkStatus(connection?.state),
      account: connection?.account,
    };
  };
  const home = () => setView({ page: 'home' });
  const addConnection = (kind: SourceKind) => onPage('add-connection', kind);

  if (state && !readOnly && view.page === 'browse')
    return (
      <SourceBrowser
        settings={state.settings}
        linkOf={linkOf}
        notice={notice}
        onBack={home}
        onTool={(kind) => setView({ page: 'tool', kind, from: 'browse' })}
        onAddConnection={addConnection}
      />
    );
  if (state && !readOnly && view.page === 'tool')
    return (
      <SourcePicker
        key={view.kind}
        kind={view.kind}
        team={team}
        settings={state.settings}
        skipped={(source) => state.skipped[sourceKey(source)] ?? 0}
        link={linkOf(view.kind)}
        busy={busy}
        notice={notice}
        backLabel={view.from === 'home' ? 'Autopilot' : 'Add source'}
        onBack={() =>
          setView(view.from === 'home' ? { page: 'home' } : { page: 'browse' })
        }
        onDone={home}
        onSave={(sources) => save({ sources })}
        onAddConnection={() => addConnection(view.kind)}
        onReconnect={async () => {
          const { error, message } = await reconnectZendesk();
          return error ?? message;
        }}
      />
    );

  const sources = state?.settings.sources ?? [];
  const mine = SOURCE_TOOLS.flatMap((tool) => {
    const list = sources.filter((s) => s.kind === tool.kind);
    return list.length ? [{ tool, kind: tool.kind!, list }] : [];
  });

  return (
    <>
      <PageHeader
        title="Autopilot"
        description="New requests from the sources below appear in Cases. When someone clicks Run, Supahelp investigates in the background on their Mac and hands the case back with what it found. It doesn't reply to customers or change anything in other tools."
      />
      {notice}
      {!state && !error && <AutoRunSkeleton team={team} />}
      {state && (
        <>
          <Group label="Default model">
            <Card>
              <Row
                title="Model for Autopilot"
                description={
                  team
                    ? "Each run uses the sign-in of the person who clicked Run, on their Mac. A Claude or ChatGPT subscription works; runs count against that plan's limits and its provider's terms."
                    : "Runs on this Mac use the person's own sign-in from Settings → Models. Any sign-in works, including a Claude or ChatGPT subscription. Subscription runs count against that plan's limits and are subject to the provider's terms."
                }
              >
                <ModelPicker
                  label="Model for Autopilot"
                  catalog={models}
                  value={state.settings.model}
                  disabled={readOnly || busy || !models}
                  onChange={(model) => void save({ model })}
                />
              </Row>
              {readOnly && (
                <p className={`${lockClass} px-3.5 py-2.5`}>
                  <Icon name="lock" size={14} />
                  Only owners and admins can change the default model.
                </p>
              )}
            </Card>
          </Group>
          <section className="flex flex-col gap-2">
            <h2 className="m-0 flex items-center gap-1.5 px-0.5 text-meta font-normal text-ink-3">
              <span className="font-medium text-ink-2">
                {sourcesHeading(team)}
              </span>
              <span className="flex-1 text-[11px]">{mine.length}</span>
              {!readOnly && (
                <Button
                  kind="secondary"
                  disabled={busy}
                  onClick={() => setView({ page: 'browse' })}
                >
                  <Icon name="plus" size={14} />
                  Add source
                </Button>
              )}
            </h2>
            <p className="m-0 px-0.5 text-meta text-ink-2">
              Each new ticket in a view, or each new top-level message in a
              channel, becomes a New case. Nothing runs until someone clicks
              Run.
            </p>
            {sources.length >= MAX_SOURCES && (
              <p className="m-0 px-0.5 text-meta text-ink-2">{limitLine}</p>
            )}
            {mine.length ? (
              <div className="grid grid-cols-2 gap-2">
                {mine.map(({ tool, kind, list }) => {
                  const link = linkOf(kind);
                  const skipped = list.reduce(
                    (sum, s) => sum + (state.skipped[sourceKey(s)] ?? 0),
                    0,
                  );
                  // A tool's page only adds and removes: closed to members.
                  const Source = readOnly ? 'div' : 'button';
                  return (
                    <Source
                      key={tool.id}
                      {...(!readOnly && {
                        type: 'button' as const,
                        onClick: () =>
                          setView({ page: 'tool', kind, from: 'home' }),
                      })}
                      className={cardClass}
                    >
                      <ToolTile
                        id={tool.id}
                        abbr={tool.abbr}
                        needsYou={link.status === 'reconnect'}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{tool.name}</span>
                        <span className="line-clamp-2 text-meta text-ink-2">
                          {namesLine(list.map(sourceName))}
                        </span>
                        <span className="block text-[11.5px] text-ink-3">
                          {[
                            link.status === 'connected'
                              ? link.account
                              : link.status === 'reconnect'
                                ? 'Needs reconnecting'
                                : 'Not connected',
                            skipped > 0 && `${skipped} skipped while offline`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                      <Pill tone="ok">{units(list.length, tool.unit!)}</Pill>
                    </Source>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-card bg-sunk p-7 text-center text-ink-2">
                {readOnly
                  ? 'No sources yet.'
                  : 'No sources yet. Add one to bring requests into Cases.'}
              </div>
            )}
            {readOnly && (
              <p className={`${lockClass} px-0.5`}>
                <Icon name="lock" size={14} />
                Only owners and admins can add or remove sources.
              </p>
            )}
          </section>
        </>
      )}
    </>
  );
}
