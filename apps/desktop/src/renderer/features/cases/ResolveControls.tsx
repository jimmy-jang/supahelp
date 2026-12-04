import { Button } from '../../components/Button';
import type { usePlaybooks } from '../playbooks/usePlaybooks';
import type { Case } from './types';

export function ResolveControls({
  kase,
  chatId,
  shared,
  documents,
  hasCreatedPlaybook,
  onOpenPlaybook,
}: {
  kase: Case;
  chatId?: string;
  shared: boolean;
  documents: ReturnType<typeof usePlaybooks>;
  hasCreatedPlaybook: boolean;
  onOpenPlaybook(id: string): void;
}) {
  const draft = documents.resolutions.find(
    (r) => r.caseId === kase.id && r.committed,
  );
  const books = documents.playbooks.filter((p) => p.published);
  const busy = documents.busy;
  return (
    <section
      aria-label="Resolve and Playbooks"
      className="space-y-2 border-b border-line pb-3 text-meta"
    >
      <span className="text-ok">Resolved</span>
      <Button
        kind="ghost"
        disabled={busy}
        onClick={() => void documents.run('reopenCase', { caseId: kase.id })}
      >
        Reopen case
      </Button>
      {!shared && draft && (
        <div className="flex flex-wrap gap-2">
          {books.some((p) => p.id === draft.playbookId) && (
            <Button
              kind="secondary"
              disabled={busy}
              onClick={() =>
                void documents
                  .run('draftCasePlaybook', {
                    id: draft.id,
                    playbookId: draft.playbookId,
                  })
                  .then((p) => {
                    if (p) onOpenPlaybook(p.id);
                  })
              }
            >
              Update used Playbook
            </Button>
          )}
          {!hasCreatedPlaybook && (
            <Button
              kind="secondary"
              disabled={busy}
              onClick={() =>
                void documents
                  .run('draftCasePlaybook', { id: draft.id })
                  .then((p) => {
                    if (p) onOpenPlaybook(p.id);
                  })
              }
            >
              Create Playbook from resolution
            </Button>
          )}
          {kase.ticket && (
            <Button
              kind="ghost"
              disabled={busy}
              onClick={() =>
                void documents.run('proposeResolutionNote', {
                  id: draft.id,
                  chatId,
                })
              }
            >
              Propose Zendesk internal note
            </Button>
          )}
        </div>
      )}
      {busy && (
        <div
          role="status"
          className="flex items-center justify-between text-meta"
        >
          <span className="shimmer">Checking and saving…</span>
          <Button kind="ghost" onClick={documents.cancel}>
            Cancel
          </Button>
        </div>
      )}
      {documents.error && (
        <p role="alert" className="text-bad">
          {documents.error}
        </p>
      )}
    </section>
  );
}
