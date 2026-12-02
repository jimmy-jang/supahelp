import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  sourceKey,
  type AutoRunSettings,
  type AutoRunSource,
  type SourceOption,
} from '../../../contracts/auto-run';
import type { Reply } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import {
  filterRows,
  MAX_SOURCES,
  optionError,
  SOURCE_GROUPS,
  SOURCE_TOOLS,
  sourceRows,
  toolOf,
  units,
  type SourceKind,
  type SourceTool,
} from './autoRunModel';
import { PageHeader, Pill, Tag, ToolTile } from './parts';

// Settings › Auto run › Add source and a tool's page
// (docs/mockups/auto-run-sources-v2.html), shaped like Settings › Connections.

export type LinkStatus = 'connected' | 'reconnect' | 'connecting' | 'off';
export type Link = { status: LinkStatus; account?: string };

const searchClass =
  'flex h-[34px] items-center gap-2 rounded-item bg-field px-2.5 text-ink-3';
const inputClass =
  'min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-ink-3';
const chipClass = (on: boolean) =>
  `rounded-chip px-2.5 py-0.5 text-meta outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-busy ${on ? 'bg-ink text-on-ink' : 'bg-sunk text-ink-2 hover:text-ink'}`;
export const cardClass =
  'flex items-start gap-3 rounded-card bg-sunk p-3 text-left outline-none enabled:hover:ring-1 enabled:hover:ring-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-busy disabled:cursor-not-allowed disabled:text-ink-3';
const linkClass = 'text-ink underline';

// Back link that takes focus and scrolls the page up when a page opens.
export function BackLink({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    back.current?.closest('[data-settings-scroll]')?.scrollTo({ top: 0 });
    back.current?.focus({ preventScroll: true });
  }, []);
  return (
    <button
      ref={back}
      type="button"
      onClick={onClick}
      className="-mb-2 inline-flex items-center gap-1 self-start rounded-chip text-ink-2 outline-none hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-busy"
    >
      <Icon name="back" size={14} />
      {label}
    </button>
  );
}

export const limitLine = `Up to ${MAX_SOURCES} sources in total. Remove one to add another.`;

