import { useEffect, useState } from 'react';
import type {
  AutoRunSettings,
  AutoRunSource,
  SourceOption,
} from '../../../contracts/auto-run';
import type { Reply } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { ConnectionLogo } from '../../components/ConnectionLogo';
import { Modal } from '../../components/Modal';
import { MAX_SOURCES, OPTION_ERRORS, sourceRows } from './autoRunModel';

const tabs = [
  {
    kind: 'zendesk-view',
    id: 'zendesk',
    name: 'Zendesk',
    label: 'Zendesk views',
    empty: 'No views found.',
  },
  {
    kind: 'slack-channel',
    id: 'slack',
    name: 'Slack',
    label: 'Slack channels',
    empty: 'The Slack connection has no allowed channels.',
  },
] as const;

const tabClass =
  'flex items-center gap-1.5 rounded-item px-2.5 py-1.5 text-[12.5px]';

export function AddSourceDialog({
  settings,
  onAdd,
  onCancel,
  onOpenConnections,
}: {
  settings: AutoRunSettings;
  onAdd: (sources: AutoRunSource[]) => void;
  onCancel: () => void;
  onOpenConnections: () => void;
}) {
  const [kind, setKind] = useState<AutoRunSource['kind']>('zendesk-view');
  const [reply, setReply] = useState<Reply<SourceOption[]>>();
  const [selected, setSelected] = useState<string[]>([]);
  const tab = tabs.find((t) => t.kind === kind)!;

  useEffect(() => {
    let active = true;
    void window.supahelp
      .getAutoRunSourceOptions(kind)
      .then((next) => {
        if (active) setReply(next);
      })
      .catch(() => {
        if (active)
          setReply({
            ok: false,
            error: 'Sources could not be listed. Try again.',
          });
      });
    return () => {
      active = false;
    };
  }, [kind]);

  const show = (next: AutoRunSource['kind']) => {
    if (next === kind) return;
    setKind(next);
    setReply(undefined);
    setSelected([]);
  };
  const rows = reply?.ok ? sourceRows(reply.value, settings) : [];
  const n = selected.length;
  const full = n >= MAX_SOURCES - settings.sources.length;

  return (
    <Modal title="Add source" onCancel={onCancel}>
      <div className="mb-2 flex gap-1">
        {tabs.map((t) => (
          <button
            key={t.kind}
            type="button"
            aria-pressed={kind === t.kind}
            onClick={() => show(t.kind)}
            className={`${tabClass} ${kind === t.kind ? 'bg-sunk font-medium' : 'text-ink-2 hover:bg-hover'}`}
          >
            <ConnectionLogo id={t.id} className="size-3.5" />
            {t.label}
          </button>
        ))}
        <button
          type="button"
          disabled
          title="Not supported yet"
          className={`${tabClass} text-ink-3`}
        >
          <ConnectionLogo id="intercom" className="size-3.5 opacity-45" />
          Intercom · soon
        </button>
      </div>

      <div className="flex max-h-[300px] min-h-[120px] flex-col overflow-y-auto">
        {!reply && (
          <p role="status" className="m-0 py-2 text-ink-2">
            Loading…
          </p>
        )}
        {reply && !reply.ok && (
          <p role="alert" className="m-0 py-2 text-ink-2">
            {reply.error === 'zendesk-reconnect' ? (
              <>
                {OPTION_ERRORS[reply.error]}{' '}
                <button
                  type="button"
                  onClick={onOpenConnections}
                  className="text-ink underline"
                >
                  Open Connections
                </button>
              </>
            ) : (
              (OPTION_ERRORS[reply.error] ?? reply.error)
            )}
          </p>
        )}
        {reply?.ok && !rows.length && (
          <p className="m-0 py-2 text-ink-2">{tab.empty}</p>
        )}
        {rows.map((row) => {
          const checked = row.added || selected.includes(row.key);
          return (
            <label
              key={row.key}
              className={`flex flex-none items-center gap-2.5 rounded-item px-2 py-1.5 ${row.added ? 'opacity-45' : 'hover:bg-hover'}`}
            >
              <input
                type="checkbox"
                className="accent-ink"
                checked={checked}
                disabled={row.added || (!checked && full)}
                onChange={() =>
                  setSelected((keys) =>
                    checked
                      ? keys.filter((key) => key !== row.key)
                      : [...keys, row.key],
                  )
                }
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{row.name}</span>
                <span className="block text-meta text-ink-3">{row.detail}</span>
              </span>
              {row.added && <span className="text-meta">Added</span>}
            </label>
          );
        })}
      </div>

      {full && (
        <p className="mt-2 mb-0 text-meta text-ink-2">
          Up to {MAX_SOURCES} sources.
        </p>
      )}
      <div className="mt-4 flex items-center gap-2">
        <p className="m-0 flex-1 text-meta text-ink-3">
          Uses the {tab.name} connection from Settings → Connections.
        </p>
        <Button kind="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={!n}
          onClick={() =>
            onAdd(
              rows
                .filter((row) => selected.includes(row.key))
                .map((row) => row.source),
            )
          }
        >
          {n ? `Add ${n} source${n === 1 ? '' : 's'}` : 'Add'}
        </Button>
      </div>
    </Modal>
  );
}
