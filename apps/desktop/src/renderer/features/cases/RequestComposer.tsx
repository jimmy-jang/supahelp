import { maskRequestText } from '@supahelp/contracts/sync';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ContextStamp } from '../../../contracts/accounts';
import { caseEntryContent, type CaseRecord } from '../../../contracts/cases';
import { useAccount } from '../accounts/AccountProvider';
import type {
  RequestDestination,
  RequestDraft,
  RequestRoutingResult,
} from '../../../contracts/sync';
import { Button } from '../../components/Button';
import { Modal } from '../../components/Modal';

type Draft = {
  kind: RequestDraft['kind'];
  destinationId: string;
  assigneeId: string;
  title: string;
  brief: string;
  selected: string[];
  due: string;
  preview?: RequestDraft;
  attempted?: boolean;
  appliedSuggestion?: { destinationId: string; evidenceKey: string };
};

const empty: Draft = {
  kind: 'work',
  destinationId: '',
  assigneeId: '',
  title: '',
  brief: '',
  selected: [],
  due: '',
};

// Keep unsent text in this window's memory and scope it to the case authority.
const drafts = new Map<string, Draft>();
const field =
  'w-full rounded-item border border-line bg-surface px-2.5 py-1.5 text-body text-ink';

export function RequestComposer({
  context,
  record,
  destinations,
  initialDestinationId,
  onClose,
  onSent,
  onRefresh,
}: {
  context: ContextStamp;
  record: CaseRecord;
  destinations: RequestDestination[];
  initialDestinationId: string;
  onClose: () => void;
  onSent: () => void;
  onRefresh: () => Promise<void>;
}) {
  const draftKey = JSON.stringify([
    context.accountId,
    record.workspaceId,
    record.id,
    record.ownerRevision ?? 0,
    record.securityGeneration ?? 0,
  ]);
  const { isCurrent } = useAccount();
  const [routing, setRouting] = useState<{
    key: string;
    directory: RequestDestination[];
    result?: RequestRoutingResult;
    error?: boolean;
  }>();
  const [suggesting, setSuggesting] = useState(false);
  const [draft, setDraft] = useState(() => {
    const saved = drafts.get(draftKey) ?? empty;
    if (saved.attempted || saved.destinationId === initialDestinationId)
      return saved;
    return {
      ...saved,
      destinationId: initialDestinationId,
      assigneeId: '',
      preview: undefined,
      appliedSuggestion: undefined,
    };
  });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const requestKind = useRef<HTMLSelectElement>(null);
  const findings = useMemo(
    () =>
      record.entries
        .filter((entry) => entry.section === 'findings' && !entry.systemOwned)
        .map((entry) => ({
          id: entry.id,
          text: maskRequestText(caseEntryContent(entry).trim()),
        }))
        .filter(({ text }) => text.length > 0 && text.length <= 1000),
    [record.entries],
  );
  const evidence = findings.filter(({ id }) => draft.selected.includes(id));
  const routeEvidence = [
    draft.title,
    draft.brief,
    ...evidence.map(({ text }) => text),
  ]
    .map((text) => maskRequestText(text.trim()))
    .filter(Boolean);
  const evidenceKey = JSON.stringify(routeEvidence);
  const currentRouting =
    routing?.directory === destinations ? routing : undefined;
  const receivingTeams = currentRouting?.result?.destinations ?? destinations;
  const suggestion =
    currentRouting?.key === evidenceKey
      ? currentRouting.result?.suggestions[0]
      : undefined;
  const suggestedTeam =
    suggestion &&
    receivingTeams.find(({ id }) => id === suggestion.destinationId);
  const destination = receivingTeams.find(
    ({ id }) => id === draft.destinationId,
  );
  const suggestionAccepted =
    draft.appliedSuggestion?.destinationId === draft.destinationId &&
    draft.appliedSuggestion.evidenceKey === evidenceKey;
  const appliedCurrentSuggestion =
    suggestionAccepted && draft.destinationId === suggestedTeam?.id;
  async function suggest() {
    if (suggesting) return;
    setSuggesting(true);
    setRouting(undefined);
    try {
      const reply = await window.supahelp.suggestRequestRoutes(context, {
        caseId: record.id,
        evidence: routeEvidence,
      });
      if (!isCurrent(context)) return;
      setRouting(
        reply.ok
          ? { key: evidenceKey, directory: destinations, result: reply.value }
          : { key: evidenceKey, directory: destinations, error: true },
      );
    } catch {
      if (isCurrent(context))
        setRouting({ key: evidenceKey, directory: destinations, error: true });
    } finally {
      if (isCurrent(context)) setSuggesting(false);
    }
  }
  const audience =
    destination?.responders.filter(
      ({ id }) => !draft.assigneeId || id === draft.assigneeId,
    ) ?? [];
  const { preview, attempted } = draft;
  const reviewing = !!preview;
  useEffect(() => {
    if (reviewing) reviewHeading.current?.focus();
    else requestKind.current?.focus();
  }, [reviewing]);

  function save(next: Draft) {
    drafts.set(draftKey, next);
    setDraft(next);
  }

  function update(changes: Partial<Draft>) {
    save({
      ...draft,
      ...(changes.destinationId !== undefined ||
      changes.title !== undefined ||
      changes.brief !== undefined ||
      changes.selected !== undefined
        ? { appliedSuggestion: undefined }
        : {}),
      ...changes,
      preview: undefined,
      attempted: false,
    });
    setError('');
  }

  function review(event: FormEvent) {
    event.preventDefault();
    if (
      !destination ||
      audience.length === 0 ||
      !draft.title.trim() ||
      !draft.brief.trim()
    )
      return;
    const dueAt = draft.due ? new Date(draft.due) : undefined;
    if (dueAt && !Number.isFinite(dueAt.getTime())) {
      setError('Choose a valid due date and time.');
      return;
    }
    save({
      ...draft,
      preview: {
        commandId: crypto.randomUUID(),
        workspaceId: record.workspaceId,
        caseId: record.id,
        ownerRevision: record.ownerRevision ?? 0,
        destinationId: destination.id,
        audience: audience.map(({ id }) => id),
        ...(draft.assigneeId && { assigneeId: draft.assigneeId }),
        kind: draft.kind,
        title: maskRequestText(draft.title.trim()),
        brief: maskRequestText(draft.brief.trim()),
        evidence: evidence.map(({ text }) => text),
        ...(dueAt && { dueAt: dueAt.toISOString() }),
        ...(suggestionAccepted && { suggestionAccepted: true }),
      },
    });
  }

  async function send() {
    if (!preview || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError('');
    save({ ...draft, attempted: true });
    try {
      const result = await window.supahelp.createRequest(context, preview);
      if (!result.ok) {
        setError(result.error);
        if (
          result.error ===
          'The receiving team changed. Review the new audience.'
        ) {
          save({
            ...draft,
            assigneeId: '',
            preview: undefined,
            attempted: false,
          });
          setRouting(undefined);
          await onRefresh();
        }
        return;
      }
      drafts.delete(draftKey);
      onSent();
    } catch {
      setError(
        'Delivery could not be confirmed. Retry to check the same request.',
      );
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return (
    <Modal
      title={preview ? 'Review request' : 'Send to another team'}
      onCancel={() => {
        if (!inFlight.current) onClose();
      }}
    >
      {preview ? (
        <div className="grid gap-3">
          <div>
            <h3
              ref={reviewHeading}
              tabIndex={-1}
              className="m-0 text-body font-semibold"
            >
              {destination?.name ?? 'Receiving team'}
            </h3>
            <p className="my-1 text-meta text-ink-2">
              {preview.kind === 'work' ? 'Assign work' : 'Ask a question'}
              {preview.dueAt &&
                ` · Due ${new Date(preview.dueAt).toLocaleString()}`}
            </p>
            <p className="my-1 text-meta text-ink-2">
              Recipients:{' '}
              {preview.audience
                .map(
                  (id) =>
                    audience.find((person) => person.id === id)?.name ??
                    'Unavailable responder',
                )
                .join(', ')}
            </p>
          </div>
          <div className="grid gap-2 rounded-card bg-sunk p-3 wrap-anywhere">
            <b>{preview.title}</b>
            <p className="m-0 whitespace-pre-wrap">{preview.brief}</p>
            {preview.evidence.length > 0 && (
              <ul className="m-0 grid list-disc gap-2 pl-4">
                {preview.evidence.map((excerpt, index) => (
                  <li
                    key={preview.commandId + index}
                    className="whitespace-pre-wrap"
                  >
                    {excerpt}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <p className="m-0 text-meta text-ink-2">
            Check that the text contains no customer names, addresses or private
            details.
          </p>
          {error && (
            <p role="alert" className="m-0 text-meta text-bad">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button kind="ghost" disabled={sending} onClick={onClose}>
              Close
            </Button>
            {!attempted && (
              <Button kind="secondary" onClick={() => update({})}>
                Edit
              </Button>
            )}
            <Button disabled={sending} onClick={() => void send()}>
              {sending
                ? 'Sending…'
                : attempted
                  ? 'Retry same request'
                  : 'Send request'}
            </Button>
          </div>
        </div>
      ) : (
        <form className="grid gap-3" onSubmit={review}>
          {receivingTeams.length === 0 && (
            <p role="status" className="m-0 text-meta text-ink-2">
              No receiving team is currently available.
            </p>
          )}
          <label className="grid gap-1">
            Request type
            <select
              ref={requestKind}
              className={field}
              value={draft.kind}
              onChange={(event) =>
                update({
                  kind: event.target.value === 'question' ? 'question' : 'work',
                })
              }
            >
              <option value="work">Assign work</option>
              <option value="question">Ask a question</option>
            </select>
          </label>
          <label className="grid gap-1">
            Receiving team
            <select
              className={field}
              required
              value={draft.destinationId}
              onChange={(event) =>
                update({ destinationId: event.target.value, assigneeId: '' })
              }
            >
              <option value="">Choose a team</option>
              {receivingTeams.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          {destination && (
            <>
              <p className="m-0 text-meta text-ink-2">
                {destination.description}
              </p>
              <label className="grid gap-1">
                Assign to
                <select
                  className={field}
                  value={draft.assigneeId}
                  onChange={(event) =>
                    update({ assigneeId: event.target.value })
                  }
                >
                  <option value="">Team queue</option>
                  {destination.responders.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label className="grid gap-1">
            Request title
            <input
              className={field}
              required
              maxLength={100}
              value={draft.title}
              onChange={(event) => update({ title: event.target.value })}
            />
          </label>
          <label className="grid gap-1">
            Brief
            <textarea
              className={field}
              rows={4}
              required
              maxLength={8000}
              value={draft.brief}
              onChange={(event) => update({ brief: event.target.value })}
            />
          </label>
          {findings.length > 0 && (
            <details>
              <summary className="cursor-pointer">
                Choose findings to share
              </summary>
              <div className="mt-2 grid max-h-40 gap-2 overflow-y-auto">
                {findings.map(({ id, text }) => (
                  <label
                    key={id}
                    className="flex items-start gap-2 wrap-anywhere"
                  >
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={draft.selected.includes(id)}
                      disabled={
                        !draft.selected.includes(id) && evidence.length >= 8
                      }
                      onChange={(event) =>
                        update({
                          selected: event.target.checked
                            ? [...draft.selected, id]
                            : draft.selected.filter((item) => item !== id),
                        })
                      }
                    />
                    <span>{text}</span>
                  </label>
                ))}
              </div>
              {evidence.length > 0 && (
                <div className="mt-2">
                  <Button
                    kind="secondary"
                    onClick={() =>
                      update({
                        brief: evidence
                          .map(({ text }) => text)
                          .join('\n\n')
                          .slice(0, 8000),
                      })
                    }
                  >
                    Draft brief from findings
                  </Button>
                </div>
              )}
            </details>
          )}
          {destinations.some(
            ({ suggestionsEnabled }) => suggestionsEnabled,
          ) && (
            <section aria-label="Routing suggestions" className="grid gap-2">
              <div>
                <Button
                  kind="secondary"
                  disabled={suggesting || routeEvidence.length === 0}
                  onClick={() => void suggest()}
                >
                  {suggesting
                    ? 'Checking receiving teams…'
                    : 'Suggest a receiving team'}
                </Button>
              </div>
              {suggestion && suggestedTeam && (
                <div className="grid gap-2 rounded-card bg-sunk p-3">
                  <b>{suggestedTeam.name}</b>
                  <ul className="m-0 list-disc space-y-1 pl-4 text-meta text-ink-2 wrap-anywhere">
                    {suggestion.evidence.map((item) => (
                      <li key={item.kind}>
                        {item.kind === 'directory'
                          ? 'Team description'
                          : item.kind === 'publication'
                            ? `Published Playbook v${item.ref.version}`
                            : 'Returned request'}{' '}
                        · {item.text}
                        <span className="block">
                          Matches {item.matchedTerms.join(', ')}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div>
                    <Button
                      kind="secondary"
                      disabled={appliedCurrentSuggestion}
                      onClick={() => {
                        update({
                          destinationId: suggestedTeam.id,
                          assigneeId: '',
                          appliedSuggestion: {
                            destinationId: suggestedTeam.id,
                            evidenceKey,
                          },
                        });
                      }}
                    >
                      {appliedCurrentSuggestion
                        ? 'Suggested team selected'
                        : 'Use suggested team'}
                    </Button>
                  </div>
                </div>
              )}
              {currentRouting?.key === evidenceKey && !suggestedTeam && (
                <p role="status" className="m-0 text-meta text-ink-2">
                  {currentRouting.error
                    ? 'Suggestions are unavailable. Choose a receiving team.'
                    : 'No clear match. Choose a receiving team.'}
                </p>
              )}
            </section>
          )}
          <label className="grid gap-1">
            Due date and time (optional)
            <input
              type="datetime-local"
              className={field}
              value={draft.due}
              onChange={(event) => update({ due: event.target.value })}
            />
          </label>
          {error && (
            <p role="alert" className="m-0 text-meta text-bad">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button kind="ghost" onClick={onClose}>
              Close
            </Button>
            <Button type="submit" disabled={!destination || !audience.length}>
              Review request
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
