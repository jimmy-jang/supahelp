import {
  CONNECTOR_DRAFT_TEXT_LIMIT,
  connectorDraftEditableFields,
  type ConnectorDraftTeam,
} from '../../../contracts/connector-draft';
import { useLinear } from '../settings/useLinear';
import { useEffect, useState } from 'react';
import type { ConnectorDraft } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { DecisionCard } from '../../components/DecisionCard';
import { ActionFields } from './ActionFields';
import { actionFields, toolTitle } from './action-fields';
import { useConnections } from '../settings/useConnections';

export function ConnectorDraftCard({
  chatId,
  draft,
  reviewError,
  busy,
  onConnections,
}: {
  chatId: string;
  draft: ConnectorDraft;
  reviewError?: string;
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
  const [edit, setEdit] = useState<{
    values: Record<string, string>;
    version: number;
  }>();
  const [teams, setTeams] = useState<ConnectorDraftTeam[]>([]);
  const { body, title, team } = connectorDraftEditableFields(draft);
  const fields = [title, body, team].filter((key) => key !== undefined);
  const editVersion = edit?.version;
  const changes = Object.fromEntries(
    Object.entries(edit?.values ?? {}).filter(
      ([key, value]) => value !== draft.parameters[key],
    ),
  );
  const canSave =
    Object.entries(changes).length > 0 &&
    Object.entries(changes).every(
      ([key, value]) => value.trim() || (key === body && key === 'description'),
    );

  useEffect(() => {
    if (editVersion === undefined || !team || !canReview) return;
    let active = true;
    void window.supahelp
      .getConnectorDraftTeams({ chatId, version: editVersion })
      .then((reply) => {
        if (active && reply.ok) setTeams(reply.value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [chatId, editVersion, team, canReview]);

  const save = async () => {
    if (!edit || busy || pending || !canSave) return;
    setPending(true);
    setError('');
    try {
      const result = await window.supahelp.editConnectorDraft({
        chatId,
        version: edit.version,
        changes,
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
      error={error || reviewError}
      actions={
        edit === undefined ? (
          <>
            {fields.length > 0 && (
              <Button
                kind="secondary"
                disabled={busy || pending}
                onClick={() => {
                  setError('');
                  setTeams([]);
                  setEdit({
                    values: Object.fromEntries(
                      fields.map((key) => [key, String(draft.parameters[key])]),
                    ),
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
              disabled={busy || pending || !canSave}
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
      <ActionFields
        fields={actionFields(
          draft.operation,
          draft.parameters,
          edit?.values,
          draft.connection,
        )}
        renderEditor={({ key, label }) => {
          if (!edit || !Object.hasOwn(edit.values, key)) return undefined;
          const value = edit.values[key];
          const change = (next: string) =>
            setEdit({ ...edit, values: { ...edit.values, [key]: next } });
          const control = {
            'aria-label': label,
            value,
            disabled: busy || pending,
            className:
              'w-full rounded-item border border-line bg-canvas px-2.5 py-1.5 focus-visible:outline-2 focus-visible:outline-busy',
          };
          if (key === team) {
            if (!canReview || !teams.length) return undefined;
            const original = String(draft.parameters[key]);
            return (
              <select
                {...control}
                onChange={(event) => change(event.target.value)}
              >
                {!teams.some((option) => option.value === original) && (
                  <option value={original}>{original || 'Current team'}</option>
                )}
                {teams.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            );
          }
          if (key === title)
            return (
              <input
                {...control}
                type="text"
                autoFocus
                maxLength={CONNECTOR_DRAFT_TEXT_LIMIT}
                onChange={(event) => change(event.target.value)}
              />
            );
          return (
            <textarea
              {...control}
              rows={6}
              autoFocus={!title}
              maxLength={CONNECTOR_DRAFT_TEXT_LIMIT}
              onChange={(event) => change(event.target.value)}
            />
          );
        }}
      />
    </DecisionCard>
  );
}
