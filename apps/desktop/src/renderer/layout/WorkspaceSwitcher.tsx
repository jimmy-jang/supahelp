import { useAccount } from '../features/accounts/AccountProvider';

const tile =
  'no-drag relative grid size-9 flex-none place-items-center rounded-[10px] text-[14px] font-semibold shadow-1 disabled:cursor-default disabled:opacity-45';
const tileState = (on: boolean) =>
  on
    ? "bg-ink text-on-ink before:absolute before:top-2 before:bottom-2 before:-left-3.5 before:w-1 before:rounded-r-[3px] before:bg-ink before:content-['']"
    : 'bg-surface text-ink-2';

// The rail's workspace tiles: Personal, then each organization workspace.
export function WorkspaceSwitcher({
  onBilling,
  onNewOrganization,
  onContextChange,
}: {
  onBilling: () => void;
  onNewOrganization: () => void;
  onContextChange: () => Promise<boolean>;
}) {
  const { snapshot, busy, run } = useAccount();
  const context = snapshot.context.context,
    view = snapshot.view;
  const currentId = context.kind === 'team' ? context.workspaceId : undefined;
  const select = async (
    target: Parameters<typeof window.supahelp.selectWorkspace>[0],
  ) => {
    if (await onContextChange())
      void run(() => window.supahelp.selectWorkspace(target, snapshot.context));
  };
  return (
    <>
      <button
        type="button"
        title="Personal on this computer"
        aria-label="Personal on this computer"
        aria-current={!currentId || undefined}
        disabled={busy}
        className={`${tile} ${tileState(!currentId)}`}
        onClick={() => {
          if (currentId) void select({ kind: 'personal' });
        }}
      >
        P
      </button>
      {view?.organizations.map((organization) =>
        view.workspaces
          .filter((w) => w.organizationId === organization.id)
          .map((workspace) => {
            const on = workspace.id === currentId;
            const label = `${organization.name} · ${workspace.name}`;
            return (
              <button
                key={workspace.id}
                type="button"
                title={label}
                aria-label={label}
                aria-current={on || undefined}
                disabled={
                  busy || !['active', 'read-only'].includes(organization.access)
                }
                className={`${tile} ${tileState(on)}`}
                onClick={() => {
                  if (!on)
                    void select({
                      kind: 'team',
                      organizationId: organization.id,
                      workspaceId: workspace.id,
                    });
                }}
              >
                {organization.icon ? (
                  <img
                    src={organization.icon}
                    alt=""
                    className="size-full rounded-[10px] object-cover"
                  />
                ) : (
                  workspace.name[0]?.toUpperCase() || 'W'
                )}
              </button>
            );
          }),
      )}
      {/* Builds without the account service have no Team to upgrade to. */}
      {snapshot.error?.code !== 'not-configured' && (
        <button
          type="button"
          // With no organization yet, "Upgrade to Team" is the same path.
          title={
            view?.organizations.length ? 'New organization' : 'Upgrade to Team'
          }
          aria-label={
            view?.organizations.length ? 'New organization' : 'Upgrade to Team'
          }
          className="no-drag grid size-9 flex-none place-items-center rounded-[10px] border border-dashed border-ink-3 text-[14px] text-ink-3 hover:text-ink-2"
          onClick={view?.organizations.length ? onNewOrganization : onBilling}
        >
          +
        </button>
      )}
    </>
  );
}
