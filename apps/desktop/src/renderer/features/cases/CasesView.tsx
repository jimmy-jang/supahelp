import { localName } from '../accounts/snapshots';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { sourceKey, type AutoRunSnapshot } from '../../../contracts/auto-run';
import type { CaseRecord } from '../../../contracts/cases';
import type { Conversation } from '../../../contracts/chat';
import { ConnectionLogo } from '../../components/ConnectionLogo';
import { Icon, IconButton } from '../../components/Icon';
import { Popover, menuRow } from '../../components/Popover';
import { hasCommandKey, shortcutLabel } from '../../components/shortcuts';
import { useItemActions } from '../../layout/Sidebar';
import { useAccount } from '../accounts/AccountProvider';
import { stepLabel } from '../chat/step-label';
import { sourceName as watchedName, toolOf } from '../settings/autoRunModel';
import { CaseRow } from './CaseRow';
import {
  FILTER_LABELS,
  countCases,
  emptyCasesText,
  groupCases,
  type CaseFilter,
} from './casesModel';
import { filterCases, type OwnerFilter } from './filterCases';
import type { Case } from './types';

// `auto-run:get`, read again whenever `refresh` changes. Undefined until it answers.
export function useAutoRun(refresh: unknown) {
  const { snapshot, isCurrent } = useAccount();
  const [state, setState] = useState<AutoRunSnapshot>();
  // Bumped when main says availability or a team's settings changed.
  const [changed, setChanged] = useState(0);
  useEffect(
    () => window.supahelp.onAutoRunChanged(() => setChanged((n) => n + 1)),
    [],
  );
  useEffect(() => {
    const context = snapshot.context;
    let active = true;
    void window.supahelp
      .getAutoRun()
      .then((r) => {
        if (active && isCurrent(context)) setState(r.ok ? r.value : undefined);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [snapshot.context.generation, refresh, changed]);
  return state;
}

// Run, Dismiss and Resume, for the Cases rows and the case chat cards. `act`
// resolves true when main accepted.
export function useRunActions() {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState('');
  const act = async (id: string, action: 'run' | 'dismiss' | 'resume') => {
    if (busy.has(id)) return false;
    setBusy((b) => new Set(b).add(id));
    setError('');
    try {
      const r = await (action === 'run'
        ? window.supahelp.runAutoRunCase(id)
        : action === 'dismiss'
          ? window.supahelp.dismissAutoRunCase(id)
          : window.supahelp.resumeAutoRunCase(id));
      if (!r.ok) setError(r.error);
      return r.ok;
    } catch {
      setError(
        'That could not be confirmed. Check the case before trying again.',
      );
      return false;
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        next.delete(id);
        return next;
      });
    }
  };
  return { busy, error, act };
}

const item =
  'flex min-h-[30px] w-full items-center gap-2 rounded-item px-2 py-[5px] text-left';

// The Cases view's sidebar: status filters, then the Auto run sources.
export function CasesSidebar({
  records,
  filter,
  onFilter,
  onCollapse,
  notifications,
  sources,
}: {
  records: CaseRecord[];
  // Undefined while a case is open.
  filter?: CaseFilter;
  onFilter: (filter: CaseFilter) => void;
  onCollapse: () => void;
  notifications?: ReactNode;
  // Undefined when Auto run is not available.
  sources?: AutoRunSnapshot['settings']['sources'];
}) {
  const { snapshot } = useAccount();
  const scope = snapshot.context.context;
  const workspace =
    scope.kind === 'team'
      ? snapshot.view?.workspaces.find((w) => w.id === scope.workspaceId)?.name
      : 'Personal';
  const n = countCases(records);
  const attn: CaseFilter[] = ['handoff', 'resume'];
  return (
    <aside
      // Not "Case…": e2e smokes find the case panel by aria-label^="Case".
      aria-label="Filter by status"
      className="relative flex w-[248px] flex-none flex-col gap-px overflow-y-auto bg-sidebar px-2 pb-2.5"
    >
      <div className="drag flex h-[52px] flex-none items-center justify-end gap-0.5 px-0.5">
        {notifications}
        <IconButton
          name="panel"
          label={`Hide sidebar (${shortcutLabel('\\')})`}
          onClick={onCollapse}
        />
      </div>
      <div className="flex items-center justify-between px-2 pb-2">
        <h2 className="m-0 text-title font-semibold">Cases</h2>
        <span className="text-meta text-ink-3">{workspace}</span>
      </div>
      {(
        [
          'all',
          'new',
          'handoff',
          'running',
          'queued',
          'resume',
          'progress',
          'done',
        ] as const
      ).map((f) => (
        <button
          key={f}
          type="button"
          aria-current={filter === f ? 'page' : undefined}
          onClick={() => onFilter(f)}
          className={`${item} ${filter === f ? 'bg-surface shadow-1' : 'hover:bg-hover'}`}
        >
          {FILTER_LABELS[f]}
          <span
            className={`ml-auto text-meta ${attn.includes(f) && n[f] ? 'font-semibold text-attn' : 'text-ink-3'}`}
          >
            {n[f]}
          </span>
        </button>
      ))}
      {sources && (
        <>
          <h3 className="m-0 px-2 pt-3 pb-1 text-meta font-normal text-ink-3">
            Sources
          </h3>
          {[...new Set(sources.map((s) => s.kind))].map((kind) => {
            const tool = toolOf(kind);
            const watched = sources.filter((s) => s.kind === kind);
            return (
              <div key={kind} role="group" aria-label={tool.name}>
                <div className={item}>
                  <ConnectionLogo
                    id={tool.id}
                    className="size-3.5 rounded-[3px]"
                  />
                  {tool.name}
                  <span className="ml-auto text-meta text-ink-3">
                    {watched.length}
                  </span>
                </div>
                {watched.map((s) => (
                  <div
                    key={sourceKey(s)}
                    className="truncate py-0.5 pr-2 pl-[30px] text-meta text-ink-2"
                  >
                    {watchedName(s)}
                  </div>
                ))}
              </div>
            );
          })}
          {!sources.length && (
            <p className="m-0 px-2 text-meta text-ink-3">No sources yet.</p>
          )}
        </>
      )}
    </aside>
  );
}

// Search on the right of the content toolbar, then the owner filter.
export function CasesToolbar({
  query,
  onQuery,
  owner,
  onOwner,
}: {
  query: string;
  onQuery: (query: string) => void;
  owner: OwnerFilter;
  onOwner: (owner: OwnerFilter) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (hasCommandKey(e) && e.key === 'k') {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      <label className="no-drag flex h-[30px] w-[280px] min-w-0 items-center gap-2 rounded-item bg-field px-2.5 text-ink-3">
        <Icon name="search" size={14} />
        <input
          ref={input}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Search cases or customers"
          className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-ink-3"
        />
        <kbd className="font-sans text-[11px]">{shortcutLabel('K')}</kbd>
      </label>
      <Popover
        title="Filter cases"
        buttonClass={`no-drag grid size-[30px] place-items-center rounded-item hover:bg-hover hover:text-ink ${owner === 'All cases' ? 'text-ink-2' : 'bg-hover text-ink'}`}
        className="w-[190px]"
        area="bottom span-left"
        label={
          <>
            <Icon name="filter" />
            <span className="sr-only">Filter cases: {owner}</span>
          </>
        }
      >
        {(['All cases', 'Mine', 'Contributing'] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={owner === option}
            className={menuRow}
            onClick={() => onOwner(option)}
          >
            <span className="flex-1">{option}</span>
            {owner === option && <Icon name="check" size={14} />}
          </button>
        ))}
      </Popover>
    </>
  );
}

const HINTS: Partial<Record<string, string>> = {
  new: 'Run a request to investigate it in the background.',
  handoff: 'Investigation finished. Waiting for its owner.',
  resume: 'Stopped at the provider’s usage limit.',
};

// The case list (mockup `casesList`), grouped by status.
export function CasesView({
  records,
  cases,
  filter,
  query,
  owner,
  people,
  chats,
  draftCaseIds,
  autoRun,
  onOpenCase,
  onRenameItem,
  onRemoveItem,
}: {
  records: CaseRecord[];
  cases: Case[];
  filter: CaseFilter;
  query: string;
  owner: OwnerFilter;
  people?: readonly { id: string; name: string; email?: string }[];
  chats: Conversation[];
  draftCaseIds?: ReadonlySet<string>;
  autoRun: boolean;
  onOpenCase: (id: string) => void;
} & Parameters<typeof useItemActions>[0]) {
  const { snapshot: account } = useAccount();
  const itemActions = useItemActions({ onRenameItem, onRemoveItem });
  const { busy, error, act } = useRunActions();
  const personal = account.context.context.kind === 'personal';
  const personId = personal ? 'local' : account.context.accountId;
  // D16: never "You".
  const me = localName(account);
  const byId = new Map(cases.map((c) => [c.id, c]));
  // Owner filter and search (title, customer, ref, owner and contributor names).
  const allowed = new Set(
    filterCases(cases, owner, personId, query, people).map((c) => c.id),
  );
  const groups = groupCases(
    records.filter((r) => allowed.has(r.id)),
    filter,
    '',
  );
  const step = (r: CaseRecord) => {
    const chat = chats.find(
      (c) => r.chatIds.includes(c.id) && c.status !== 'idle' && c.step,
    );
    return chat?.step && stepLabel(chat.step).text;
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1080px] px-6 pb-20">
        {error && (
          <p role="alert" className="m-0 px-1 pb-2 text-meta text-bad">
            {error}
          </p>
        )}
        {groups.map((g, i) => (
          <section key={g.status} aria-label={g.label}>
            <h2
              className={`m-0 flex items-baseline gap-2 px-1 pb-1.5 text-meta font-normal text-ink-3 ${i ? 'pt-4' : 'pt-1'}`}
            >
              <b
                className={`font-semibold ${g.status === 'handoff' || g.status === 'resume' ? 'text-attn' : 'text-ink-2'}`}
              >
                {g.label}
              </b>
              <span>{g.cases.length}</span>
              {(autoRun || g.status !== 'new') && HINTS[g.status] && (
                <span>· {HINTS[g.status]}</span>
              )}
            </h2>
            <div className="flex flex-col divide-y divide-line overflow-hidden rounded-card bg-surface shadow-1">
              {g.cases.map((r) => {
                const kase = byId.get(r.id);
                return (
                  <CaseRow
                    key={r.id}
                    record={r}
                    kase={kase}
                    owner={
                      r.ownerId === 'local'
                        ? me
                        : (kase?.doc.ownerName ?? 'Teammate')
                    }
                    step={step(r)}
                    draft={draftCaseIds?.has(r.id)}
                    actions={itemActions('case', r.id)}
                    busy={busy.has(r.id)}
                    onOpen={() => onOpenCase(r.id)}
                    onAct={
                      autoRun ? (action) => void act(r.id, action) : undefined
                    }
                  />
                );
              })}
            </div>
          </section>
        ))}
        {!groups.length && (
          <p className="m-0 p-10 text-center text-ink-3">
            {emptyCasesText(
              filter,
              !!query.trim() || owner !== 'All cases',
              !!records.length,
            )}
          </p>
        )}
      </div>
    </div>
  );
}
