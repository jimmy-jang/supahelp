import { localName } from '../accounts/snapshots';
import { useEffect, useRef, useState } from 'react';
import { sourceKey, type AutoRunSnapshot } from '../../../contracts/auto-run';
import type { CaseRecord } from '../../../contracts/cases';
import type { Conversation } from '../../../contracts/chat';
import { ConnectionLogo } from '../../components/ConnectionLogo';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { Popover, menuRow } from '../../components/Popover';
import { hasCommandKey, shortcutLabel } from '../../components/shortcuts';
import { SidebarToggle, useItemActions } from '../../layout/Sidebar';
import { useAccount } from '../accounts/AccountProvider';
import { stepLabel } from '../chat/step-label';
import { sourceName as watchedName, toolOf } from '../settings/autoRunModel';
import { CaseRow } from './CaseRow';
import {
  claimControls,
  countCases,
  emptyCasesText,
  filterLabel,
  groupCases,
  runLine,
  type CaseFilter,
} from './casesModel';
import { filterCases, type OwnerFilter } from './filterCases';
import type { Case } from './types';

// `auto-run:get`, read again whenever `refresh` changes. Undefined until it
// answers for the current account context.
export function useAutoRun(refresh: unknown, watchModel = false) {
  const { snapshot, isCurrent } = useAccount();
  const personalFlag = snapshot.view?.featureFlags?.['release.auto-run'];
  const [state, setState] = useState<{
    generation: number;
    refresh: unknown;
    value?: AutoRunSnapshot;
  }>();
  // Bumped when main says availability or a team's settings changed.
  const [changed, setChanged] = useState(0);
  useEffect(
    () => window.supahelp.onAutoRunChanged(() => setChanged((n) => n + 1)),
    [],
  );
  useEffect(() => {
    const context = snapshot.context;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const reply = await window.supahelp.getAutoRun();
        if (!active || !isCurrent(context)) return;
        const value = reply.ok ? reply.value : undefined;
        setState({ generation: context.generation, refresh, value });
        // Browser sign-in can finish after the person has returned to a case.
        if (watchModel && value?.available && !value.modelReady)
          retry = setTimeout(() => void load(), 4_000);
      } catch {
        // Navigation or the next change notification can retry.
      }
    };
    const focus = () => setChanged((n) => n + 1);
    if (watchModel) window.addEventListener('focus', focus);
    void load();
    return () => {
      active = false;
      clearTimeout(retry);
      if (watchModel) window.removeEventListener('focus', focus);
    };
  }, [snapshot.context.generation, personalFlag, refresh, changed, watchModel]);
  // Another workspace's answer never stands in for this one's.
  return state?.generation === snapshot.context.generation &&
    state.refresh === refresh
    ? state.value
    : undefined;
}

