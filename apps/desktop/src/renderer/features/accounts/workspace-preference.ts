import type { ContextStamp, WorkspaceView } from '../../../contracts/accounts';

const key = (accountId: string, organizationId: string) =>
  `supahelp:workspace:${accountId}:${organizationId}`;

// This affects only menu navigation. The account service still checks access to
// the selected workspace. Persist only its ID, scoped to the signed-in account.
export function rememberWorkspace({ accountId, context }: ContextStamp) {
  if (!accountId || context.kind !== 'team') return;
  try {
    localStorage.setItem(
      key(accountId, context.organizationId),
      context.workspaceId,
    );
  } catch {
    // A storage failure leaves the first available workspace as the default.
  }
}

export function preferredWorkspace(
  accountId: string | null,
  organizationId: string,
  workspaces: WorkspaceView[],
) {
  if (accountId) {
    try {
      const id = localStorage.getItem(key(accountId, organizationId));
      const remembered = workspaces.find((workspace) => workspace.id === id);
      if (remembered) return remembered;
    } catch {
      // The menu also works when local preference storage is unavailable.
    }
  }
  return workspaces[0];
}
