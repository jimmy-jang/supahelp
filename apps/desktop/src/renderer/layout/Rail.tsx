import { useCallback, useState } from 'react';
import { Avatar } from '../components/Avatar';
import { Icon, type IconName } from '../components/Icon';
import { useAccount } from '../features/accounts/AccountProvider';
import { AccountMenu } from './AccountMenu';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

export type RailItem = 'home' | 'cases' | 'insights' | 'settings';

// 64px nav rail: workspace tiles, then Home, Cases, Insights; Settings and the account at the bottom.
export function Rail({
  active,
  newCases,
  onSelect,
  onSettings,
  onAccount,
  onBilling,
  onNewOrganization,
  onQuickTour,
  onContextChange,
}: {
  active: RailItem;
  // New source cases; undefined when Auto run is not available.
  newCases?: number;
  onSelect: (item: Exclude<RailItem, 'settings'>) => void;
  onSettings: () => void;
  onAccount: () => void;
  onBilling: (organizationId?: string) => void;
  onNewOrganization: () => void;
  onQuickTour: () => void;
  onContextChange: () => Promise<boolean>;
}) {
  const account = useAccount().snapshot.view?.account;
  const [menu, setMenu] = useState(false);
  const closeMenu = useCallback(() => setMenu(false), []);
  const nav = (
    item: RailItem,
    icon: IconName,
    label: string,
    onClick: () => void,
    badge?: number,
  ) => (
    <button
      type="button"
      aria-current={active === item ? 'page' : undefined}
      onClick={onClick}
      className={`no-drag relative flex w-[52px] flex-none flex-col items-center gap-0.5 rounded-[10px] pt-1.5 pb-1 text-[10.5px] font-medium ${active === item ? 'bg-surface text-ink shadow-1' : 'text-ink-2 hover:bg-hover'}`}
    >
      <Icon name={icon} size={20} />
      {label}
      {!!badge && (
        <span
          title={`${badge} new`}
          className="absolute top-0.5 right-1.5 h-4 min-w-4 rounded-full bg-ink px-1 text-center text-[10px] leading-4 font-semibold text-on-ink"
        >
          {badge}
        </span>
      )}
    </button>
  );
  return (
    <nav
      aria-label="Workspace"
      className="drag relative flex w-16 flex-none flex-col items-center gap-1 bg-rail pb-3"
    >
      {/* Room for the window controls. */}
      <div className="h-[52px] flex-none" />
      <WorkspaceSwitcher
        onContextChange={onContextChange}
        onBilling={onBilling}
        onNewOrganization={onNewOrganization}
      />
      <div className="my-2 h-px w-7 flex-none bg-line" />
      {nav('home', 'home', 'Home', () => onSelect('home'))}
      {nav('cases', 'inbox', 'Cases', () => onSelect('cases'), newCases)}
      {nav('insights', 'chart', 'Insights', () => onSelect('insights'))}
      <span className="flex-1" />
      {nav('settings', 'gear', 'Settings', onSettings)}
      <button
        type="button"
        title="Account"
        aria-haspopup="menu"
        aria-expanded={menu}
        data-menu-anchor
        onClick={() => setMenu(!menu)}
        className={`no-drag mt-1.5 rounded-full p-0.5 hover:bg-hover ${menu ? 'bg-hover' : ''}`}
      >
        <Avatar
          name={account?.name || account?.email || 'Personal'}
          size={22}
        />
      </button>
      {menu && (
        <AccountMenu
          onContextChange={onContextChange}
          onClose={closeMenu}
          onSettings={onSettings}
          onAccount={onAccount}
          onShortcuts={onSettings}
          onQuickTour={onQuickTour}
        />
      )}
    </nav>
  );
}
