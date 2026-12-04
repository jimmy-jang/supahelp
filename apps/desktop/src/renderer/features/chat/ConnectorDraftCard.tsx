import { connectorDraftTextField } from '../../../contracts/connector-draft';
import { useLinear } from '../settings/useLinear';
import { useState } from 'react';
import type { ConnectorDraft } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { DecisionCard } from '../../components/DecisionCard';
import { ActionFields } from './ActionFields';
import { actionFields, toolTitle } from './action-fields';
import { useConnections } from '../settings/useConnections';

export function ConnectorDraftCard({
  chatId,
  draft,
  busy,
  onConnections,
}: {
  chatId: string;
  draft: ConnectorDraft;
  busy: boolean;
  onConnections(): void;
}) {
  const { snapshot } = useConnections();
  const linear = useLinear().snapshot;
  const connection =
    draft.connection === 'linear'
      ? linear
      : snapshot?.connections.find((item) => item.id === draft.connection);
  const canReview =
    connection?.state === 'connected' &&
    connection.tools.some(
      (tool) => tool.name === draft.operation && !tool.readOnly,
    );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<{ body: string; version: number }>();
  const field = connectorDraftTextField(draft.parameters);
  const save = async () => {
    if (edit === undefined || pending) return;
    setPending(true);
    setError('');
    try {
      const result = await window.supahelp.editConnectorDraft({
        chatId,
        ...edit,
      });
      if (result.ok) setEdit(undefined);
      else setError(result.error);
    } catch {
      setError('The draft could not be saved.');
    } finally {
      setPending(false);
    }
  };
  return (
    <DecisionCard
      title={`${toolTitle(draft.operation)} draft`}
      context={draft.destination}
      status="Draft"
      busy={pending}
      error={error}
      actions={
        edit === undefined ? (
          <>
            {field && (
              <Button
                kind="secondary"
                disabled={busy || pending}
                onClick={() => {
                  setError('');
                  setEdit({
                    body: String(draft.parameters[field]),
                    version: draft.version,
                  });
                }}
              >
                Edit draft
              </Button>
            )}
            {canReview ? (
              <Button
                disabled={busy || pending}
                onClick={async () => {
                  if (pending) return;
                  setPending(true);
                  setError('');
                  try {
                    const result = await window.supahelp.reviewConnectorDraft({
                      chatId,
                      version: draft.version,
                    });
                    if (!result.ok) setError(result.error);
                  } catch {
                    setError(
                      'The draft could not be reviewed. Check the connector and try again.',
                    );
                  } finally {
                    setPending(false);
                  }
                }}
              >
                Review action
              </Button>
            ) : (
              snapshot && (
                <Button onClick={onConnections}>Open Connections</Button>
              )
            )}
          </>
        ) : (
          <>
            <Button
              disabled={busy || pending || !edit.body.trim()}
              onClick={() => void save()}
            >
              Save draft
            </Button>
            <Button
              kind="secondary"
              disabled={pending}
              onClick={() => setEdit(undefined)}
            >
              Cancel
            </Button>
          </>
        )
      }
    >
      {edit !== undefined && (
        <textarea
          aria-label="Draft text"
          rows={6}
          className="w-full rounded-item border border-line bg-canvas p-2.5"
          value={edit.body}
          maxLength={12000}
          onChange={(event) => setEdit({ ...edit, body: event.target.value })}
        />
      )}
      <ActionFields fields={actionFields(draft.operation, draft.parameters)} />
    </DecisionCard>
  );
}
