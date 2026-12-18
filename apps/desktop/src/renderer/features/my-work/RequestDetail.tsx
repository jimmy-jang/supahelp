import { maskRequestText } from '@supahelp/contracts/sync';
import { useEffect, useRef, useState } from 'react';
import type { ContextStamp } from '../../../contracts/accounts';
import type {
  RequestCommand,
  RequestDestination,
  RequestView,
} from '../../../contracts/sync';
import { Button } from '../../components/Button';
import { PublicationProposal } from '../playbooks/PublishedPlaybooks';
import { Modal } from '../../components/Modal';

const actionLabels = {
  claim: 'Claim request',
  release: 'Release to queue',
  clarify: 'Ask for clarification',
  answer: 'Send clarification',
  return: 'Return outcome',
  cancel: 'Cancel request',
  redirect: 'Redirect request',
} satisfies Record<RequestCommand['action'], string>;

const stateLabels = {
  queued: 'In queue',
  claimed: 'Claimed',
  'needs-information': 'Waiting for clarification',
  returned: 'Returned',
  cancelled: 'Cancelled',
} satisfies Record<RequestView['state'], string>;

type MessageAction = 'clarify' | 'answer' | 'return' | 'redirect';

export function RequestDetail({
  context,
  id,
  canWrite,
  close,
  changed,
  review,
  openInvestigation,
}: {
  context: ContextStamp;
  id: string;
  canWrite: boolean;
  close: () => void;
  changed: () => void;
  review?: (view: RequestView) => Promise<boolean>;
  openInvestigation?: (view: RequestView) => Promise<boolean>;
}) {
  const [request, setRequest] = useState<RequestView>();
  const [error, setError] = useState('');
  const [messageAction, setMessageAction] = useState<MessageAction>();
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<string>();
  const [destinations, setDestinations] = useState<RequestDestination[]>([]);
  const [destinationId, setDestinationId] = useState('');
  const destination = destinations.find((item) => item.id === destinationId);
  const [pending, setPending] = useState<RequestCommand>();
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const running = useRef(false);
  const messagesHeading = useRef<HTMLHeadingElement>(null);

  async function load() {
    try {
      const reply = await window.supahelp.getTeamRequest(context, id);
      if (mounted.current) {
        setRequest(reply.ok ? reply.value : undefined);
        setError(reply.ok ? '' : reply.error);
      }
    } catch {
      if (mounted.current) {
        setRequest(undefined);
        setError(
          'This request could not be loaded. Try again when you’re online.',
        );
      }
    }
  }

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
    // My Work keys this modal to the request and workspace generation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (preview !== undefined) messagesHeading.current?.focus();
  }, [preview]);

  async function run(command: RequestCommand) {
    if (!request || running.current || !canWrite) return;
    running.current = true;
    setPending(command);
    setBusy(true);
    setError('');
    try {
      const reply = await window.supahelp.transitionTeamRequest(
        context,
        id,
        command,
      );
      if (!mounted.current) return;
      if (!reply.ok) {
        setError(reply.error);
        if (
          reply.error === 'The receiving team changed. Review the new audience.'
        ) {
          setPending(undefined);
          setPreview(undefined);
          await fetchDestinations();
        }
        if (
          reply.error === 'This request changed. Refresh before continuing.'
        ) {
          setPending(undefined);
          await load();
          changed();
        }
        return;
      }
      if (reply.value === null) {
        changed();
        close();
        return;
      }
      setRequest(reply.value);
      setPending(undefined);
      setPreview(undefined);
      setMessageAction(undefined);
      setMessage('');
      changed();
    } catch {
      if (mounted.current)
        setError('The update could not be confirmed. Retry the same update.');
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function commit(action: RequestCommand['action'], text?: string) {
    if (!request) return;
    const command = {
      commandId: crypto.randomUUID(),
      expectedVersion: request.version,
    };
    if (action === 'claim' || action === 'release' || action === 'cancel') {
      void run({ ...command, action });
    } else if (action === 'redirect' && text && destination) {
      void run({
        ...command,
        action,
        message: text,
        destinationId: destination.id,
        audience: destination.responders.map(({ id }) => id),
      });
    } else if (action !== 'redirect' && text) {
      void run({ ...command, action, message: text });
    }
  }

  async function fetchDestinations() {
    try {
      const reply = await window.supahelp.listRequestDestinations(context, id);
      if (!mounted.current) return;
      setDestinations(reply.ok ? reply.value : []);
      if (!reply.ok) setError(reply.error);
    } catch {
      if (mounted.current) setError('Receiving teams could not be loaded.');
    }
  }

  function compose(action: MessageAction) {
    setMessageAction(action);
    setMessage('');
    setPreview(undefined);
    setError('');
    if (action === 'redirect') {
      setDestinationId('');
      void fetchDestinations();
    }
  }

  const isOwner = request?.relationship === 'owner';
  const active =
    request &&
    ['queued', 'claimed', 'needs-information'].includes(request.state);
  const messages: [string, string | undefined][] = [
    ['Clarification requested', request?.question],
    ['Clarification from the case owner', request?.answer],
    ['Routing reason', request?.routingNote],
    ['Outcome', request?.outcome],
  ];

  return (
    <Modal
      title={request?.title ?? 'Team request'}
      onCancel={() => {
        if (!running.current) close();
      }}
    >
      {!request && !error && <p role="status">Loading request…</p>}
      {request && (
        <div className="grid gap-3">
          <p className="m-0 text-meta text-ink-2">
            {request.kind === 'work' ? 'Work request' : 'Question'} ·{' '}
            {stateLabels[request.state]}
          </p>
          <p className="m-0 whitespace-pre-wrap wrap-anywhere">
            {request.brief}
          </p>
          {request.evidence.length > 0 && (
            <ul className="m-0 grid list-disc gap-2 pl-4">
              {request.evidence.map((excerpt, index) => (
                <li
                  key={id + index}
                  className="whitespace-pre-wrap wrap-anywhere"
                >
                  {excerpt}
                </li>
              ))}
            </ul>
          )}
          {messages.flatMap(([label, text]) =>
            text ? (
              <div key={label} className="rounded-item bg-sunk p-3">
                <b>{label}</b>
                <p className="m-0 whitespace-pre-wrap wrap-anywhere">{text}</p>
              </div>
            ) : (
              []
            ),
          )}
          {messageAction && (
            <div className="grid gap-2 rounded-item border border-line p-3">
              {preview === undefined ? (
                <>
                  {messageAction === 'redirect' && (
                    <label className="grid gap-1">
                      Receiving team
                      <select
                        className="rounded-item border border-line bg-surface p-2"
                        value={destinationId}
                        onChange={(event) =>
                          setDestinationId(event.target.value)
                        }
                      >
                        <option value="">Choose a team</option>
                        {destinations.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="grid gap-1">
                    {messageAction === 'redirect'
                      ? 'Reason for redirecting'
                      : actionLabels[messageAction]}
                    <textarea
                      className="w-full rounded-item border border-line bg-surface p-2 text-body text-ink"
                      rows={4}
                      maxLength={8000}
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                    />
                  </label>
                  <div className="flex justify-end gap-2">
                    <Button
                      kind="ghost"
                      onClick={() => setMessageAction(undefined)}
                    >
                      Back
                    </Button>
                    <Button
                      disabled={
                        !message.trim() ||
                        !canWrite ||
                        (messageAction === 'redirect' && !destination)
                      }
                      onClick={() =>
                        setPreview(maskRequestText(message.trim()))
                      }
                    >
                      Review message
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <h3
                    ref={messagesHeading}
                    tabIndex={-1}
                    className="m-0 text-body font-semibold"
                  >
                    Review message
                  </h3>
                  {messageAction === 'redirect' && destination && (
                    <p className="m-0 text-meta text-ink-2">
                      {destination.name} receives the brief, selected findings
                      and reason. Recipients:{' '}
                      {destination.responders
                        .map(({ name }) => name)
                        .join(', ')}
                    </p>
                  )}
                  <p className="m-0 whitespace-pre-wrap wrap-anywhere">
                    {preview}
                  </p>
                  <p className="m-0 text-meta text-ink-2">
                    Check that the text contains no names, addresses or private
                    details.
                  </p>
                  {!pending && (
                    <div className="flex justify-end gap-2">
                      <Button
                        kind="ghost"
                        onClick={() => setPreview(undefined)}
                      >
                        Edit
                      </Button>
                      <Button
                        disabled={
                          !canWrite || !preview.trim() || preview.length > 8000
                        }
                        onClick={() => commit(messageAction, preview)}
                      >
                        {actionLabels[messageAction]}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
          {!messageAction && !pending && canWrite && (
            <div className="flex flex-wrap gap-2">
              {isOwner ? (
                <>
                  {request.state === 'needs-information' && (
                    <Button onClick={() => compose('answer')}>
                      Send clarification
                    </Button>
                  )}
                  {request.state === 'returned' && review && (
                    <Button
                      disabled={busy}
                      onClick={async () => {
                        if (running.current) return;
                        running.current = true;
                        setBusy(true);
                        try {
                          if (await review(request)) close();
                          else if (mounted.current)
                            setError('The review could not be saved.');
                        } finally {
                          running.current = false;
                          if (mounted.current) setBusy(false);
                        }
                      }}
                    >
                      Mark outcome reviewed
                    </Button>
                  )}
                  {active && (
                    <Button
                      kind="secondary"
                      onClick={() => compose('redirect')}
                    >
                      Redirect request
                    </Button>
                  )}
                  {active && (
                    <Button
                      kind="secondary"
                      disabled={busy}
                      onClick={() => commit('cancel')}
                    >
                      Cancel request
                    </Button>
                  )}
                </>
              ) : (
                <>
                  {request.state === 'queued' && (
                    <Button onClick={() => commit('claim')}>
                      Claim request
                    </Button>
                  )}
                  {request.state === 'claimed' && (
                    <>
                      {openInvestigation && (
                        <Button
                          disabled={busy}
                          onClick={async () => {
                            if (running.current) return;
                            running.current = true;
                            setBusy(true);
                            try {
                              if (
                                !(await openInvestigation(request)) &&
                                mounted.current
                              )
                                setError(
                                  'The investigation chat could not be opened.',
                                );
                            } finally {
                              running.current = false;
                              if (mounted.current) setBusy(false);
                            }
                          }}
                        >
                          Open investigation
                        </Button>
                      )}
                      <Button onClick={() => compose('return')}>
                        Return outcome
                      </Button>
                      <Button
                        kind="secondary"
                        onClick={() => compose('clarify')}
                      >
                        Ask for clarification
                      </Button>
                      <Button
                        kind="secondary"
                        onClick={() => compose('redirect')}
                      >
                        Redirect request
                      </Button>
                    </>
                  )}
                  {active && request.state !== 'queued' && (
                    <Button kind="ghost" onClick={() => commit('release')}>
                      Release to queue
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          {canWrite &&
            !isOwner &&
            request.state === 'returned' &&
            context.context.kind === 'team' &&
            request.destinationId === context.context.workspaceId && (
              <PublicationProposal
                context={context}
                target={{ kind: 'request', id }}
              />
            )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-meta text-bad">
          {error}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        {!request && error && (
          <Button kind="secondary" onClick={() => void load()}>
            Retry
          </Button>
        )}
        {pending && (
          <Button
            disabled={busy || !canWrite}
            onClick={() => void run(pending)}
          >
            {busy ? 'Saving…' : 'Retry same update'}
          </Button>
        )}
        <Button kind="ghost" disabled={busy} onClick={close}>
          Close
        </Button>
      </div>
    </Modal>
  );
}