// Run, Dismiss and Resume, for the Cases rows and the case chat cards. `act`
// resolves true when main accepted. In a team another person may have claimed
// the case first: `onTaken` names them and `act` resolves false.
export function useRunActions(
  onTaken?: (caseId: string, name: string) => void,
) {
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
      if (!r.ok) {
        setError(r.error);
        return false;
      }
      const takenBy = (r.value as { takenBy?: string } | undefined)?.takenBy;
      if (takenBy) onTaken?.(id, takenBy);
      return !takenBy;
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

// The Cases view's sidebar: status filters, then the Autopilot sources.
export function CasesSidebar({
  records,
  onCollapse,
  filter,
  onFilter,
  sources,
}: {
  records: CaseRecord[];
  onCollapse: () => void;
  // Undefined while a case is open.
  filter?: CaseFilter;
  onFilter: (filter: CaseFilter) => void;
  // Undefined when Autopilot is not available.
  sources?: AutoRunSnapshot['settings']['sources'];
}) {
  const { snapshot } = useAccount();
  const scope = snapshot.context.context;
  const team = scope.kind === 'team';
  const n = countCases(
    records,
    team ? (snapshot.context.accountId ?? undefined) : undefined,
  );
  const attn: CaseFilter[] = ['handoff', 'resume'];
  return (
    <aside
      // Not "Case…": e2e smokes find the case panel by aria-label^="Case".
      aria-label="Filter by status"
      className="relative flex w-[248px] flex-none flex-col gap-px overflow-y-auto bg-sidebar px-2 pt-3 pb-2.5"
    >
      <div className="flex items-center gap-2 pb-2 pl-2">
        <h2 className="m-0 mr-auto text-title font-semibold">Cases</h2>
        <SidebarToggle expanded onClick={onCollapse} />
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
          ...(team ? (['mine'] as const) : []),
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
          {filterLabel(f, snapshot.view?.account.name)}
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

export function CasesToolbar({
  query,
  onQuery,
  owner,
  onOwner,
  onCreateCase,
  creatingCase,
}: {
  query: string;
  onQuery: (query: string) => void;
  owner: OwnerFilter;
  onOwner: (owner: OwnerFilter) => void;
  onCreateCase?: () => void;
  creatingCase: boolean;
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
      <div className="no-drag ml-2 flex h-8 w-[318px] min-w-0 items-center rounded-item border border-line bg-surface focus-within:border-busy">
        <label className="flex h-full min-w-0 flex-1 items-center gap-2 px-2.5 text-ink-2">
          <Icon name="search" size={14} />
          <input
            ref={input}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            aria-label="Search cases or customers"
            placeholder="Search cases or customers"
            className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-ink-2"
          />
          <kbd className="font-sans text-[11px]" aria-hidden="true">
            {shortcutLabel('K')}
          </kbd>
        </label>
        <div className="shrink-0 border-l border-line px-1">
          <Popover
            title="Filter cases"
            buttonClass={`grid h-6 w-[30px] place-items-center rounded-chip hover:bg-hover hover:text-ink ${owner === 'All cases' ? 'text-ink-2' : 'bg-hover text-ink'}`}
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
        </div>
      </div>
      <span className="flex-1" />
      {onCreateCase && (
        <Button onClick={onCreateCase} disabled={creatingCase}>
          <Icon name="plus" size={14} />
          {creatingCase ? 'Creating case…' : 'Create case'}
        </Button>
      )}
    </>
  );
}

const CASES_PER_PAGE = 10;

const HINTS: Partial<Record<string, string>> = {
  new: 'Run a request to investigate it in the background.',
  handoff: 'Waiting for the case owner to review.',
  resume: 'Paused at the provider’s usage limit.',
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
  canWrite,
  onConnectModel,
  onOpenCase,
  onTaken,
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
  // False for a team viewer.
  canWrite: boolean;
  onConnectModel?: () => void;
  onOpenCase: (id: string) => void;
  onTaken: (caseId: string, name: string) => void;
} & Parameters<typeof useItemActions>[0]) {
  const { snapshot: account } = useAccount();
  const itemActions = useItemActions({ onRenameItem, onRemoveItem });
  const { busy, error, act } = useRunActions(onTaken);
  const [visibleByStatus, setVisibleByStatus] = useState<
    Partial<Record<string, number>>
  >({});
  const personal = account.context.context.kind === 'personal';
  const personId = personal ? 'local' : account.context.accountId;
  // A team running row ages while the list stays open.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (personal) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [personal]);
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
    personId ?? undefined,
  );
  const controls = (r: CaseRecord) =>
    claimControls(r, {
      team: !personal,
      available: autoRun,
      canWrite,
      me: personId ?? '',
    });
  const showModelSetup =
    onConnectModel &&
    groups.some((group) =>
      group.cases.some((r) => {
        const { run, resume } = controls(r);
        return run || resume;
      }),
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
        {showModelSetup && (
          <div className="flex justify-end gap-2 pb-4">
            <Button
              kind={personal ? 'primary' : 'secondary'}
              onClick={onConnectModel}
            >
              Connect AI model
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="m-0 px-1 pb-2 text-meta text-bad">
            {error}
          </p>
        )}
        {groups.map((g, i) => {
          const visibleCount = visibleByStatus[g.status] ?? CASES_PER_PAGE;
          return (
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
                  <span>
                    ·{' '}
                    {g.status === 'new' && canWrite && onConnectModel
                      ? 'Connect an AI model for Autopilot to investigate a case.'
                      : !personal && g.status === 'new'
                        ? 'Whoever clicks Run owns the case, and it runs on their Mac.'
                        : HINTS[g.status]}
                  </span>
                )}
              </h2>
              <div className="flex flex-col divide-y divide-line overflow-hidden rounded-card bg-surface shadow-1">
                {g.cases.slice(0, visibleCount).map((r) => {
                  const kase = byId.get(r.id);
                  const claim = controls(r);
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
                      runner={
                        !personal && r.status === 'running'
                          ? runLine(r, now)
                          : undefined
                      }
                      draft={draftCaseIds?.has(r.id)}
                      actions={itemActions('case', r.id)}
                      busy={busy.has(r.id)}
                      onOpen={() => onOpenCase(r.id)}
                      onAct={
                        !onConnectModel && (claim.run || claim.resume)
                          ? (action) => void act(r.id, action)
                          : undefined
                      }
                    />
                  );
                })}
              </div>
              {g.cases.length > visibleCount && (
                <button
                  type="button"
                  aria-label={`Show more cases in ${g.label}`}
                  className="mt-1 rounded-item px-3 py-1.5 text-meta text-ink-2 hover:bg-hover hover:text-ink"
                  onClick={() =>
                    setVisibleByStatus((counts) => ({
                      ...counts,
                      [g.status]:
                        (counts[g.status] ?? CASES_PER_PAGE) + CASES_PER_PAGE,
                    }))
                  }
                >
                  Show more
                </button>
              )}
            </section>
          );
        })}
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
