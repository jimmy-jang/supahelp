import {
  useLayoutEffect,
  useEffect,
  useCallback,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import type {
  RequestQueueMetrics,
  RequestQueuePage,
  RequestView,
  WorkBucket,
  WorkReason,
  WorkRow,
} from '@supahelp/contracts/sync';
import type { ContextStamp } from '../../../contracts/accounts';
import { useAccount } from '../accounts/AccountProvider';
import { formatDuration } from '../insights/insightsModel';
import { Modal } from '../../components/Modal';
import { OwnershipTransfers } from '../cases/OwnershipTransfers';
import { RequestDetail } from './RequestDetail';
import { formatDateTime } from '../../app/formatDate';
import type { useMyWork } from './useMyWork';

export const workTabs = {
  'needs-me': 'Needs me',
  waiting: 'Waiting',
  following: 'Following',
  completed: 'Completed',
} satisfies Record<WorkBucket, string>;

const reasonLabels = {
  question: 'Question for you',
  'returned-answer': 'Answer ready to review',
  'returned-request': 'Team outcome ready to review',
  'request-clarification': 'Team needs clarification',
  'customer-reply': 'New customer reply',
  'waiting-request': 'Waiting on another team',
  'follow-up': 'Follow-up due',
  'owner-review': 'Ready for your review',
  approval: 'Needs approval',
  owned: 'Assigned to you',
  'waiting-question': 'Waiting for an answer',
  'waiting-customer': 'Waiting for the customer',
  'waiting-engineering': 'Waiting for engineering',
  automation: 'Supahelp is working on it',
  following: 'Following',
  completed: 'Completed',
} satisfies Record<WorkReason['kind'], string>;

const actionClass =
  'rounded-item px-2 py-1 text-meta text-ink-2 hover:bg-hover disabled:opacity-60';

function dateInputValue(value: string | undefined) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function FollowUp({
  row,
  disabled,
  save,
}: {
  row: WorkRow;
  disabled: boolean;
  save: (dueAt: string | null) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState('');
  if (!editing)
    return (
      <button
        type="button"
        className={actionClass}
        disabled={disabled}
        onClick={() => {
          setDate(dateInputValue(row.dueAt));
          setEditing(true);
        }}
      >
        {row.dueAt ? 'Change follow-up' : 'Set follow-up'}
      </button>
    );
  return (
    <form
      className="flex flex-wrap items-center gap-1"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!date || disabled) return;
        if (await save(new Date(date).toISOString())) setEditing(false);
      }}
    >
      <input
        aria-label="Follow-up date and time"
        type="datetime-local"
        value={date}
        required
        disabled={disabled}
        onChange={(event) => setDate(event.target.value)}
        className="rounded-item border border-line bg-surface p-1 text-meta text-ink"
      />
      <button type="submit" disabled={disabled} className={actionClass}>
        Save
      </button>
      {row.dueAt && (
        <button
          type="button"
          disabled={disabled}
          className={actionClass}
          onClick={async () => {
            if (await save(null)) setEditing(false);
          }}
        >
          Clear
        </button>
      )}
      <button
        type="button"
        className={actionClass}
        onClick={() => setEditing(false)}
      >
        Cancel
      </button>
    </form>
  );
}

function QueueMetrics({
  context,
  name,
  close,
}: {
  context: ContextStamp;
  name?: string;
  close: () => void;
}) {
  const { isCurrent } = useAccount();
  const [report, setReport] = useState<RequestQueueMetrics>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void window.supahelp
      .requestQueueMetrics(context)
      .then((reply) => {
        if (!active || !isCurrent(context)) return;
        if (reply.ok) setReport(reply.value);
        else setError(true);
      })
      .catch(() => {
        if (active && isCurrent(context)) setError(true);
      });
    return () => {
      active = false;
    };
  }, [context, isCurrent]);
  const duration = (seconds: number | null) =>
    formatDuration(seconds === null ? undefined : seconds * 1000);
  const rows = report && [
    [
      'Accepted suggestions',
      `${report.acceptedSuggestions} of ${report.initialRequests} initial requests`,
    ],
    ['Redirected out', `${report.redirects} of ${report.arrivals} arrivals`],
    ['Claimed', `${report.claimed} of ${report.arrivals} arrivals`],
    ['Returned', `${report.returned} of ${report.arrivals} arrivals`],
    ['Average time to first claim', duration(report.averageClaimSeconds)],
    ['Average time to return', duration(report.averageReturnSeconds)],
  ];
  return (
    <Modal title="Queue metrics" onCancel={close}>
      <p className="m-0 text-meta text-ink-2">
        {name && `${name} · `}Last 30 days
      </p>
      {rows ? (
        <dl className="my-3 grid gap-2">
          {rows.map(([label, value]) => (
            <div key={label} className="flex flex-wrap justify-between gap-x-3">
              <dt>{label}</dt>
              <dd className="m-0 tabular-nums text-ink-2">{value}</dd>
            </div>
          ))}
        </dl>
      ) : error ? (
        <p role="alert">Queue metrics are unavailable.</p>
      ) : (
        <p role="status">Loading metrics…</p>
      )}
      <div className="mt-3 flex justify-end">
        <button type="button" className={actionClass} onClick={close}>
          Close
        </button>
      </div>
    </Modal>
  );
}

