import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  WorkBucket,
  WorkReason,
  WorkResult,
  WorkRow,
} from '../../../contracts/sync';
import { useAccount } from '../accounts/AccountProvider';
import { visibleWorkPage, type WorkCache } from './model';

const refreshInterval = 30_000;
// My Work keeps a short in-memory projection. Offline workspace access uses
// the existing independent Team cache and its authorization checks.
const cacheLifetime = 5 * 60_000;

type QueueState = {
  scope: string;
  cache?: WorkCache;
  status?: WorkResult['state'];
  error?: string;
  busy: boolean;
};

const messages: Partial<Record<WorkResult['state'], string>> = {
  offline: 'My Work is offline. Reconnect to refresh or make changes.',
  denied: 'Access to this work changed. Refresh to see your available work.',
  error: 'My Work could not load. Try again.',
};

export function useMyWork(visible: boolean, bucket: WorkBucket) {
  const { snapshot: account, isCurrent, workNavigation } = useAccount();
  const { loadedPages } = workNavigation.current;
  const context = account.context;
  const organizationId =
    context.context.kind === 'team'
      ? context.context.organizationId
      : undefined;
  const organization = account.view?.organizations.find(
    (item) => item.id === organizationId,
  );
  const accessible =
    !!organization && ['active', 'read-only'].includes(organization.access);
  const workspaces =
    account.view?.workspaces.filter(
      (w) => w.organizationId === organizationId,
    ) ?? [];
  const membershipKey = workspaces
    .map((w) => `${w.id}:${w.role}`)
    .sort()
    .join(',');
  const scope = JSON.stringify([
    context.accountId,
    context.generation,
    organizationId,
    bucket,
    membershipKey,
    organization?.access,
  ]);
  const [state, setState] = useState<QueueState>({ scope: '', busy: false });
  const [now, setNow] = useState(Date.now);
  const latest = useRef({ scope, visible });
  latest.current = { scope, visible };
  const pending = useRef<{ scope: string; promise: Promise<void> } | undefined>(
    undefined,
  );
  const mutation = useRef<string | undefined>(undefined);
  const current = state.scope === scope ? state : undefined;
  const allowed = new Set(workspaces.map((w) => w.id));
  const page = accessible
    ? visibleWorkPage(current?.cache, scope, allowed, now)
    : undefined;
  const stale = current?.status === 'offline' && !!page;
  const canWrite =
    current?.status === 'ready' && !!page && organization?.access === 'active';

  const request = useCallback(
    (cursor?: string) => {
      if (!visible || !organizationId || !accessible) return Promise.resolve();
      if (pending.current?.scope === scope) return pending.current.promise;
      const active = () =>
        latest.current.scope === scope &&
        latest.current.visible &&
        isCurrent(context);
      const promise = Promise.resolve()
        .then(async () => {
          if (!active()) return;
          setState((last) => ({
            ...(last.scope === scope ? last : { scope }),
            busy: true,
          }));
          try {
            const depth = cursor ? 1 : (loadedPages[bucket] ?? 1);
            let next = cursor;
            let result: WorkResult = { state: 'unavailable' };
            let error: string | undefined;
            let pages = 0;
            const rows: WorkRow[] = [];
            do {
              const reply = await window.supahelp?.listMyWork?.(context, {
                bucket,
                requests: true,
                cursor: next,
              });
              if (!active()) return;
              result = reply?.ok
                ? reply.value
                : { state: reply ? 'error' : 'unavailable' };
              if (result.state !== 'ready') {
                error =
                  reply && !reply.ok ? reply.error : messages[result.state];
                break;
              }
              rows.push(...result.page.rows);
              next = result.page.next;
              pages++;
            } while (next && pages < depth);
            if (result.state === 'ready')
              loadedPages[bucket] = cursor
                ? (loadedPages[bucket] ?? 1) + pages
                : pages;
            const receivedAt = Date.now();
            setNow(receivedAt);
            setState((last) => {
              if (result.state !== 'ready')
                return {
                  scope,
                  busy: false,
                  status: result.state,
                  cache:
                    result.state === 'offline' && last.scope === scope
                      ? last.cache
                      : undefined,
                  error,
                };
              const oldRows =
                cursor && last.cache?.scope === scope
                  ? last.cache.page.rows
                  : [];
              const unique = new Map(
                [...oldRows, ...rows].map((row) => [
                  JSON.stringify([row.workspaceId, row.caseId]),
                  row,
                ]),
              );
              const expiresAt = organization?.expiresAt
                ? Date.parse(organization.expiresAt)
                : NaN;
              return {
                scope,
                busy: false,
                status: 'ready',
                cache: {
                  scope,
                  page: { ...result.page, rows: [...unique.values()] },
                  lastSync: receivedAt,
                  retainUntil: Math.min(
                    receivedAt + cacheLifetime,
                    Number.isFinite(expiresAt) && expiresAt > receivedAt
                      ? expiresAt
                      : Infinity,
                  ),
                },
              };
            });
          } catch {
            if (active())
              setState({
                scope,
                busy: false,
                status: 'error',
                error: messages.error,
              });
          }
        })
        .finally(() => {
          if (pending.current?.promise === promise) pending.current = undefined;
        });
      pending.current = { scope, promise };
      return promise;
    },
    [scope, visible, isCurrent, organization?.expiresAt, loadedPages],
  );
  const refresh = useCallback(() => request(), [request]);
  useEffect(() => {
    if (!visible || !accessible) return;
    void refresh();
    const onFocus = () => {
      setNow(Date.now());
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    const unsubscribe = window.supahelp?.onCasesChanged?.(() => void refresh());
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
      unsubscribe?.();
    };
  }, [visible, accessible, refresh]);
  useEffect(() => {
    if (!visible || !accessible || current?.busy) return;
    const cache = current?.cache;
    const followUp = Date.parse(cache?.page.nextDueAt ?? '');
    const serverTime = Date.parse(cache?.page.serverTime ?? '');
    const dueLocal =
      cache && followUp > serverTime
        ? cache.lastSync + followUp - serverTime
        : Infinity;
    const instant = Date.now();
    const delay = Math.min(
      current?.status === 'offline' || current?.status === 'error'
        ? 60_000
        : refreshInterval,
      dueLocal > instant ? dueLocal - instant + 100 : Infinity,
      cache && cache.retainUntil > instant
        ? cache.retainUntil - instant
        : Infinity,
    );
    const timer = window.setTimeout(() => {
      setNow(Date.now());
      void refresh();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [visible, accessible, current, refresh]);

  const mutate = async (
    row: WorkRow,
    command: () => Promise<{ ok: true } | { ok: false; error: string }>,
  ) => {
    const workspace = workspaces.find((w) => w.id === row.workspaceId);
    const openedWork =
      !visible &&
      context.context.kind === 'team' &&
      context.context.workspaceId === row.workspaceId &&
      organization?.access === 'active' &&
      current?.status !== 'offline' &&
      navigator.onLine;
    if (
      (!canWrite && !openedWork) ||
      !workspace ||
      workspace.role === 'viewer' ||
      row.organizationId !== organizationId ||
      mutation.current === scope
    )
      return false;
    mutation.current = scope;
    setState((last) => ({
      ...(last.scope === scope ? last : { scope }),
      busy: true,
    }));
    try {
      const result = await command();
      if (!isCurrent(context) || latest.current.scope !== scope) return false;
      if (!result.ok) {
        setState((last) => ({ ...last, error: result.error, busy: false }));
        return false;
      }
      await pending.current?.promise;
      if (latest.current.visible) await refresh();
      else
        setState((last) =>
          last.scope === scope
            ? { ...last, busy: false, error: undefined }
            : last,
        );
      return true;
    } catch {
      if (isCurrent(context) && latest.current.scope === scope)
        setState((last) => ({
          ...last,
          error: 'The update could not be confirmed. Refresh before retrying.',
          busy: false,
        }));
      return false;
    } finally {
      if (mutation.current === scope) mutation.current = undefined;
    }
  };
  const target = (row: WorkRow) => ({
    workspaceId: row.workspaceId,
    caseId: row.caseId,
    securityGeneration: row.securityGeneration,
  });
  return {
    page,
    stale,
    canWrite,
    refresh,
    error: current?.error,
    unavailable: !accessible || current?.status === 'unavailable',
    busy: visible ? (current?.busy ?? accessible) : mutation.current === scope,
    lastSync:
      page && current?.cache
        ? new Date(current.cache.lastSync).toISOString()
        : undefined,
    loadMore: () => (page?.next ? request(page.next) : Promise.resolve()),
    review: (row: WorkRow, { kind, subjectId, revision }: WorkReason) =>
      mutate(row, () =>
        window.supahelp.reviewMyWork(context, {
          ...target(row),
          reviews: [{ kind, subjectId, revision }],
        }),
      ),
    followUp: (row: WorkRow, dueAt: string | null) =>
      mutate(row, () =>
        window.supahelp.followUpMyWork(context, { ...target(row), dueAt }),
      ),
  };
}
