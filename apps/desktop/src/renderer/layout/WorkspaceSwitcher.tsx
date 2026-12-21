import { Fragment } from 'react';
import type { ActiveContext, OrganizationView } from '../../contracts/accounts';
import { Icon } from '../components/Icon';
import { Popover, menuGroup, menuRow } from '../components/Popover';
import { useAccount } from '../features/accounts/AccountProvider';
import { preferredWorkspace } from '../features/accounts/workspace-preference';

const UNAVAILABLE: Partial<Record<OrganizationView['access'], string>> = {
  setup: 'Setup not finished',
  locked: 'Team access is locked',
  revoked: 'Access removed',
};

const trigger =
  'flex h-8 w-max max-w-44 min-w-0 items-center gap-1.5 rounded-item bg-sunk px-2 font-medium shadow-1 hover:bg-hover';
const menu = 'max-h-80 w-64 overflow-y-auto';
const divider = 'mx-1 my-1 h-px bg-line';

type ContextChange = { onContextChange: () => Promise<boolean> };

function useWorkspaceSwitch(onContextChange: ContextChange['onContextChange']) {
  const { snapshot, busy, run, isCurrent } = useAccount();
  const select = async (target: ActiveContext) => {
    if ((await onContextChange()) && isCurrent(snapshot.context))
      await run(() =>
        window.supahelp.selectWorkspace(target, snapshot.context),
      );
  };
  return { snapshot, busy, select };
}

function OrganizationMark({
  organization,
}: {
  organization?: OrganizationView;
}) {
  return (
    <span
      aria-hidden="true"
      className="grid size-5 flex-none place-items-center rounded-chip bg-field text-label font-semibold text-ink-2"
    >
      {organization?.icon ? (
        <img
          src={organization.icon}
          alt=""
          draggable={false}
          className="size-full rounded-chip object-cover"
        />
      ) : organization ? (
        organization.name[0]?.toUpperCase()
      ) : (
        <Icon name="users" size={14} />
      )}
    </span>
  );
}

export function WorkspaceSwitcher({ onContextChange }: ContextChange) {
  const { snapshot, busy, select } = useWorkspaceSwitch(onContextChange);
  const { view } = snapshot;
  const { context } = snapshot.context;
  const team = context.kind === 'team' ? context : undefined;
  const workspaces = view?.workspaces ?? [];
  const name = team
    ? (workspaces.find(
        (w) =>
          w.id === team.workspaceId && w.organizationId === team.organizationId,
      )?.name ?? 'Team workspace')
    : 'Personal';

  return (
    <Popover
      title="Switch workspace"
      buttonClass={trigger}
      className={menu}
      label={
        <>
          <Icon name={team ? 'folder' : 'user'} size={15} />
          <span className="sr-only">Workspace: </span>
          <span className="min-w-0 truncate">{name}</span>
          <Icon name="down" size={14} />
        </>
      }
    >
      <div className={menuGroup}>Workspaces</div>
      <button
        type="button"
        className={`${menuRow} h-auto min-h-9 py-1`}
        aria-current={!team || undefined}
        disabled={busy}
        onClick={() => team && void select({ kind: 'personal' })}
      >
        <Icon name="user" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">Personal</span>
          <span className="block text-label text-ink-2">On this computer</span>
        </span>
        {!team && <Icon name="check" size={14} />}
      </button>
      {view?.organizations.map((organization) => {
        if (UNAVAILABLE[organization.access]) return null;
        const organizationWorkspaces = workspaces.filter(
          (workspace) => workspace.organizationId === organization.id,
        );
        if (!organizationWorkspaces.length) return null;
        return (
          <Fragment key={organization.id}>
            <div className={divider} />
            <div className={`${menuGroup} truncate`} title={organization.name}>
              {organization.name}
            </div>
            {organizationWorkspaces.map((workspace) => {
              const current =
                team?.organizationId === organization.id &&
                team.workspaceId === workspace.id;
              return (
                <button
                  type="button"
                  key={workspace.id}
                  className={menuRow}
                  aria-current={current || undefined}
                  disabled={busy}
                  onClick={() =>
                    !current &&
                    void select({
                      kind: 'team',
                      organizationId: organization.id,
                      workspaceId: workspace.id,
                    })
                  }
                >
                  <Icon name="folder" />
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={workspace.name}
                  >
                    {workspace.name}
                  </span>
                  {current && <Icon name="check" size={14} />}
                </button>
              );
            })}
          </Fragment>
        );
      })}
    </Popover>
  );
}

export function OrganizationSwitcher({
  onContextChange,
  onBilling,
  onNewOrganization,
}: ContextChange & {
  onBilling: (organizationId?: string) => void;
  onNewOrganization: () => void;
}) {
  const { snapshot, busy, select } = useWorkspaceSwitch(onContextChange);
  const { context, accountId } = snapshot.context;
  const organizations = snapshot.view?.organizations ?? [];
  const active = organizations.find(
    (organization) =>
      context.kind === 'team' && context.organizationId === organization.id,
  );
  if (snapshot.error?.code === 'not-configured') return null;

  return (
    <Popover
      title="Switch organization"
      area="bottom span-left"
      className={menu}
      buttonClass={trigger}
      label={
        <>
          <OrganizationMark organization={active} />
          {active && <span className="sr-only">Organization: </span>}
          <span className="min-w-0 truncate">
            {active?.name ?? 'Organizations'}
          </span>
          <Icon name="down" size={14} />
        </>
      }
    >
      <div className={menuGroup}>Organizations</div>
      {organizations.map((organization) => {
        const current = active?.id === organization.id;
        const blocked = UNAVAILABLE[organization.access];
        const workspaces =
          snapshot.view?.workspaces.filter(
            (w) => w.organizationId === organization.id,
          ) ?? [];
        const unavailable = !blocked && !workspaces.length;
        return (
          <button
            key={organization.id}
            type="button"
            className={`${menuRow} h-auto min-h-9 py-1 disabled:opacity-50`}
            aria-current={current || undefined}
            disabled={busy || unavailable}
            onClick={() => {
              if (blocked) {
                onBilling(organization.id);
              } else if (!current) {
                const workspace = preferredWorkspace(
                  accountId,
                  organization.id,
                  workspaces,
                );
                if (workspace)
                  void select({
                    kind: 'team',
                    organizationId: organization.id,
                    workspaceId: workspace.id,
                  });
              }
            }}
          >
            <OrganizationMark organization={organization} />
            <span className="min-w-0 flex-1">
              <span
                className="block truncate font-medium"
                title={organization.name}
              >
                {organization.name}
              </span>
              {(blocked ||
                unavailable ||
                organization.access === 'read-only') && (
                <span className="block text-label text-ink-2">
                  {blocked ??
                    (unavailable ? 'No workspaces available' : 'Read-only')}
                </span>
              )}
            </span>
            {blocked ? (
              <Icon name="lock" size={14} />
            ) : (
              current && <Icon name="check" size={14} />
            )}
          </button>
        );
      })}
      {organizations.length > 0 && <div className={divider} />}
      <button
        type="button"
        className={menuRow}
        onClick={() =>
          organizations.length ? onNewOrganization() : onBilling()
        }
      >
        <Icon name="plus" />
        {organizations.length ? 'New organization' : 'Upgrade to Team'}
      </button>
    </Popover>
  );
}