export function MyWork({
  context,
  bucket,
  setBucket,
  work,
  scroll,
  workspaceNames,
  personName,
  openCase,
  newChat,
  openInvestigation,
}: {
  context: ContextStamp;
  bucket: WorkBucket;
  setBucket: (bucket: WorkBucket) => void;
  work: ReturnType<typeof useMyWork>;
  scroll: MutableRefObject<number>;
  workspaceNames: ReadonlyMap<string, string>;
  personName: (row: WorkRow, actorId: string) => string | undefined;
  openCase: (row: WorkRow) => void;
  newChat: () => void;
  openInvestigation?: (request: RequestView) => Promise<boolean>;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (list.current && work.page?.rows.length)
      list.current.scrollTop = scroll.current;
  }, [work.page?.rows.length, bucket, scroll]);
  const { page, busy, stale, unavailable, error } = work;
  const [queue, setQueue] = useState<RequestQueuePage>();
  const [queueOpen, setQueueOpen] = useState(false);
  const [metricsContext, setMetricsContext] = useState<ContextStamp>();
  const [reply, setReply] = useState<{ row: WorkRow; reason: WorkReason }>();
  const [reviewingReply, setReviewingReply] = useState(false);
  const [replyError, setReplyError] = useState('');
  const [detail, setDetail] = useState<{
    id: string;
    reviewRow?: WorkRow;
    fromQueue?: boolean;
  }>();
  const queueRun = useRef(0);
  const queueBusy = useRef(false);
  const loadQueue = useCallback(
    async (after?: string) => {
      if (queueBusy.current) return;
      queueBusy.current = true;
      const run = ++queueRun.current;
      try {
        const reply = await window.supahelp?.requestQueue?.(
          context,
          after,
          true,
        );
        if (queueRun.current !== run) return;
        if (reply?.ok) {
          const value = reply.value;
          setQueue((previous) => ({
            ...value,
            rows:
              after && previous
                ? [...previous.rows, ...value.rows]
                : value.rows,
          }));
        } else setQueue(undefined);
      } catch {
        if (queueRun.current === run) setQueue(undefined);
      } finally {
        if (queueRun.current === run) queueBusy.current = false;
      }
    },
    [context],
  );
  useEffect(() => {
    const refresh = () => void loadQueue();
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      queueRun.current++;
      queueBusy.current = false;
    };
  }, [loadQueue]);
  const changedRequest = () => {
    void loadQueue();
    void work.refresh();
  };
  const requestRows =
    queue?.rows.filter(
      (request) =>
        (bucket === 'needs-me' &&
          (request.state === 'claimed' ||
            (request.assigned && request.state === 'queued'))) ||
        (bucket === 'waiting' && request.state === 'needs-information'),
    ) ?? [];
  const requestButton = (request: RequestView, fromQueue = false) => (
    <button
      type="button"
      className="block w-full rounded-item px-3 py-2 text-left hover:bg-hover"
      onClick={() => {
        setQueueOpen(false);
        setDetail({ id: request.id, fromQueue });
      }}
    >
      <span className="block text-body font-medium wrap-anywhere">
        {request.title}
      </span>
      <span className="text-meta text-ink-2">
        {workspaceNames.get(request.destinationId) ?? 'Receiving workspace'}
        {' · '}
        {request.state === 'claimed'
          ? 'Claimed'
          : request.state === 'needs-information'
            ? 'Waiting for clarification'
            : 'In queue'}
        {request.dueAt && ` · Due ${formatDateTime(request.dueAt)}`}
      </span>
    </button>
  );
  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="My Work">
      <header className="flex flex-wrap items-center gap-2 px-6 pt-4 pb-3">
        <h1 className="mr-auto text-title font-semibold">My Work</h1>
        {!!(
          queue?.rows.length ||
          queue?.alerts?.overdue ||
          queue?.alerts?.staffing
        ) && (
          <button
            type="button"
            className={actionClass}
            onClick={() => setQueueOpen(true)}
          >
            Team requests {queue.count}
          </button>
        )}
        {queue?.metricsAvailable && (
          <button
            type="button"
            className={actionClass}
            onClick={() => setMetricsContext(context)}
          >
            Queue metrics
          </button>
        )}
        <button type="button" className={actionClass} onClick={newChat}>
          New chat
        </button>
      </header>
      <div className="px-6">
        <OwnershipTransfers
          key={context.generation}
          context={context}
          canWrite={work.canWrite && !stale}
          changed={changedRequest}
        />
      </div>
      <nav
        aria-label="My Work views"
        className="flex flex-wrap gap-1 px-6 pb-3"
      >
        {(Object.keys(workTabs) as WorkBucket[]).map((tab) => (
          <button
            key={tab}
            type="button"
            aria-current={bucket === tab ? 'page' : undefined}
            className={`${actionClass} ${bucket === tab ? 'bg-sunk font-semibold text-ink' : ''}`}
            onClick={() => {
              if (tab === bucket) return;
              scroll.current = 0;
              if (list.current) list.current.scrollTop = 0;
              setBucket(tab);
            }}
          >
            {workTabs[tab]}
            {page &&
              ` ${page.counts[tab] + (tab === 'needs-me' ? (queue?.needsMeCount ?? 0) : tab === 'waiting' ? (queue?.waitingCount ?? 0) : 0)}`}
          </button>
        ))}
      </nav>
      <div
        ref={list}
        className="min-h-0 flex-1 overflow-y-auto px-6 pb-6"
        onScroll={(event) => {
          scroll.current = event.currentTarget.scrollTop;
        }}
      >
        {stale && (
          <p className="mb-2 text-meta text-ink-2" role="status">
            {work.lastSync
              ? `Last synced ${formatDateTime(work.lastSync)}`
              : 'Showing previously loaded work'}
          </p>
        )}
        {(error || unavailable) && (
          <div
            role="status"
            className="mb-2 flex items-center gap-2 text-meta text-ink-2"
          >
            {error ?? 'My Work is unavailable. You can still open Cases.'}
            <button
              type="button"
              className={actionClass}
              disabled={busy}
              onClick={() => void work.refresh()}
            >
              Retry
            </button>
          </div>
        )}
        {!page && busy && (
          <p role="status" className="text-meta text-ink-2">
            Loading work…
          </p>
        )}
        {!!page &&
          !page.rows.length &&
          !requestRows.length &&
          !busy &&
          !error && (
            <p className="text-meta text-ink-2">
              Nothing in {workTabs[bucket]}.
            </p>
          )}
        <ul className="m-0 list-none space-y-2 p-0">
          {requestRows.map((request) => (
            <li
              key={request.id}
              className="rounded-item border border-line bg-surface"
            >
              {requestButton(request)}
            </li>
          ))}
          {page?.rows.map((row) => (
            <li
              key={`${row.workspaceId}/${row.caseId}`}
              className="rounded-item border border-line bg-surface"
            >
              <button
                type="button"
                className="block w-full rounded-item px-3 py-2 text-left hover:bg-hover"
                onClick={() => openCase(row)}
              >
                <span className="block text-body font-medium break-words">
                  {row.title || 'Untitled case'}
                </span>
                <span className="text-meta text-ink-2">
                  {workspaceNames.get(row.workspaceId) ?? 'Team workspace'}
                  {row.dueAt && ` · Follow-up ${formatDateTime(row.dueAt)}`}
                </span>
              </button>
              <ul className="m-0 list-none px-3 pb-1 text-meta text-ink-2">
                {row.reasons.map((reason) => {
                  const name =
                    reason.actorId &&
                    (personName(row, reason.actorId) ?? reason.actorName);
                  return (
                    <li key={`${reason.kind}/${reason.subjectId}`}>
                      {reason.kind === 'customer-reply' ? (
                        <button
                          type="button"
                          disabled={stale}
                          className={actionClass}
                          onClick={() => {
                            setReplyError('');
                            setReply({ row, reason });
                          }}
                        >
                          {reasonLabels[reason.kind]}
                          {reason.occurredAt &&
                            ` · ${formatDateTime(reason.occurredAt)}`}
                        </button>
                      ) : [
                          'returned-request',
                          'request-clarification',
                          'waiting-request',
                        ].includes(reason.kind) ? (
                        <button
                          type="button"
                          disabled={stale}
                          className={actionClass}
                          onClick={() =>
                            setDetail({
                              id: reason.subjectId,
                              ...(reason.kind === 'returned-request' && {
                                reviewRow: row,
                              }),
                            })
                          }
                        >
                          {reasonLabels[reason.kind]}
                          {name && ` · ${name}`}
                        </button>
                      ) : (
                        <>
                          {reasonLabels[reason.kind]}
                          {name && ` · ${name}`}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
              {row.replyTracking === 'manual' && row.bucket !== 'completed' && (
                <p className="m-0 px-3 pb-1 text-meta text-ink-2">
                  Check the source for new replies.
                </p>
              )}
              {row.canSetFollowUp && bucket !== 'completed' && (
                <div className="flex flex-wrap items-center gap-1 px-2 pb-1">
                  <FollowUp
                    row={row}
                    disabled={!work.canWrite || busy}
                    save={(dueAt) => work.followUp(row, dueAt)}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
        {page?.next && (
          <button
            type="button"
            className={`${actionClass} mt-2`}
            disabled={busy}
            onClick={() => void work.loadMore()}
          >
            Load more
          </button>
        )}
      </div>
      {queue?.metricsAvailable &&
        metricsContext?.generation === context.generation &&
        context.context.kind === 'team' && (
          <QueueMetrics
            context={metricsContext}
            name={workspaceNames.get(context.context.workspaceId)}
            close={() => setMetricsContext(undefined)}
          />
        )}
      {queueOpen && !detail && (
        <Modal title="Team requests" onCancel={() => setQueueOpen(false)}>
          {!!queue?.alerts?.overdue && (
            <p role="status" className="text-meta text-ink-2">
              Overdue requests for queues you lead: {queue.alerts.overdue}
            </p>
          )}
          {!!queue?.alerts?.staffing && (
            <p role="status" className="text-meta text-ink-2">
              Overdue requests without an eligible queue lead:{' '}
              {queue.alerts.staffing}
            </p>
          )}
          {queue?.rows.length ? (
            <ul className="m-0 list-none space-y-2 p-0">
              {queue.rows.map((request) => (
                <li
                  key={request.id}
                  className="rounded-item border border-line"
                >
                  {requestButton(request, true)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-meta text-ink-2">
              No requests are currently available.
            </p>
          )}
          <div className="mt-3 flex justify-end gap-2">
            {queue?.next && (
              <button
                type="button"
                className={actionClass}
                onClick={() => void loadQueue(queue.next)}
              >
                Load more
              </button>
            )}
            <button
              type="button"
              className={actionClass}
              onClick={() => setQueueOpen(false)}
            >
              Close
            </button>
          </div>
        </Modal>
      )}
      {reply && (
        <Modal
          title="Review customer reply"
          onCancel={() => {
            if (!reviewingReply) setReply(undefined);
          }}
        >
          <b>{reply.row.title}</b>
          <p className="my-2 text-meta text-ink-2">
            Zendesk received a public reply from the ticket requester
            {reply.reason.occurredAt &&
              ` on ${formatDateTime(reply.reason.occurredAt)}`}
            . Open the case to read it in Zendesk.
          </p>
          {replyError && (
            <p role="alert" className="text-meta text-bad">
              {replyError}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className={actionClass}
              disabled={reviewingReply}
              onClick={() => setReply(undefined)}
            >
              Close
            </button>
            <button
              type="button"
              className={actionClass}
              disabled={reviewingReply}
              onClick={() => {
                setReply(undefined);
                openCase(reply.row);
              }}
            >
              Open case
            </button>
            <button
              type="button"
              className={actionClass}
              disabled={reviewingReply || !work.canWrite || stale}
              onClick={async () => {
                setReviewingReply(true);
                setReplyError('');
                try {
                  if (await work.review(reply.row, reply.reason))
                    setReply(undefined);
                  else
                    setReplyError('The review could not be saved. Try again.');
                } finally {
                  setReviewingReply(false);
                }
              }}
            >
              Mark reply reviewed
            </button>
          </div>
        </Modal>
      )}
      {detail && (
        <RequestDetail
          key={detail.id}
          id={detail.id}
          context={context}
          canWrite={work.canWrite && !stale}
          close={() => {
            setDetail(undefined);
            if (detail.fromQueue) setQueueOpen(true);
          }}
          changed={changedRequest}
          openInvestigation={openInvestigation}
          review={
            detail.reviewRow
              ? (request) =>
                  work.review(detail.reviewRow!, {
                    kind: 'returned-request',
                    subjectId: request.id,
                    revision: request.version,
                  })
              : undefined
          }
        />
      )}
    </section>
  );
}
