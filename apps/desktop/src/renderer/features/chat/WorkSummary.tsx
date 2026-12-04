import type { ConnectionAction } from '../../../contracts/connections';
import { Button } from '../../components/Button';
import { DecisionCard } from '../../components/DecisionCard';
import { toolTitle } from './action-fields';

const status: Record<ConnectionAction['status'], string> = {
  pending: 'Needs approval',
  running: 'Running',
  verified: 'Verified',
  returned: 'Returned · verification unavailable',
  failed: 'Failed',
  unknown: 'Outcome unknown',
  cancelled: 'Cancelled',
  reviewed: 'Checked by you',
};

export function WorkSummary({
  items,
}: {
  items: { name: string; action: ConnectionAction }[];
}) {
  if (items.length < 2) return null;
  return (
    <DecisionCard title="Work summary" context="Recent actions in this chat">
      <ul className="m-0 list-none divide-y divide-line rounded-item border border-line p-0">
        {items.map(({ action, name }) => (
          <li
            key={action.id}
            className="flex flex-wrap items-center justify-between gap-2 p-2.5"
          >
            <div>
              <strong>{toolTitle(action.tool)}</strong>
              <p className="m-0 text-meta text-ink-2">
                {name} · {status[action.status]}
              </p>
            </div>
            <Button
              kind="secondary"
              onClick={() => {
                const card = document.querySelector<HTMLElement>(
                  `[data-connection-action-id="${CSS.escape(action.id)}"]`,
                );
                if (!card) return;
                card.tabIndex = -1;
                card.focus({ preventScroll: true });
                card.scrollIntoView({ block: 'nearest' });
              }}
            >
              View receipt
            </Button>
          </li>
        ))}
      </ul>
    </DecisionCard>
  );
}
