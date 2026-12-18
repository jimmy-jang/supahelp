import type {
  PlaybookRecord,
  PublicationCommand,
  PublicationRef,
  PublicationResults,
  PublicationTarget,
  PublishedPlaybook,
} from '@supahelp/contracts/playbooks';
import { maskRequestText } from '@supahelp/contracts/sync';
import { useEffect, useRef, useState } from 'react';
import type { ContextStamp } from '../../../contracts/accounts';
import type { Reply } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { Modal } from '../../components/Modal';
import { useAccount } from '../accounts/AccountProvider';
import { PublishedPlaybookContent } from './PlaybookDoc';

const field =
  'w-full rounded-item border border-line bg-surface p-2 text-body text-ink focus-visible:outline-2 focus-visible:outline-busy';

function usePublication(context: ContextStamp) {
  const { isCurrent } = useAccount();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function run<T>(operation: () => Promise<Reply<T>>) {
    if (!isCurrent(context) || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const reply = await operation();
      if (!mounted.current || !isCurrent(context)) return;
      if (reply.ok) return reply.value;
      setError(reply.error);
    } catch {
      if (mounted.current && isCurrent(context))
        setError('Published Playbooks are unavailable. Try again.');
    } finally {
      pending.current = false;
      if (mounted.current && isCurrent(context)) setBusy(false);
    }
  }
  return {
    busy,
    error,
    run,
    request<C extends PublicationCommand>(command: C) {
      return run(() => window.supahelp.publication({ context, command }));
    },
  };
}

