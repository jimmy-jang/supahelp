import { Icon, type IconName } from '../components/Icon';

export type RailItem = 'home' | 'my-work' | 'cases' | 'insights' | 'settings';

// 64px nav rail: Home, Cases, Insights, and Settings.
export function Rail({
  active,
  newCases,
  showMyWork,
  needsMe,
  onSelect,
  onSettings,
}: {
  active: RailItem;
  showMyWork?: boolean;
  needsMe?: number;
  // New source cases; undefined when Autopilot is not available.
  newCases?: number;
  onSelect: (item: Exclude<RailItem, 'settings'>) => void;
  onSettings: () => void;
}) {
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
          title={item === 'my-work' ? `${badge} need you` : `${badge} new`}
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
      className="relative flex w-16 flex-none flex-col items-center gap-1 bg-rail pt-3 pb-3"
    >
      {nav('home', 'home', 'Home', () => onSelect('home'))}
      {showMyWork &&
        nav('my-work', 'check', 'My Work', () => onSelect('my-work'), needsMe)}
      {nav('cases', 'inbox', 'Cases', () => onSelect('cases'), newCases)}
      {nav('insights', 'chart', 'Insights', () => onSelect('insights'))}
      {nav('settings', 'gear', 'Settings', onSettings)}
    </nav>
  );
}