export function SourceBrowser({
  team,
  settings,
  linkOf,
  notice,
  onBack,
  onTool,
  onConnections,
}: {
  team: boolean;
  settings: AutoRunSettings;
  linkOf: (kind: SourceKind) => Link;
  notice: ReactNode;
  onBack: () => void;
  onTool: (kind: SourceKind) => void;
  onConnections: () => void;
}) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('all');
  const q = query.trim().toLowerCase();
  const groups = SOURCE_GROUPS.filter((group) => !team || group.id !== 'email');
  const found = SOURCE_TOOLS.filter(
    (tool) =>
      (!team || tool.group !== 'email') &&
      (group === 'all' || tool.group === group) &&
      `${tool.name} ${tool.summary}`.toLowerCase().includes(q),
  );
  const connected = (tool: SourceTool) =>
    !!tool.kind && linkOf(tool.kind).status === 'connected';
  const sections = [
    { id: 'connected', title: 'Connected', tools: found.filter(connected) },
    ...groups.map((g) => ({
      ...g,
      tools: found.filter((tool) => tool.group === g.id && !connected(tool)),
    })),
  ].filter((s) => s.tools.length);
  const count = (kind: SourceKind) =>
    settings.sources.filter((s) => s.kind === kind).length;

  return (
    <>
      <BackLink label="Auto run" onClick={onBack} />
      <PageHeader
        title="Add source"
        description="Pick a tool, then choose what to watch. Sources use the connections in Settings → Connections."
        action={
          <Button kind="secondary" onClick={onBack}>
            Done
          </Button>
        }
      />
      {notice}
      {settings.sources.length >= MAX_SOURCES && (
        <p className="m-0 text-meta text-ink-2">{limitLine}</p>
      )}
      <div className="flex flex-col gap-3">
        <label className={searchClass}>
          <Icon name="search" size={15} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tools, like “tickets”"
            aria-label="Search sources"
            className={inputClass}
          />
        </label>
        <div
          role="group"
          aria-label="Show one group"
          className="flex flex-wrap gap-1.5"
        >
          {[{ id: 'all', title: 'All' }, ...groups].map((g) => (
            <button
              key={g.id}
              type="button"
              aria-pressed={group === g.id}
              onClick={() => setGroup(g.id)}
              className={chipClass(group === g.id)}
            >
              {g.title}
            </button>
          ))}
        </div>
      </div>
      {sections.map((s) => (
        <section key={s.id} className="flex flex-col gap-2">
          <h2 className="m-0 flex items-baseline gap-1.5 px-0.5 text-meta font-normal text-ink-3">
            <span className="font-medium text-ink-2">{s.title}</span>
            <span className="text-[11px]">{s.tools.length}</span>
          </h2>
          <div className="grid grid-cols-2 gap-2">
            {s.tools.map((tool) => {
              const link = tool.kind && linkOf(tool.kind);
              const added = tool.kind ? count(tool.kind) : 0;
              const ready = link?.status === 'connected';
              return (
                <button
                  key={tool.id}
                  type="button"
                  disabled={!tool.kind}
                  onClick={() => (ready ? onTool(tool.kind!) : onConnections())}
                  className={cardClass}
                >
                  <span
                    className={!tool.kind ? 'opacity-50 grayscale' : undefined}
                  >
                    <ToolTile
                      id={tool.id}
                      abbr={tool.abbr}
                      needsYou={link?.status === 'reconnect'}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{tool.name}</span>
                    <span className="line-clamp-2 text-meta text-ink-2">
                      {tool.summary}
                    </span>
                    <span className="block text-[11.5px] text-ink-3">
                      {!link
                        ? 'Not supported yet'
                        : ready
                          ? `Connected${link.account ? ` · ${link.account}` : ''}`
                          : link.status === 'reconnect'
                            ? 'Needs reconnecting · Open Connections'
                            : link.status === 'connecting'
                              ? 'Connecting… · Open Connections'
                              : 'Not connected · Open Connections'}
                    </span>
                  </span>
                  {!link ? (
                    <Tag>Soon</Tag>
                  ) : added ? (
                    <Pill tone="ok">{added} added</Pill>
                  ) : ready ? (
                    <span className="grid size-[26px] flex-none place-items-center rounded-[7px] bg-surface text-ink-2 shadow-1">
                      <Icon name="plus" size={14} />
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>
      ))}
      {!sections.length && (
        <div className="rounded-card bg-sunk p-7 text-center text-ink-2">
          No tool matches “{query.trim()}”. Try another name or group.
        </div>
      )}
    </>
  );
}

const EMPTY: Record<SourceKind, string> = {
  'zendesk-view': 'Zendesk lists no active views.',
  'slack-channel': 'The Slack connection has no allowed channels.',
  'gmail-label': 'Gmail lists no available labels.',
  'outlook-folder': 'Outlook lists no available folders.',
};

export function SourcePicker({
  kind,
  team,
  settings,
  skipped,
  link,
  busy,
  notice,
  backLabel,
  onBack,
  onDone,
  onSave,
  onConnections,
  onReconnect,
}: {
  kind: SourceKind;
  team: boolean;
  settings: AutoRunSettings;
  skipped: (source: AutoRunSource) => number;
  link: Link;
  busy: boolean;
  notice: ReactNode;
  backLabel: string;
  onBack: () => void;
  onDone: () => void;
  // Resolves true when the settings were saved.
  onSave: (sources: AutoRunSource[]) => Promise<boolean>;
  onConnections: () => void;
  // A new Zendesk sign-in with the same site and access: an error line, or
  // undefined once connected.
  onReconnect: () => Promise<string | undefined>;
}) {
  const tool = toolOf(kind);
  const unit = tool.unit!;
  const email = kind === 'gmail-label' || kind === 'outlook-folder';
  const [reply, setReply] = useState<Reply<SourceOption[]>>();
  const [query, setQuery] = useState('');
  const [only, setOnly] = useState<'all' | 'added'>('all');
  // Keys, so a selection survives searching and filtering.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Bumped after a reconnect to list again.
  const [listing, setListing] = useState(0);
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string>();

  useEffect(() => {
    let active = true;
    void window.supahelp
      .getAutoRunSourceOptions(kind)
      .then((next) => {
        if (active) setReply(next);
      })
      .catch(() => {
        if (active)
          setReply({
            ok: false,
            error: 'Sources could not be listed. Try again.',
          });
      });
    return () => {
      active = false;
    };
  }, [kind, listing]);
  const reconnect = async () => {
    setSigningIn(true);
    setSignInError(undefined);
    const failed = await onReconnect();
    setSigningIn(false);
    if (failed) setSignInError(failed);
    else {
      setReply(undefined);
      setListing((n) => n + 1);
    }
  };

  const rows = sourceRows(reply?.ok ? reply.value : [], settings, kind);
  const added = rows.filter((row) => row.added).length;
  const shown = filterRows(rows, query, only);
  // Rows saved meanwhile are no longer selectable.
  const picked = rows.filter((row) => !row.added && selected.has(row.key));
  const n = picked.length;
  const full = settings.sources.length + n >= MAX_SOURCES;
  const toggle = (key: string) =>
    setSelected((keys) => {
      const next = new Set(keys);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const error = reply && !reply.ok ? reply.error : undefined;

  return (
    <>
      <BackLink label={backLabel} onClick={onBack} />
      <div className="flex items-center gap-3.5 border-b border-line pb-[22px]">
        <ToolTile
          id={tool.id}
          abbr={tool.abbr}
          large
          needsYou={link.status === 'reconnect'}
        />
        <div className="min-w-0 flex-1">
          <h1 className="m-0 text-heading font-semibold tracking-[-0.01em]">
            {tool.name}
          </h1>
          <p className="mt-0.5 mb-0 text-ink-2">
            {[
              link.status === 'connected'
                ? link.account
                : `${tool.name} is not connected`,
              `${units(added, unit)} added`,
              reply?.ok && `${reply.value.length} available`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      </div>
      {email && (
        <p className="m-0 text-ink-2">
          New incoming email creates a case while Supahelp is running. Running
          the case shares its saved content with your selected AI provider.
        </p>
      )}
      {!reply && (
        <p role="status" className="m-0 text-ink-2">
          Loading {unit}s…
        </p>
      )}
      {error && (
        <p role="alert" className="m-0 text-ink-2">
          {optionError(error, team)}{' '}
          {error === 'zendesk-reconnect' ? (
            <Button
              kind="secondary"
              disabled={signingIn}
              onClick={() => void reconnect()}
            >
              {signingIn
                ? 'Finish sign-in in the browser…'
                : 'Reconnect Zendesk'}
            </Button>
          ) : (
            !error.startsWith('zendesk-views-') && (
              <button
                type="button"
                onClick={onConnections}
                className={linkClass}
              >
                Open Connections
              </button>
            )
          )}
        </p>
      )}
      {signInError && (
        <p role="alert" className="m-0 text-bad">
          {signInError}
        </p>
      )}
      {reply?.ok && !reply.value.length && (
        <p className="m-0 text-ink-2">{EMPTY[kind]}</p>
      )}
      {rows.length > 0 && (
        <>
          <div className="flex flex-col gap-3">
            <label className={searchClass}>
              <Icon name="search" size={15} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${unit}s`}
                aria-label={`Search ${unit}s`}
                className={inputClass}
              />
            </label>
            <div
              role="group"
              aria-label={`Show ${unit}s`}
              className="flex flex-wrap gap-1.5"
            >
              <button
                type="button"
                aria-pressed={only === 'all'}
                onClick={() => setOnly('all')}
                className={chipClass(only === 'all')}
              >
                All {rows.length}
              </button>
              <button
                type="button"
                aria-pressed={only === 'added'}
                onClick={() => setOnly('added')}
                className={chipClass(only === 'added')}
              >
                Added {added}
              </button>
            </div>
          </div>
          {shown.length ? (
            <ul className="m-0 flex list-none flex-col rounded-card bg-sunk p-1">
              {shown.map((row) => {
                const missed = row.added ? skipped(row.source) : 0;
                const detail = [
                  kind !== 'zendesk-view' && row.detail,
                  missed > 0 && `${missed} skipped while offline`,
                ]
                  .filter(Boolean)
                  .join(' · ');
                const label = (
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{row.name}</span>
                    {detail && (
                      <span className="block text-meta text-ink-3">
                        {detail}
                      </span>
                    )}
                  </span>
                );
                return (
                  <li key={row.key}>
                    {row.added ? (
                      <div className="flex items-center gap-2.5 rounded-item px-2.5 py-1.5">
                        <input
                          type="checkbox"
                          className="accent-ink"
                          checked
                          disabled
                          aria-label={`${row.name} added`}
                        />
                        {label}
                        <Button
                          kind="secondary"
                          aria-label={`Remove ${row.name}`}
                          disabled={busy}
                          onClick={() =>
                            void onSave(
                              settings.sources.filter(
                                (s) => sourceKey(s) !== row.key,
                              ),
                            )
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    ) : (
                      <label className="flex items-center gap-2.5 rounded-item px-2.5 py-1.5 hover:bg-hover">
                        <input
                          type="checkbox"
                          className="accent-ink"
                          checked={selected.has(row.key)}
                          disabled={!selected.has(row.key) && full}
                          onChange={() => toggle(row.key)}
                        />
                        {label}
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="rounded-card bg-sunk p-7 text-center text-ink-2">
              Nothing matches.
            </div>
          )}
        </>
      )}
      <div className="sticky bottom-0 -mb-12 flex flex-wrap items-center gap-2 border-t border-line bg-surface pt-3 pb-4">
        {/* Save errors sit here, in view however long the list is. */}
        {notice && <div className="basis-full">{notice}</div>}
        {full && (
          <p role="status" className="m-0 basis-full text-meta text-ink-2">
            {limitLine}
          </p>
        )}
        <span className="flex-1 text-meta text-ink-3">
          {n ? `${n} selected` : `Showing ${shown.length}`}
        </span>
        <Button kind="secondary" onClick={onBack}>
          Cancel
        </Button>
        <Button
          disabled={!n || busy}
          onClick={() =>
            void onSave([
              ...settings.sources,
              ...picked.map((row) => row.source),
            ]).then((saved) => {
              if (saved) onDone();
            })
          }
        >
          {n ? `Add ${units(n, unit)}` : 'Add'}
        </Button>
      </div>
    </>
  );
}
