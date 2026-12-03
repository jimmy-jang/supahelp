import type { ReactNode } from 'react';
import { Avatar } from '../components/Avatar';
import { Icon, type IconName } from '../components/Icon';
import { Popover, menuRow } from '../components/Popover';
import { shortcutLabel } from '../components/shortcuts';
import { openSupport } from '../components/support';
import { useAccount } from '../features/accounts/AccountProvider';

export function AccountMenu({
  onSettings,
  onShortcuts,
  onAccount,
  onQuickTour,
  onContextChange,
}: {
  onSettings: () => void;
  onShortcuts: () => void;
  onAccount: () => void;
  onQuickTour: () => void;
  onContextChange: () => Promise<boolean>;
}) {
  const { snapshot, run, isCurrent } = useAccount();
  const account = snapshot.view?.account;
  const name = account?.name || account?.email || 'Personal';

  const item = (
    icon: IconName,
    label: ReactNode,
    onClick?: () => void,
    kbd?: string,
  ) => (
    <button type="button" onClick={onClick} className={menuRow}>
      <span className="text-ink-2">
        <Icon name={icon} />
      </span>
      {label}
      {kbd && (
        <kbd className="ml-auto font-sans text-[11.5px] text-ink-3">{kbd}</kbd>
      )}
    </button>
  );

  return (
    <Popover
      title="Account"
      area="bottom span-left"
      buttonClass="grid size-8 flex-none place-items-center rounded-full hover:bg-hover"
      className="w-64"
      label={
        <>
          <span className="sr-only">Account</span>
          <span aria-hidden="true">
            <Avatar name={name} size={22} />
          </span>
        </>
      }
    >
      <div className="flex items-center gap-2.5 px-2 pt-2 pb-2.5">
        <Avatar
          name={account?.name || account?.email || 'Personal'}
          size={36}
        />
        <div>
          <div className="font-medium">
            {account?.name || 'Personal on this computer'}
          </div>
          <div className="text-[11.5px] text-ink-3">
            {account?.email || 'Local work · no account required'}
          </div>
        </div>
      </div>
      <div className="mx-0.5 my-1 h-px bg-line" />
      {item('gear', 'Settings', onSettings, shortcutLabel(','))}
      {item('keyboard', 'Keyboard shortcuts', onShortcuts)}
      {item('info', 'Quick tour', onQuickTour)}
      {item('chat', 'Get support', openSupport)}
      {/* Builds without the account service have no account to open. */}
      {snapshot.error?.code !== 'not-configured' && (
        <>
          <div className="mx-0.5 my-1 h-px bg-line" />
          {item('users', 'Account', onAccount)}
        </>
      )}
      {account &&
        item('out', 'Sign out', async () => {
          if ((await onContextChange()) && isCurrent(snapshot.context))
            void run(() => window.supahelp.signOutAccount());
        })}
    </Popover>
  );
}
