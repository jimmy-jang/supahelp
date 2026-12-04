import { useLinear } from '../settings/useLinear';
import { useConnections } from '../settings/useConnections';
import { toolTitle } from './action-fields';
import { useState } from 'react';
import type { Conversation, ZendeskEvidence } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { DecisionCard } from '../../components/DecisionCard';
import { useZendesk } from '../settings/useZendesk';

export function ChatEvidence({
  chatId,
  records,
  checks = [],
}: {
  chatId: string;
  records: ZendeskEvidence[];
  checks?: Conversation['connectorChecks'];
}) {
  const { snapshot } = useZendesk();
  const [error, setError] = useState('');
  const catalog = useConnections().snapshot;
  const linear = useLinear().snapshot;
  const visible =
    snapshot?.state === 'connected'
      ? records.filter((record) => record.site === snapshot.site)
      : [];
  const names = new Map(
    catalog?.connections
      .filter((item) => item.state === 'connected')
      .map((item) => [item.id, item.name]),
  );
  if (linear?.state === 'connected') names.set('linear', 'Linear');
  const checked = checks.filter(({ connector }) => names.has(connector));
  if (!visible.length && !checked.length) return null;
  return (
    <DecisionCard
      title="Evidence"
      context="Connector reads in this chat"
      error={error}
    >
      <ul className="m-0 list-none divide-y divide-line rounded-item border border-line p-0">
        {checked.map((entry) => (
          <li key={`${entry.connector}/${entry.tool}`} className="p-2.5">
            <strong>
              {names.get(entry.connector)} · {toolTitle(entry.tool)}
            </strong>
            <p className="m-0 text-meta text-ink-2">
              Read returned {new Date(entry.checkedAt).toLocaleString()}
            </p>
          </li>
        ))}
        {visible.map((record) => (
          <li
            key={record.ticketId}
            className="flex flex-wrap items-start justify-between gap-2 p-2.5"
          >
            <div className="min-w-0 break-words">
              <strong>Zendesk #{record.ticketId}</strong>
              <p className="m-0 text-meta text-ink-2">
                Checked {new Date(record.checkedAt).toLocaleString()}
              </p>
            </div>
            <Button
              kind="secondary"
              onClick={async () => {
                setError('');
                const reply = await window.supahelp
                  .openChatEvidence({ chatId, ticketId: record.ticketId })
                  .catch(() => undefined);
                if (!reply?.ok)
                  setError(
                    'Could not open the ticket. Check your Zendesk access.',
                  );
              }}
            >
              Open ticket
            </Button>
          </li>
        ))}
      </ul>
    </DecisionCard>
  );
}
