import { localName } from '../accounts/snapshots';
import { MANUAL_CASE_STATUSES } from '@supahelp/contracts/cases';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { sharedCaseLink } from '../../../contracts/case-links';
import {
  assignedNew,
  caseEntryContent,
  caseEntryTextOnly,
  type CaseEntry,
  type CaseRecord,
} from '../../../contracts/cases';
import type { PlaybookRecord } from '../../../contracts/playbooks';
import type { RequestDestination } from '../../../contracts/sync';
import { Avatar } from '../../components/Avatar';
import { DocPanel, DocSection } from '../../components/DocPanel';
import { Icon } from '../../components/Icon';
import { InlineTitle } from '../../components/InlineTitle';
import { menuRow, Popover } from '../../components/Popover';
import { member, members } from '../../fixtures/team';
import { useAccount } from '../accounts/AccountProvider';
import { QuestionControls } from '../collaboration/QuestionControls';
import {
  BRIEF,
  caseMarkdown,
  forYouFirst,
  groupFindings,
  SECTIONS,
  sectionTitle,
} from './caseDoc';
import { WhereItStands } from './WhereItStands';
import { CaseEntryEditor } from './CaseEntryEditor';
import { CaseLookup } from './CaseLookup';
import { claimControls, shownStatus, sourceName } from './casesModel';
import { STATUS } from './status';
import { StatusPill } from './StatusPill';
import { caseLink, type Case, type Entry, type SectionKey } from './types';
import type { useCases } from './useCases';
import { CaseCustomer, CustomerValue } from './CaseCustomer';
import { OwnershipTransfers } from './OwnershipTransfers';
import { RequestComposer } from './RequestComposer';

