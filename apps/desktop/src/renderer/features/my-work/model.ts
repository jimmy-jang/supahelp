import type { WorkPage } from '../../../contracts/sync.ts';

export type WorkCache = {
  scope: string;
  page: WorkPage;
  lastSync: number;
  retainUntil: number;
};

export function visibleWorkPage(
  cache: WorkCache | undefined,
  scope: string,
  allowed: ReadonlySet<string>,
  now: number,
) {
  if (
    !cache ||
    cache.scope !== scope ||
    now >= cache.retainUntil ||
    now < cache.lastSync ||
    cache.page.rows.some((r) => !allowed.has(r.workspaceId))
  )
    return undefined;
  return cache.page;
}
