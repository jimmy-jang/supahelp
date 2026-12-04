import { useState } from 'react';
import type { ResolutionDraft } from '../../../contracts/playbooks';
import { Button } from '../../components/Button';
import type { usePlaybooks } from '../playbooks/usePlaybooks';
import type { Case } from './types';

export function ResolutionReview({
  kase,
  draft,
  chatId,
  offered,
  canConfirm,
  documents,
}: {
  kase: Case;
  draft: ResolutionDraft;
  chatId: string;
  offered: boolean;
  canConfirm: boolean;
  documents: ReturnType<typeof usePlaybooks>;
}) {
  const [reviewing, setReviewing] = useState(false);
  const expanded = offered || reviewing;
  const busy = documents.busy;
  const playbook = documents.playbooks.find(
    (book) => book.id === draft.playbookId,
  )?.published;
  const answer = (cancel: boolean) => {
    if (busy) return;
    void documents.run('confirmResolve', {
      id: draft.id,
      version: draft.version,
      chatId,
      cancel,
    });
  };
  return (
    <section
      aria-label="Resolution draft"
      className="flex flex-col gap-2.5 rounded-card bg-surface px-3.5 py-3 shadow-1"
    >
      <h2 className="m-0 text-body font-semibold">Resolution draft</h2>
      <p className="m-0 text-meta text-ink-2">
        Case #{kase.number} · {kase.title}
      </p>
      {expanded && (
        <>
          <p className="m-0 whitespace-pre-wrap break-words select-text">
            {draft.text}
          </p>
          {playbook && (
            <p className="m-0 text-meta text-ink-2">
              Playbook used <strong>{playbook.title}</strong>
            </p>
          )}
          <p className="m-0 text-meta text-ink-2">
            Confirming saves the resolution to the case and marks it resolved.
          </p>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          kind={expanded ? 'ghost' : 'secondary'}
          aria-expanded={expanded}
          disabled={busy && expanded}
          onClick={() => {
            setReviewing(!expanded);
            if (offered) answer(true);
          }}
        >
          {expanded ? 'Decide later' : 'Review draft'}
        </Button>
        {expanded && (
          <Button disabled={busy || !canConfirm} onClick={() => answer(false)}>
            Confirm Resolve
          </Button>
        )}
      </div>
    </section>
  );
}