// The case document beside the chat. Approvals are handled in chat.
export function CasePanel({
  kase,
  playbookTitle,
  createdPlaybook,
  focus,
  expanded,
  onExpand,
  onClose,
  onBringIn,
  onHandOff,
  onOpenPlaybook,
  onOpenCase,
  caseLookup,
  playbookLookup,
  onCopyMarkdown,
  record,
  actions,
  resolveControls,
  readOnly = false,
  autoRun,
}: {
  kase: Case;
  playbookTitle?: string;
  createdPlaybook?: PlaybookRecord;
  focus?: { section: SectionKey; token: number };
  expanded: boolean;
  onExpand: () => void;
  onClose: () => void;
  onBringIn?: (memberId: string) => void;
  onHandOff?: (memberId: string) => void;
  onOpenPlaybook: (id: string) => void;
  onOpenCase: (id: string) => void;
  caseLookup: Case[];
  playbookLookup: { id: string; title: string; detail?: string }[];
  onCopyMarkdown?: () => Promise<string | undefined>;
  record?: CaseRecord & { workflowStatus?: CaseRecord['status'] };
  actions?: ReturnType<typeof useCases>;
  resolveControls?: ReactNode;
  readOnly?: boolean;
  // Whether Autopilot is on; undefined until main answers.
  autoRun?: boolean;
}) {
  const d = kase.doc;
  const collaboration = actions?.collaboration;
  const shared = !!record && record.workspaceId !== 'personal';
  const canEdit = !readOnly && (!shared || !!collaboration?.canEdit);
  const people = shared
    ? (collaboration?.value?.members ?? [])
    : (actions?.people ?? (kase.example ? members : []));
  const myId = shared ? collaboration?.accountId : 'local';
  const workflowStatus = record?.workflowStatus
    ? shownStatus({ ...record, status: record.workflowStatus })
    : kase.status;
  const canSetStatus =
    !!actions &&
    !!record &&
    canEdit &&
    record.ownerId === myId &&
    workflowStatus !== 'done';
  const canAssign =
    shared && canEdit && collaboration?.value && !collaboration.busy;
  const canAssignTo = (id: string) =>
    canEdit &&
    (!shared || (canAssign && (id === myId || record.ownerId === myId)));
  const assign = (type: 'bring-in' | 'handoff', id: string) => {
    if (canAssign)
      void collaboration.command({
        caseId: record.id,
        type,
        recipientId: id,
        ownerRevision: record.ownerRevision ?? 0,
      });
  };
  const { snapshot } = useAccount();
  const context = snapshot.context;
  const canRequest =
    shared &&
    canSetStatus &&
    record?.status !== 'dismissed' &&
    context.context.kind === 'team' &&
    context.context.workspaceId === record?.workspaceId;
  const [directory, setDirectory] = useState<{
    context: typeof context;
    destinations: RequestDestination[];
  }>();
  const [requestDestination, setRequestDestination] = useState<string>();
  const [requestSent, setRequestSent] = useState(false);
  const loadDestinations = useCallback(async () => {
    try {
      const reply = await window.supahelp?.listRequestDestinations?.(context);
      return reply?.ok
        ? reply.value.filter((item) => item.id !== record?.workspaceId)
        : [];
    } catch {
      return [];
    }
  }, [context, record?.workspaceId]);
  useEffect(() => {
    if (!canRequest) return;
    let current = true;
    void loadDestinations().then((destinations) => {
      if (current) setDirectory({ context, destinations });
    });
    return () => {
      current = false;
    };
  }, [canRequest, context, loadDestinations]);
  const destinations =
    directory?.context.generation === context.generation
      ? directory.destinations
      : [];
  const organizationId =
    context.context.kind === 'team'
      ? context.context.organizationId
      : undefined;
  const requestableIds = new Set(destinations.map(({ id }) => id));
  const workspaceOptions = [
    ...new Map(
      [
        ...(snapshot.view?.workspaces.filter(
          (workspace) => workspace.organizationId === organizationId,
        ) ?? []),
        ...destinations,
      ].map(({ id, name }) => [id, { id, name }]),
    ).values(),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const refreshDestinations = async () =>
    setDirectory({ context, destinations: await loadDestinations() });
  const myName =
    snapshot.view?.account.name ||
    (record?.fromSource ? localName(snapshot) : undefined);
  const author = (entry: CaseEntry) => {
    const id = entry.onBehalfOf ?? entry.authorId;
    if (id === 'local' || id === myId) return localName(snapshot);
    return (
      (id === entry.authorId ? entry.authorName : undefined) ?? person(id).name
    );
  };
  // The local person is stored as "You"; show the account name instead.
  const named = <T extends { id: string; name: string }>(p: T): T =>
    p.id === myId && myName ? { ...p, name: myName } : p;
  const person = (id: string) =>
    named(
      people.find((p) => p.id === id) ??
        (shared && id === d.ownerId && d.ownerName
          ? { ...member(id), name: d.ownerName }
          : member(id)),
    );
  const bringIn = shared
    ? (id: string) => assign('bring-in', id)
    : (onBringIn ??
      (record && actions
        ? (id: string) =>
            void actions.assign(
              record.id,
              'bring-in',
              id,
              record.ownerRevision ?? 0,
            )
        : undefined));
  const handOff = shared ? (id: string) => assign('handoff', id) : onHandOff;
  // A source request nobody owns yet.
  const unclaimed =
    !!record?.fromSource && record.status === 'new' && !assignedNew(record);
  const claim =
    shared &&
    claimControls(
      { ...record, status: record.workflowStatus ?? record.status },
      { team: true, available: autoRun, canWrite: canEdit, me: myId ?? '' },
    );
  const assignable = !!handOff && !actions?.assigning;
  // The server refuses every change of owner, status or resolution on a
  // dismissed team case.
  const closed =
    shared && (record.workflowStatus ?? record.status) === 'dismissed';
  // T15: the owner picking themselves stops a queued, running or paused run.
  const canStop = !!claim && claim.stopRun && !!canAssign && assignable;
  const [copied, setCopied] = useState<string>();
  const [ticketError, setTicketError] = useState<string>();
  const ticketSource = record?.requestSource ? sourceName(record) : undefined;
  const openSource = async (caseId: string) => {
    setTicketError(undefined);
    const reply = await window.supahelp
      .openAutoRunSource(caseId)
      .catch(() => undefined);
    if (!reply?.ok)
      setTicketError(
        record?.requestSource === 'gmail' || record?.requestSource === 'outlook'
          ? (reply?.error ??
              `Could not open ${ticketSource} message. Try again.`)
          : `Could not open the original request in ${ticketSource}. Try again.`,
      );
  };
  // Sections added with "+ Add section" (preview only; not saved).
  const [added, setAdded] = useState<SectionKey[]>([]);
  const [editor, setEditor] = useState<{
    section: SectionKey;
    entry?: CaseEntry;
  }>();

  useEffect(() => {
    if (!focus) return;
    const target = document.getElementById(`case-sec-${focus.section}`);
    if (target) {
      target.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
        block: 'start',
      });
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
  }, [focus]);

  const copy = (text: string, done: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(done),
      () => setCopied('Couldn’t copy'),
    );
  const copyMarkdown = async () => {
    try {
      const text = kase.example
        ? caseMarkdown(kase, {
            status: STATUS[kase.status].label,
            person: (id) => `${member(id).name} (${member(id).role})`,
            playbook: playbookTitle,
          })
        : await onCopyMarkdown?.();
      if (text === undefined) setCopied('Couldn’t copy');
      else await copy(text, 'Copied');
    } catch {
      setCopied('Couldn’t copy');
    }
  };
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(undefined), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  const owner = person(d.ownerId);
  const createdTitle = (createdPlaybook?.draft ?? createdPlaybook?.published)
    ?.title;
  const casePlaybooks = [
    ...(d.playbook && playbookTitle
      ? [{ id: d.playbook.id, title: playbookTitle, detail: d.playbook.state }]
      : []),
    ...(createdPlaybook && createdTitle && createdPlaybook.id !== d.playbook?.id
      ? [
          {
            id: createdPlaybook.id,
            title: createdTitle,
            detail: createdPlaybook.draft
              ? 'Draft · Created from case'
              : 'Created from case',
          },
        ]
      : []),
  ];
  const updatedAt = record
    ? new Date(record.updatedAt).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : '';
  const shown = (k: SectionKey) =>
    !!d.sections[k] || added.includes(k) || k === focus?.section;
  const empty = SECTIONS.filter(([k]) => !shown(k)).map(([k]) => k);
  const fresh = (id: string) => d.fresh.includes(id);
  const showSummary = shown('summary');
  const showNext = shown('next');
  const notDone = record?.handoff?.notDone;
  const intakeSource =
    record?.fromSource && !showSummary && !showNext && !notDone?.length
      ? sourceName(record)
      : undefined;

  const metaStatus = (
    <>
      {/* A running case's status belongs to the run: no picker. */}
      {workflowStatus === 'running' || closed ? (
        <StatusPill status={workflowStatus} />
      ) : (
        <CaseLookup
          property="Status"
          value={<StatusPill status={workflowStatus} />}
          actions={
            shared && workflowStatus !== 'done' && record.ownerId !== myId ? (
              <p className="m-0 px-2 py-1 text-meta text-ink-3">
                The case owner can change its status.
              </p>
            ) : undefined
          }
          items={(canSetStatus
            ? // `new` is an unclaimed source request; nothing moves back to it.
              MANUAL_CASE_STATUSES.filter((s) => s !== 'new')
            : [workflowStatus]
          ).map((status) => ({
            id: status,
            search: STATUS[status].label,
            content: (
              <>
                <StatusPill status={status} />
                {status === workflowStatus && (
                  <span className="text-meta text-ink-3">Current status</span>
                )}
              </>
            ),
            select:
              canSetStatus && status !== workflowStatus
                ? () => void actions.setStatus(kase.id, status)
                : undefined,
          }))}
        />
      )}
      {workflowStatus !== kase.status && <StatusPill status={kase.status} />}
    </>
  );
  const metaCustomer = (
    <>
      {record ? (
        <CaseCustomer
          key={`${snapshot.context.generation}:${record.id}:${record.requestKey ?? ''}`}
          caseId={record.id}
          syncState={record.syncState}
          customerRevision={actions?.customerRevision}
          canEdit={canEdit}
          fallback={{ name: d.customer.name, reference: d.customer.id }}
          confirmed={d.customer.confirmed && <ConfirmedCustomer />}
        />
      ) : (
        <>
          <CustomerValue
            customer={{ name: d.customer.name, reference: d.customer.id }}
          />
          {d.customer.confirmed && <ConfirmedCustomer />}
        </>
      )}
    </>
  );
  const metaTicket = (
    <>
      <CaseLookup
        property="Ticket"
        value={
          kase.ticket || d.issue ? (
            <Mono>{[kase.ticket, d.issue].filter(Boolean).join(' · ')}</Mono>
          ) : (
            <span className="text-ink-3">None yet</span>
          )
        }
        items={[kase, ...caseLookup.filter((c) => c.id !== kase.id)]
          .filter((c) => c.ticket || c.doc.issue)
          .map((c) => {
            const reference = [c.ticket, c.doc.issue]
              .filter(Boolean)
              .join(' · ');
            return {
              id: c.id,
              search: `${reference} ${c.title}`,
              content: (
                <span className="grid min-w-0">
                  <span className="truncate">{c.title}</span>
                  <Mono>{reference}</Mono>
                </span>
              ),
              select: c.id === kase.id ? undefined : () => onOpenCase(c.id),
            };
          })}
        empty="No ticket references in this workspace."
      />
      {record && ticketSource && (
        <button
          type="button"
          aria-label={
            record.requestSource === 'zendesk'
              ? `Open Zendesk ticket ${kase.ticket.replace(/^ZD\s+/, '')}`
              : `Open ${ticketSource} message`
          }
          title={`Open in ${ticketSource}`}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-item text-ink-2 hover:bg-hover"
          onClick={() => void openSource(record.id)}
        >
          <Icon name="ext" size={14} />
        </button>
      )}
      {ticketError && (
        <span role="alert" className="basis-full text-meta text-bad">
          {ticketError}
        </span>
      )}
    </>
  );
  const metaOwner = (
    <>
      {/* Nobody owns a New source request until someone runs it, or,
              while Autopilot is off, assigns it (T14). */}
      {unclaimed ? (
        claim && claim.assignNew && canAssign && assignable ? (
          <CaseLookup
            property="Owner"
            value={<span className="text-ink-3">Nobody yet</span>}
            items={people
              .filter((p) => p.role !== 'viewer')
              .map((p) => personItem(named(p), '', () => handOff(p.id)))}
          />
        ) : (
          <span className="text-ink-3">{shared ? 'Nobody yet' : '—'}</span>
        )
      ) : closed ? (
        <PersonValue person={owner} />
      ) : (
        <CaseLookup
          property="Owner"
          value={<PersonValue person={owner} />}
          items={[
            personItem(
              owner,
              canStop
                ? 'Current owner · Select to stop Autopilot and keep ownership'
                : 'Current owner',
              canStop ? () => handOff!(owner.id) : undefined,
            ),
            ...(handOff && !actions?.assigning
              ? people
                  .filter(
                    (p) =>
                      p.id !== owner.id &&
                      p.role !== 'viewer' &&
                      canAssignTo(p.id),
                  )
                  .map((p) => personItem(named(p), '', () => handOff(p.id)))
              : []),
          ]}
        />
      )}
      {canRequest && (
        <Popover
          title="Workspace"
          label="Workspace"
          buttonClass="inline-flex min-h-6 items-center rounded-item px-1.5 text-ink-3 hover:bg-hover hover:text-ink"
          className="max-h-64 w-[240px] overflow-y-auto"
          onToggle={(open) => {
            if (open) void refreshDestinations();
          }}
        >
          {workspaceOptions.map((workspace) => {
            const unavailable =
              workspace.id === record?.workspaceId
                ? 'Current workspace'
                : requestableIds.has(workspace.id)
                  ? undefined
                  : 'Requests unavailable';
            return unavailable ? (
              <div key={workspace.id} className="grid px-2 py-1 text-ink-2">
                <span className="truncate">{workspace.name}</span>
                <span className="text-meta text-ink-3">{unavailable}</span>
              </div>
            ) : (
              <button
                key={workspace.id}
                type="button"
                className={menuRow}
                onClick={() => {
                  setRequestSent(false);
                  setRequestDestination(workspace.id);
                }}
              >
                <span className="truncate">{workspace.name}</span>
              </button>
            );
          })}
        </Popover>
      )}
    </>
  );

  // Entries of a section, stored (record) or preview.
  const sectionEntries = (key: SectionKey): (Entry | CaseEntry)[] =>
    record
      ? record.entries.filter((e) => e.section === key)
      : (d.sections[key]?.entries ?? []);
  const groups = groupFindings(sectionEntries('findings'));
  const findingIds = {
    all: sectionEntries('findings'),
    confirmed: groups.confirmed.map((e) => e.id),
    guess: groups.guess.map((e) => e.id),
    other: groups.other.map((e) => e.id),
    ruledOut: groups.ruledOut.map((e) => e.id),
  };
  const forMe = record
    ? record.entries.filter(
        (e) => e.section === 'questions' && myId && e.recipientId === myId,
      ).length
    : 0;
  const blockNote = (id: string) =>
    id === 'known'
      ? [
          findingIds.confirmed.length &&
            `${findingIds.confirmed.length} confirmed`,
          findingIds.guess.length &&
            `${findingIds.guess.length} ${findingIds.guess.length === 1 ? 'guess' : 'guesses'}`,
        ]
          .filter(Boolean)
          .join(' · ')
      : id === 'questions' && forMe
        ? `${forMe} for you`
        : '';
  // What we know: Confirmed, Guess, other, then Ruled out folded away.
  const findingsBody = () => (
    <>
      {sectionBody(
        'findings',
        [...findingIds.confirmed, ...findingIds.guess, ...findingIds.other],
        false,
      )}
      {findingIds.ruledOut.length > 0 && (
        <details className="mt-1 [&_summary::-webkit-details-marker]:hidden">
          <summary className="-mx-2 inline-flex list-none items-center gap-1.5 rounded-item px-2 py-1 text-meta text-ink-3 hover:bg-hover">
            <Icon name="chev" size={12} />
            Ruled out ({findingIds.ruledOut.length})
          </summary>
          <div className="text-ink-2">
            {sectionBody('findings', findingIds.ruledOut, false)}
          </div>
        </details>
      )}
      {sectionBody('findings', [], true)}
    </>
  );

  // One section's entries, edit controls and empty state. `ids` picks and
  // orders entries (findings groups, questions for you first).
  const sectionBody = (key: SectionKey, ids?: string[], add = true) => {
    const s = d.sections[key];
    const title = sectionTitle(key);
    const pick = <T extends { id: string }>(all: T[]) =>
      ids ? ids.flatMap((id) => all.filter((e) => e.id === id)) : all;
    return (
      <>
        {record && actions ? (
          <>
            {pick(record.entries.filter((e) => e.section === key)).map((e) => (
              <div
                key={e.id}
                className={`mb-2 rounded-item p-2 ${fresh(e.id) || fresh(key) ? 'bg-sunk' : ''}`}
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    {e.kind === 'item' && key !== 'questions' ? (
                      <EntryRow
                        e={{
                          id: e.id,
                          text: e.text,
                          detail: e.detail,
                          pill:
                            key === 'actions' &&
                            !e.systemOwned &&
                            e.pill !== 'Proposed'
                              ? 'Unverified'
                              : (e.pill ?? ''),
                        }}
                        mono={key === 'findings'}
                        fresh={false}
                      />
                    ) : e.kind === 'row' &&
                      key !== 'problem' &&
                      !caseEntryTextOnly(key) ? (
                      <dl className="m-0 grid grid-cols-[96px_1fr] gap-x-3">
                        <dt className="text-meta text-ink-3">{e.label}</dt>
                        <dd className="m-0 whitespace-pre-wrap">
                          {e.text}
                          {e.detail && (
                            <div className="text-ink-2">{e.detail}</div>
                          )}
                        </dd>
                      </dl>
                    ) : (
                      <div className="space-y-1">
                        {caseEntryContent(e) && (
                          <p className="m-0 whitespace-pre-wrap">
                            {caseEntryContent(e)}
                          </p>
                        )}
                        {key === 'problem' && e.detail && (
                          <p className="m-0 whitespace-pre-wrap text-ink-2">
                            {e.detail}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                  {canEdit &&
                    !e.systemOwned &&
                    key !== 'resolution' &&
                    !(key === 'actions' && e.pill !== 'Proposed') && (
                      <button
                        type="button"
                        aria-label={`Edit entry ${e.id}`}
                        className="rounded-chip px-1 text-meta text-ink-2 hover:bg-hover"
                        onClick={() => setEditor({ section: key, entry: e })}
                      >
                        Edit
                      </button>
                    )}
                </div>
                {shared && key === 'questions' && collaboration && (
                  <QuestionControls
                    caseId={record.id}
                    entry={e}
                    collaboration={collaboration}
                  />
                )}
                <div className="mt-2 flex items-center gap-2 text-label text-ink-3 empty:hidden">
                  {!(
                    record.fromSource &&
                    e.systemOwned &&
                    e.label === 'Reported'
                  ) && <span>by {author(e)}</span>}
                </div>
              </div>
            ))}
            {add && canEdit && key !== 'resolution' && (
              <button
                type="button"
                aria-label={`Add entry to ${title}`}
                className="inline-flex items-center gap-1 rounded-item px-2 py-1 text-meta text-ink-2 hover:bg-hover"
                onClick={() => setEditor({ section: key })}
              >
                <Icon name="plus" size={13} /> Add entry
              </button>
            )}
          </>
        ) : (
          <>
            {!s && (
              <p className="m-0 text-ink-3">
                {kase.example
                  ? 'Empty. Ask the AI in the chat to fill it in.'
                  : 'Empty for now.'}
              </p>
            )}
            {s?.text && (
              <p
                className={`m-0 mb-1 rounded-item ${fresh(key) ? '-mx-2 bg-sunk px-2 py-1.5' : ''}`}
              >
                {s.text}
              </p>
            )}
            {s?.rows && (
              <dl
                className={`m-0 grid grid-cols-[96px_1fr] gap-x-3 gap-y-[3px] rounded-item ${fresh(key) ? '-mx-2 bg-sunk px-2 py-1.5' : ''}`}
              >
                {s.rows.map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-meta text-ink-3">{k}</dt>
                    <dd className="m-0">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
            {pick(s?.entries ?? []).map((e) => (
              <div key={e.id} className="mb-2">
                {key === 'questions' ? (
                  <p className="m-0 whitespace-pre-wrap">
                    {e.text}
                    {e.detail && `\n${e.detail}`}
                  </p>
                ) : (
                  <EntryRow
                    e={e}
                    mono={key === 'findings'}
                    fresh={fresh(e.id) || fresh(key)}
                  />
                )}
                <div className="text-label text-ink-3">
                  {e.by.replace(/^AI for /, '')}
                </div>
              </div>
            ))}
          </>
        )}
      </>
    );
  };

  return (
    <DocPanel
      label={`Case #${kase.number}`}
      expanded={expanded}
      onExpand={onExpand}
      onClose={onClose}
      header={
        <>
          <span className="text-ink-2">
            <Icon name="doc" />
          </span>
          <b className="font-medium">Case #{kase.number}</b>
          {kase.example && (
            <span className="text-[11px] text-ink-3">Example</span>
          )}
          <span className="inline-flex items-center gap-1 text-[11px] text-ink-3">
            <span
              className={`size-1.5 rounded-full ${d.sync === 'Synced' ? 'bg-ok' : 'bg-ink-3'}`}
            />
            {d.sync}
          </span>
        </>
      }
      actions={
        <>
          {requestSent && (
            <span role="status" className="text-meta text-ink-3">
              Request sent
            </span>
          )}
          {copied && (
            <span role="status" className="text-meta text-ink-3">
              {copied}
            </span>
          )}
          <Popover
            title="More"
            area="bottom span-left"
            className="w-[200px]"
            buttonClass="no-drag grid size-7 place-items-center rounded-[7px] text-ink-2 hover:bg-hover"
            label={<Icon name="more" />}
          >
            <button
              type="button"
              className={menuRow}
              title="Copy as Markdown for any AI agent"
              onClick={() => void copyMarkdown()}
            >
              <Icon name="md" size={15} />
              Copy as Markdown
            </button>
            <button
              type="button"
              className={menuRow}
              onClick={() =>
                void copy(
                  shared ? sharedCaseLink(record!.id) : caseLink(kase.number),
                  'Link copied',
                )
              }
            >
              <Icon name="link" size={15} />
              Copy case link
            </button>
          </Popover>
        </>
      }
    >
      {requestDestination && canRequest && record && (
        <RequestComposer
          key={`${context.generation}/${record.ownerRevision ?? 0}`}
          context={context}
          record={record}
          destinations={destinations}
          initialDestinationId={requestDestination}
          onRefresh={refreshDestinations}
          onClose={() => setRequestDestination(undefined)}
          onSent={() => {
            setRequestDestination(undefined);
            setRequestSent(true);
          }}
        />
      )}
      {shared && collaboration?.error && (
        <p role="alert" className="text-meta text-bad">
          {collaboration.error}
        </p>
      )}
      <h1 className="m-0 mt-1.5 mb-3 text-heading font-semibold wrap-anywhere tracking-[-0.01em]">
        {record && actions && canEdit ? (
          <InlineTitle
            label="Case title"
            value={record.title}
            wrap
            onSave={(title, expectedTitle) =>
              actions.rename(record.id, title, expectedTitle)
            }
          />
        ) : (
          kase.title
        )}
      </h1>

      {actions?.error && (
        <p role="alert" className="text-meta text-bad">
          {actions.error}
        </p>
      )}
      <div
        role="group"
        aria-label="Case properties"
        className="-mx-1.5 mb-3.5 flex flex-wrap items-center gap-y-1 text-[12.5px]"
      >
        {[
          metaStatus,
          metaCustomer,
          (kase.ticket || d.issue || ticketSource || ticketError) && metaTicket,
          // A personal case is always yours: no Owner (spec).
          (shared || !record) && metaOwner,
        ]
          .filter(Boolean)
          .map((node, i) => (
            <span
              key={i}
              className="inline-flex min-w-0 max-w-full items-center"
            >
              {i > 0 && (
                <span aria-hidden="true" className="px-px text-ink-3">
                  ·
                </span>
              )}
              <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5 px-1.5 [&>button]:ml-0">
                {node}
              </span>
            </span>
          ))}
      </div>
      <WhereItStands
        summary={
          showSummary
            ? sectionBody('summary')
            : intakeSource && (
                <p className="m-0">Request received from {intakeSource}.</p>
              )
        }
        next={showNext && sectionBody('next')}
        notDone={notDone}
        notDoneAt={
          record?.runStartedAt
            ? new Date(record.runStartedAt).toLocaleTimeString([], {
                hour: 'numeric',
                minute: '2-digit',
              })
            : undefined
        }
      />
      {empty.filter((k) => !record || k !== 'resolution').length > 0 && (
        <div className="pt-2">
          <Popover
            title="Add section"
            area="bottom span-left"
            className="w-[200px]"
            buttonClass="-mx-2 inline-flex items-center gap-1 rounded-chip px-2 py-[3px] text-meta text-ink-2 hover:bg-hover"
            label={
              <>
                <Icon name="plus" size={13} />
                Add section
              </>
            }
          >
            {empty
              .filter((k) => !record || k !== 'resolution')
              .map((k) => (
                <button
                  key={k}
                  type="button"
                  className={menuRow}
                  aria-label={`Add entry to ${sectionTitle(k)}`}
                  onClick={() =>
                    record
                      ? setEditor({ section: k })
                      : setAdded((a) => [...a, k])
                  }
                >
                  {sectionTitle(k)}
                </button>
              ))}
          </Popover>
        </div>
      )}

      {BRIEF.map((block) => {
        const keys = block.sections.filter(shown);
        if (!keys.length) return null;
        return (
          <DocSection
            key={block.id}
            title={
              <>
                {block.title}
                {blockNote(block.id) && (
                  <span className="text-meta font-normal text-ink-3">
                    {blockNote(block.id)}
                  </span>
                )}
              </>
            }
          >
            {keys.map((key) => (
              <div key={key} id={`case-sec-${key}`} className="scroll-mt-4">
                {key === 'reproduction' && keys.includes('problem') && (
                  <div className="mt-3 mb-1.5 text-label font-medium text-ink-3">
                    Steps to reproduce
                  </div>
                )}
                {key === 'findings' && findingIds.all.length
                  ? findingsBody()
                  : key === 'questions'
                    ? sectionBody(
                        key,
                        forYouFirst(sectionEntries(key), myId ?? undefined).map(
                          (e) => e.id,
                        ),
                      )
                    : sectionBody(key)}
              </div>
            ))}
          </DocSection>
        );
      })}

      <details
        open={focus?.section === 'customer'}
        className="mt-5 border-t border-line pt-2 [&_summary::-webkit-details-marker]:hidden"
      >
        <summary className="-mx-2 inline-flex list-none items-center gap-1.5 rounded-item px-2 py-1 text-meta text-ink-3 hover:bg-hover">
          <Icon name="chev" size={12} />
          Details
        </summary>
        <dl className="m-0 mt-2 grid grid-cols-[96px_1fr] gap-x-3 gap-y-1.5">
          {(d.contributorIds.length > 0 || canEdit) && (
            <Field label="Contributors">
              <CaseLookup
                property="Contributors"
                value={
                  d.contributorIds.length ? (
                    d.contributorIds.map((id) => (
                      <PersonValue key={id} person={person(id)} />
                    ))
                  ) : (
                    <span className="text-ink-3">None yet</span>
                  )
                }
                items={[
                  ...d.contributorIds.map((id) =>
                    personItem(person(id), 'Contributor'),
                  ),
                  // The server refuses bring-in on a case nobody owns.
                  ...(bringIn &&
                  !actions?.assigning &&
                  !closed &&
                  !(shared && unclaimed)
                    ? people
                        .filter(
                          (p) =>
                            p.role !== 'viewer' &&
                            !d.contributorIds.includes(p.id) &&
                            canAssignTo(p.id) &&
                            (p.id !== owner.id || p.id === myId),
                        )
                        .map((p) =>
                          personItem(named(p), '', () => bringIn(p.id)),
                        )
                    : []),
                ]}
                empty="No contributors available."
              />
            </Field>
          )}
          {(casePlaybooks.length > 0 || canEdit) && (
            <Field label="Playbook">
              <CaseLookup
                property="Playbook"
                value={
                  casePlaybooks.length ? (
                    casePlaybooks.map((book) => (
                      <span
                        key={book.id}
                        className="inline-flex min-w-0 flex-wrap items-center gap-1.5"
                      >
                        <Icon name="book" size={14} />
                        <span className="truncate">{book.title}</span>
                        <span className="text-meta text-ink-3">
                          {book.detail}
                        </span>
                      </span>
                    ))
                  ) : (
                    <span className="text-ink-3">None yet</span>
                  )
                }
                items={[
                  ...casePlaybooks,
                  ...playbookLookup.filter(
                    (book) =>
                      !casePlaybooks.some((linked) => linked.id === book.id),
                  ),
                ].map((book) => ({
                  id: book.id,
                  search: book.title,
                  content: (
                    <>
                      <Icon name="book" size={14} />
                      <span className="truncate">{book.title}</span>
                      {book.detail && (
                        <span className="shrink-0 text-meta text-ink-3">
                          {book.detail}
                        </span>
                      )}
                    </>
                  ),
                  select: () => onOpenPlaybook(book.id),
                }))}
                empty="No Playbooks available."
              />
            </Field>
          )}
          <Field label="Updated">
            <span className="text-meta text-ink-2">
              {updatedAt || d.updated}
            </span>
          </Field>
        </dl>
        {shown('customer') && (
          <div id="case-sec-customer" className="mt-3 scroll-mt-4">
            <h3 className="m-0 mb-1 text-label font-medium text-ink-3">
              {sectionTitle('customer')}
            </h3>
            {sectionBody('customer')}
          </div>
        )}
      </details>

      {shared && record && (
        <OwnershipTransfers
          key={context.generation + '/' + record.id}
          context={context}
          canWrite={canEdit}
          kase={{
            id: record.id,
            workspaceId: record.workspaceId,
            ownerRevision: record.ownerRevision ?? 0,
            recipients:
              canSetStatus && !closed
                ? people.filter(
                    ({ id, role }) => id !== myId && role !== 'viewer',
                  )
                : [],
          }}
        />
      )}
      {!closed && resolveControls && (
        <div className="mt-3">{resolveControls}</div>
      )}

      {d.similar.length > 0 && (
        <DocSection title="Similar cases">
          <div className="flex flex-col gap-0.5">
            {d.similar.map((s) => (
              <button
                key={s.title}
                type="button"
                className="-mx-2 grid grid-cols-[auto_1fr_auto] items-start gap-2.5 rounded-item px-2 py-[7px] text-left hover:bg-hover"
              >
                <StatusPill status="done" />
                <span>
                  {s.title}
                  <span className="block text-meta text-ink-3">{s.note}</span>
                </span>
                <span className="text-[11px] text-ink-3">{s.by}</span>
              </button>
            ))}
          </div>
        </DocSection>
      )}

      <details className="pt-[18px] [&_summary::-webkit-details-marker]:hidden">
        <summary className="flex list-none items-center gap-2 text-body font-semibold">
          <span className="text-ink-2">
            <Icon name="history" size={14} />
          </span>
          Change log
          <span className="text-meta font-normal text-ink-3">
            · {d.log.length} change{d.log.length === 1 ? '' : 's'}
          </span>
        </summary>
        <div className="mt-2 flex flex-col gap-1 text-meta text-ink-3">
          {d.log.map((l, i) => (
            <div key={l.changeId ?? i} className="flex flex-wrap gap-2">
              <Mono>{l.time}</Mono>
              <span>
                {record?.changes.find((c) => c.id === l.changeId)?.conflict
                  ? `Conflict · ${l.text}`
                  : l.text}
              </span>
              {record &&
                actions &&
                (() => {
                  const c = record.changes.find((c) => c.id === l.changeId);
                  if (!c) return null;
                  const entry = record.entries.find((e) => e.id === c.entryId);
                  const section = (c.after ?? c.before)?.section;
                  if (
                    c.reversal ||
                    section === 'resolution' ||
                    entry?.systemOwned
                  )
                    return null;
                  const note = actions.undoNotes[c.id];
                  const action = c.undoneAt ? 'redo' : 'undo';
                  const label = c.undoneAt ? 'Redo change' : 'Undo change';
                  return (
                    <>
                      <button
                        type="button"
                        aria-label={`${label} ${c.id}`}
                        disabled={actions.undoing.has(c.id)}
                        className="rounded-chip px-1 text-ink-2 hover:bg-hover disabled:opacity-40"
                        onClick={() =>
                          void actions.reverseChange(record.id, c.id, action)
                        }
                      >
                        {label}
                      </button>
                      {note && <span role="status">{note}</span>}
                    </>
                  );
                })()}
            </div>
          ))}
        </div>
      </details>
      {record && actions && editor && (
        <CaseEntryEditor
          record={record}
          section={editor.section}
          entry={editor.entry}
          actions={actions}
          onClose={() => setEditor(undefined)}
        />
      )}
    </DocPanel>
  );
}

type Person = {
  id: string;
  name: string;
  email?: string;
  role: string;
  tone?: string;
};

function PersonValue({ person }: { person: Person }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Avatar name={person.name} tone={person.tone} />
      <span className="truncate">{person.name}</span>
    </span>
  );
}

function personItem(person: Person, label: string, select?: () => void) {
  return {
    id: person.id,
    search: `${person.name} ${person.email ?? ''} ${person.role} ${label}`,
    content: (
      <>
        <div className="grid min-w-0">
          <PersonValue person={person} />
          {person.email && (
            <span className="truncate pl-[23px] text-meta text-ink-3">
              {person.email}
            </span>
          )}
        </div>
        {label && (
          <span className="ml-auto shrink-0 text-meta text-ink-3">{label}</span>
        )}
      </>
    ),
    select,
  };
}

function ConfirmedCustomer() {
  return (
    <span className="inline-flex items-center gap-1 text-meta text-ok">
      <Icon name="check" size={13} /> Confirmed
    </span>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="pt-px text-meta text-ink-3">{label}</dt>
      <dd className="m-0 flex min-w-0 flex-wrap items-center gap-1.5">
        {children}
      </dd>
    </>
  );
}

function Mono({ children }: { children: ReactNode }) {
  return (
    <span className="min-w-0 max-w-full truncate font-mono text-[11.5px] tabular-nums">
      {children}
    </span>
  );
}

const PILL: Record<string, string> = {
  Confirmed: 'bg-ok-soft text-ok',
  Verified: 'bg-ok-soft text-ok',
  Guess: 'text-ink-2 ring-1 ring-inset ring-line',
};

// Finding / action / question row: verdict pill, text, evidence, who added it.
function EntryRow({
  e,
  mono,
  fresh,
}: {
  e: Omit<Entry, 'by'>;
  mono: boolean;
  fresh: boolean;
}) {
  return (
    <div
      className={`-mx-2 grid grid-cols-[86px_minmax(0,1fr)] items-start gap-2.5 rounded-item px-2 py-[7px] ${fresh ? 'bg-sunk' : ''}`}
    >
      <span
        className={`inline-flex justify-center rounded-full px-2 py-px text-[11px] font-medium whitespace-nowrap ${PILL[e.pill] ?? 'bg-sunk text-ink-2'}`}
      >
        {e.pill}
      </span>
      <div className="min-w-0">
        {e.text}
        {e.detail && (
          <div
            className={`mt-px text-ink-3 ${mono ? 'font-mono text-[11.5px] tabular-nums' : 'text-meta'}`}
          >
            {e.detail}
          </div>
        )}
      </div>
    </div>
  );
}
