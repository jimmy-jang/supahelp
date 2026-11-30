import type { CaseRecord } from '../../../contracts/cases';
import { Avatar } from '../../components/Avatar';
import { ConnectionLogo } from '../../components/ConnectionLogo';
import { Icon } from '../../components/Icon';
import { SidebarItem, type useItemActions } from '../../layout/Sidebar';
import { bucketOf, caseLine, shownStatus, sourceName } from './casesModel';
import { StatusPill } from './StatusPill';
import type { Case } from './types';

const small =
  'no-drag inline-flex h-[26px] items-center gap-1.5 rounded-item px-2.5 text-meta font-medium whitespace-nowrap disabled:opacity-45';

// One row of the Cases list (mockup `rowHtml`).
export function CaseRow({
  record,
  kase,
  owner,
  step,
  runner,
  draft,
  actions,
  busy,
  onOpen,
  onAct,
}: {
  record: CaseRecord;
  kase?: Case;
  // The owner's name; never "You".
  owner: string;
  // The running chat's current step, if any.
  step?: string;
  // A team running row: whose Mac, and when it looks stuck (runLine).
  runner?: string;
  draft?: boolean;
  actions: ReturnType<ReturnType<typeof useItemActions>>;
  // Run, Dismiss and Resume show only while Auto run is available.
  busy?: boolean;
  onOpen: () => void;
  onAct?: (action: 'run' | 'dismiss' | 'resume') => void;
}) {
  const bucket = bucketOf(record);
  const line = caseLine(record, step);
  const stop =
    (action: 'run' | 'dismiss' | 'resume') => (e: React.MouseEvent) => {
      e.stopPropagation();
      onAct?.(action);
    };
  const act =
    onAct && bucket === 'new' ? (
      <span className="flex items-center gap-1">
        <button
          type="button"
          aria-label={`Run ${record.title}`}
          disabled={busy}
          className={`${small} bg-ink text-on-ink`}
          onClick={stop('run')}
        >
          <Icon name="bolt" size={14} />
          Run
        </button>
        <button
          type="button"
          title="Dismiss"
          aria-label={`Dismiss ${record.title}`}
          disabled={busy}
          className="no-drag grid size-[26px] place-items-center rounded-item text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-45"
          onClick={stop('dismiss')}
        >
          <Icon name="close" size={14} />
        </button>
      </span>
    ) : onAct && bucket === 'resume' ? (
      <button
        type="button"
        aria-label={`Resume ${record.title}`}
        disabled={busy}
        className={`${small} bg-surface text-ink shadow-1`}
        onClick={stop('resume')}
      >
        Resume
      </button>
    ) : undefined;
  return (
    <SidebarItem value={record.title} selected={false} {...actions}>
      <div
        onClick={onOpen}
        className="grid min-w-0 flex-1 cursor-pointer grid-cols-[minmax(0,1fr)_150px_128px_64px] items-center gap-4 py-[11px] pl-4"
      >
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            {record.fromSource ? (
              <ConnectionLogo
                id={sourceName(record) === 'Zendesk' ? 'zendesk' : 'slack'}
                className="size-3.5 rounded-[3px]"
              />
            ) : (
              <span className="size-3.5 flex-none" />
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
              className={`min-w-0 truncate text-left font-medium ${draft ? 'text-ink-3' : ''}`}
            >
              {record.title}
            </button>
            <span className="flex-none text-meta whitespace-nowrap text-ink-3">
              {[record.customer.name, record.ticket]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {draft && (
              <span className="flex-none text-meta text-ink-3">Draft</span>
            )}
          </div>
          {(runner || line.text) && (
            <div
              className={`mt-0.5 truncate pl-[22px] text-meta ${line.attn ? 'text-attn' : 'text-ink-2'}`}
            >
              {runner && (
                <span className="text-ink-3">
                  {runner}
                  {line.text && ' · '}
                </span>
              )}
              {line.text}
            </div>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-meta text-ink-2">
          {bucket === 'new' ? (
            <span className="text-ink-3">—</span>
          ) : (
            <>
              <Avatar name={owner} />
              <span className="truncate">{owner}</span>
            </>
          )}
          {!!kase?.questionsForYou && (
            <span
              title={`${kase.questionsForYou} open question${kase.questionsForYou === 1 ? '' : 's'}`}
              className="inline-grid h-4 min-w-4 flex-none place-items-center rounded-full bg-ink px-[5px] text-[10px] font-semibold text-on-ink"
            >
              {kase.questionsForYou}
            </span>
          )}
        </div>
        <div>{act ?? <StatusPill status={shownStatus(record)} />}</div>
        <div className="text-right text-meta text-ink-3">{kase?.time}</div>
      </div>
    </SidebarItem>
  );
}