export function PublishedPlaybookLibrary({
  context,
  chatId,
  onClose,
}: {
  context: ContextStamp;
  chatId?: string;
  onClose(): void;
}) {
  const { request, run, busy, error } = usePublication(context);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PublicationResults['search']>();
  const [selected, setSelected] = useState<PublishedPlaybook>();
  async function search(text: string) {
    setSelected(undefined);
    setResults(undefined);
    const result = await request({ action: 'search', query: text });
    if (result) setResults(result);
  }
  useEffect(() => {
    void search('');
  }, []);
  async function open(ref: PublicationRef) {
    setSelected(undefined);
    const playbook = await request({ action: 'read', ref });
    if (playbook) setSelected(playbook);
  }
  return (
    <Modal title="Published Playbooks" onCancel={onClose}>
      {selected ? (
        <>
          <Button
            kind="ghost"
            onClick={() => void search(query)}
            disabled={busy}
          >
            Back to search
          </Button>
          <div className="mt-3">
            <PublishedPlaybookContent playbook={selected} />
          </div>
        </>
      ) : (
        <>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void search(query);
            }}
          >
            <input
              className={field}
              aria-label="Find published Playbooks"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              maxLength={2000}
            />
            <Button kind="secondary" type="submit" disabled={busy}>
              Search
            </Button>
          </form>
          {results?.items.length === 0 && <p>No published Playbooks found.</p>}
          <ul className="my-2 list-none p-0">
            {results?.items.map((item) => (
              <li key={item.ref.id}>
                <button
                  type="button"
                  className="w-full rounded-item px-2 py-2 text-left hover:bg-hover"
                  disabled={busy}
                  onClick={() => void open(item.ref)}
                >
                  <b className="block font-medium">{item.title}</b>
                  <span className="text-meta text-ink-2">
                    {item.maintainedBy} · Version {item.ref.version}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {results?.more && (
            <p className="text-meta text-ink-2">
              Search by title or topic to narrow the results.
            </p>
          )}
        </>
      )}
      {busy && (
        <p role="status" className="text-meta text-ink-2">
          Loading published Playbooks…
        </p>
      )}
      {error && (
        <p role="alert" className="text-meta text-bad">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button kind="ghost" onClick={onClose}>
          Close
        </Button>
        {chatId && selected && (
          <Button
            disabled={busy}
            onClick={() => {
              void run(() =>
                window.supahelp.setChatPublication({
                  context,
                  chatId,
                  ref: selected.ref,
                }),
              ).then((result) => {
                if (result === null) onClose();
              });
            }}
          >
            Attach this version
          </Button>
        )}
      </div>
    </Modal>
  );
}

export function ManagePublication({
  context,
  source,
  onClose,
}: {
  context: ContextStamp;
  source: PlaybookRecord;
  onClose(): void;
}) {
  const { request, busy, error } = usePublication(context);
  const [management, setManagement] = useState<PublicationResults['manage']>();
  const [title, setTitle] = useState(
    maskRequestText(source.published?.title ?? ''),
  );
  const [text, setText] = useState(() =>
    maskRequestText(
      (source.published?.markdown ?? '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'),
    ),
  );
  const [reviewed, setReviewed] = useState(false);
  const [withdraw, setWithdraw] = useState(false);
  const attempt = useRef({ draft: '', id: '' });
  const load = async () => {
    const result = await request({ action: 'manage', sourceId: source.id });
    if (result) setManagement(result);
  };
  useEffect(() => {
    void load();
  }, []);
  async function publish() {
    if (!reviewed || !source.securityGeneration) return;
    const draft = JSON.stringify([title, text]);
    if (attempt.current.draft !== draft)
      attempt.current = { draft, id: crypto.randomUUID() };
    const result = await request({
      action: 'publish',
      commandId: attempt.current.id,
      sourceId: source.id,
      sourceVersion: source.version,
      generation: source.securityGeneration,
      title,
      text,
      reviewed: true,
    });
    if (result) {
      attempt.current = { draft: '', id: '' };
      setReviewed(false);
      setManagement((old) => old && { ...old, current: result });
    }
  }
  const current = management?.current;
  return (
    <Modal title="Organization publication" onCancel={onClose}>
      {current && (
        <div className="mb-4 rounded-item border border-line p-3">
          <PublishedPlaybookContent playbook={current} />
          {withdraw ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                kind="danger"
                disabled={busy}
                onClick={() => {
                  void request({
                    action: 'withdraw',
                    sourceId: source.id,
                    ref: current.ref,
                  }).then((result) => {
                    if (result) {
                      setWithdraw(false);
                      setManagement((old) => old && { ...old, current: null });
                    }
                  });
                }}
              >
                Confirm withdrawal
              </Button>
              <Button kind="ghost" onClick={() => setWithdraw(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              kind="ghost"
              disabled={busy}
              onClick={() => setWithdraw(true)}
            >
              Withdraw publication
            </Button>
          )}
        </div>
      )}
      {!!management?.proposals.length && (
        <section aria-label="Improvement proposals" className="mb-4">
          <h3 className="m-0 font-medium">Improvement proposals</h3>
          <ul className="list-disc pl-5">
            {management.proposals.map((proposal, index) => (
              <li key={index} className="whitespace-pre-wrap wrap-anywhere">
                Version {proposal.version} · {proposal.text}
              </li>
            ))}
          </ul>
        </section>
      )}
      {management && !management.canPublish && (
        <p className="text-meta text-ink-2">
          New organization publications are unavailable.
        </p>
      )}
      {management?.canPublish && (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void publish();
          }}
        >
          <p className="m-0 text-ink-2">
            Review the text that everyone with an active organization seat can
            read. Remove customer information, private procedures, links and
            screenshots.
          </p>
          <label className="grid gap-1">
            Published title
            <input
              className={field}
              value={title}
              maxLength={120}
              required
              onChange={(event) => {
                setTitle(event.target.value);
                setReviewed(false);
              }}
            />
          </label>
          <label className="grid gap-1">
            Published text
            <textarea
              className={field}
              rows={8}
              required
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setReviewed(false);
              }}
            />
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={reviewed}
              onChange={(event) => setReviewed(event.target.checked)}
            />
            I reviewed this version for the organization audience.
          </label>
          <div>
            <Button
              type="submit"
              disabled={
                busy ||
                !reviewed ||
                !title.trim() ||
                !text.trim() ||
                text.length > 8000
              }
            >
              Publish to organization
            </Button>
          </div>
          {text.length > 8000 && (
            <p role="alert">Shorten the published text to 8,000 characters.</p>
          )}
        </form>
      )}
      {busy && (
        <p role="status" className="text-meta text-ink-2">
          Working…
        </p>
      )}
      {error && (
        <p role="alert" className="text-meta text-bad">
          {error}
        </p>
      )}
      <div className="mt-3 flex justify-end">
        <Button kind="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
}

export function PublicationProposal({
  context,
  target,
}: {
  context: ContextStamp;
  target: PublicationTarget;
}) {
  const { request, busy, error } = usePublication(context);
  const [items, setItems] = useState<PublicationResults['used']['items']>();
  const [ref, setRef] = useState<PublicationRef>();
  const [draft, setDraft] = useState('');
  const [review, setReview] = useState<string>();
  const [sent, setSent] = useState(false);
  if (!items)
    return (
      <>
        <Button
          kind="ghost"
          disabled={busy}
          onClick={() => {
            void request({ action: 'used', target }).then((result) => {
              if (result) setItems(result.items);
            });
          }}
        >
          Suggest a Playbook improvement
        </Button>
        {error && (
          <p role="alert" className="text-meta text-bad">
            {error}
          </p>
        )}
      </>
    );
  const available = items.filter(({ title, proposed }) => title && !proposed);
  return (
    <section aria-label="Suggest a Playbook improvement" className="grid gap-2">
      {sent && (
        <p role="status">Improvement sent to the Playbook maintainer.</p>
      )}
      {items.length === 0 && (
        <p>No organization Playbook versions were used.</p>
      )}
      {items.length > 0 && (
        <ul className="m-0 list-none p-0">
          {items.map((item) => (
            <li
              key={item.ref.id + '/' + item.ref.version}
              className="text-meta text-ink-2"
            >
              {item.title ?? 'Withdrawn Playbook'} · Version {item.ref.version}
              {item.proposed && ' · Improvement sent'}
            </li>
          ))}
        </ul>
      )}
      {available.length > 0 && (
        <label className="grid gap-1">
          Playbook version
          <select
            className={field}
            value={ref ? ref.id + '/' + ref.version : ''}
            onChange={(event) => {
              setRef(
                available.find(
                  (item) =>
                    item.ref.id + '/' + item.ref.version === event.target.value,
                )?.ref,
              );
              setDraft('');
              setReview(undefined);
            }}
          >
            <option value="">Choose a Playbook version</option>
            {available.map((item) => (
              <option
                key={item.ref.id + '/' + item.ref.version}
                value={item.ref.id + '/' + item.ref.version}
              >
                {item.title} · Version {item.ref.version}
              </option>
            ))}
          </select>
        </label>
      )}
      {ref &&
        (review === undefined ? (
          <>
            <label className="grid gap-1">
              Suggested improvement
              <textarea
                className={field}
                rows={3}
                value={draft}
                maxLength={2000}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            <div>
              <Button
                kind="secondary"
                disabled={!draft.trim()}
                onClick={() => setReview(maskRequestText(draft.trim()))}
              >
                Review suggestion
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="m-0 text-meta text-ink-2">
              Review what the Playbook maintainer will receive. Remove any
              customer or case details.
            </p>
            <p className="m-0 whitespace-pre-wrap wrap-anywhere">{review}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                kind="ghost"
                disabled={busy}
                onClick={() => setReview(undefined)}
              >
                Edit
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  void request({
                    action: 'propose',
                    target,
                    ref,
                    text: review,
                  }).then((result) => {
                    if (!result) return;
                    setItems((old) =>
                      old?.map((item) =>
                        item.ref.id === ref.id &&
                        item.ref.version === ref.version
                          ? { ...item, proposed: true }
                          : item,
                      ),
                    );
                    setRef(undefined);
                    setDraft('');
                    setReview(undefined);
                    setSent(true);
                  });
                }}
              >
                Send to maintainer
              </Button>
            </div>
          </>
        ))}
      {error && (
        <p role="alert" className="text-meta text-bad">
          {error}
        </p>
      )}
    </section>
  );
}
