import { VersionComparison } from '../../components/VersionComparison';
import { useEffect, useRef, useState } from 'react';
import {
  caseEntryContent,
  caseEntryKind,
  caseEntryTextLimit,
  caseEntryTextOnly,
  type CaseEntry,
  type CaseRecord,
  type EntryValue,
  type SectionKey,
} from '../../../contracts/cases';
import { Button } from '../../components/Button';
import { useConfirmation } from '../../components/ConfirmationProvider';
import { Select } from '../../components/controls';
import { Modal } from '../../components/Modal';
import { sectionTitle } from './caseDoc';
import type { useCases } from './useCases';

const field =
  'mt-1 w-full rounded-item border border-line bg-surface p-2 text-body text-ink focus-visible:outline-2 focus-visible:outline-busy';
const initialPill: Partial<Record<SectionKey, string>> = {
  findings: 'Guess',
  actions: 'Proposed',
  questions: 'Open',
};
const valueOf = (section: SectionKey, entry?: EntryValue): EntryValue => ({
  section,
  kind: caseEntryKind[section],
  text: entry
    ? section === 'problem' || caseEntryTextOnly(section)
      ? caseEntryContent(entry)
      : entry.text
    : '',
  label:
    !caseEntryTextOnly(section) && section !== 'problem'
      ? entry?.label
      : undefined,
  detail: caseEntryTextOnly(section) ? undefined : entry?.detail,
  pill: entry?.pill ?? initialPill[section],
});

export function CaseEntryEditor({
  record,
  section,
  entry,
  actions,
  onClose,
}: {
  record: CaseRecord;
  section: SectionKey;
  entry?: CaseEntry;
  actions: ReturnType<typeof useCases>;
  onClose(): void;
}) {
  const confirm = useConfirmation();
  const [base, setBase] = useState(entry);
  const initial = valueOf(section, entry);
  const isRequest = section === 'problem';
  const DetailField = isRequest ? 'textarea' : 'input';
  const textOnly = caseEntryTextOnly(section);
  const [value, setValue] = useState(initial);
  const original = useRef(initial);
  const requestId = useRef(crypto.randomUUID());
  const pending = useRef(false);
  const confirming = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const current = record.entries.find(
    (e) => e.id === (base?.id ?? requestId.current),
  );
  const conflict = base
    ? !current || current.version !== base.version
    : !!current;
  const dirty = JSON.stringify(value) !== JSON.stringify(original.current);
  const state = useRef('');
  state.current = JSON.stringify([value, current, busy, conflict]);
  const cancelCheck = () => {
    void actions
      .cancelEdit(requestId.current)
      .catch(() =>
        setError(
          'Cancellation could not be confirmed. Wait for the check to finish.',
        ),
      );
  };
  const cancelRef = useRef(cancelCheck);
  cancelRef.current = cancelCheck;
  useEffect(
    () => () => {
      if (pending.current) cancelRef.current();
    },
    [],
  );
  useEffect(() => {
    if (!dirty && !busy) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, busy]);
  const close = async () => {
    if (busy || confirming.current) return;
    const before = state.current;
    confirming.current = true;
    const accepted =
      !dirty ||
      (await confirm({
        title: 'Discard unsaved entry edits?',
        description:
          'Your unsaved changes will be lost. The saved case will stay as it is.',
        cancel: 'Keep editing',
        action: 'Discard changes',
        danger: true,
      }));
    confirming.current = false;
    if (!accepted) return;
    if (state.current === before) onClose();
  };
  const ready = !!(value.text.trim() || (isRequest && value.detail?.trim()));
  const questionState =
    section === 'questions' && base
      ? base.pill === 'Answered'
        ? 'Open'
        : base.recipientId
          ? undefined
          : 'Answered'
      : undefined;
  const save = async (remove = false, pill = value.pill) => {
    if (pending.current || conflict || confirming.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    const common = { caseId: record.id, requestId: requestId.current };
    const result = await actions.edit(
      base
        ? remove
          ? {
              ...common,
              action: 'remove',
              entryId: base.id,
              version: base.version,
            }
          : {
              ...common,
              action: 'update',
              entryId: base.id,
              version: base.version,
              value: { ...value, pill },
            }
        : { ...common, action: 'add', value },
    );
    pending.current = false;
    setBusy(false);
    if (result.ok) onClose();
    else setError(result.error);
  };
  return (
    <Modal
      title={`${base ? 'Edit' : 'Add'} ${sectionTitle(section)} entry`}
      onCancel={() => void close()}
    >
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {value.kind === 'row' && (
          <label className="block">
            Label
            <input
              aria-label="Entry label"
              className={field}
              maxLength={120}
              required
              value={value.label ?? ''}
              disabled={busy}
              onChange={(e) => setValue({ ...value, label: e.target.value })}
            />
          </label>
        )}
        <label className="block">
          {isRequest ? 'Summary (optional)' : 'Text'}
          <textarea
            autoFocus
            aria-label={
              isRequest ? `${sectionTitle(section)} summary` : 'Entry text'
            }
            className={`${field} min-h-32`}
            maxLength={caseEntryTextLimit(section)}
            required={!isRequest}
            value={value.text}
            disabled={busy}
            onChange={(e) => setValue({ ...value, text: e.target.value })}
          />
        </label>
        {!textOnly && (
          <label className="block">
            {section === 'findings'
              ? 'Evidence link or reference'
              : 'Detail (optional)'}
            <DetailField
              aria-label={
                isRequest ? `${sectionTitle(section)} detail` : 'Entry detail'
              }
              className={field}
              maxLength={2000}
              value={value.detail ?? ''}
              disabled={busy}
              onChange={(e) =>
                setValue({ ...value, detail: e.target.value || undefined })
              }
            />
          </label>
        )}
        {value.kind === 'item' && !textOnly && (
          <label className="flex items-center justify-between">
            {section === 'findings' ? 'Verdict' : 'State'}
            <Select
              label="Entry state"
              disabled={busy}
              options={
                section === 'findings'
                  ? ['Guess', 'Confirmed', 'Ruled out']
                  : ['Proposed']
              }
              value={value.pill}
              onChange={(pill) => setValue({ ...value, pill })}
            />
          </label>
        )}
        <p className="text-meta text-ink-2">
          {section === 'actions'
            ? 'Actions here remain proposals.'
            : 'Sensitive patterns are masked when you save.'}
        </p>
        {conflict && (
          <div role="alert" className="space-y-2 rounded-item bg-sunk p-3">
            <p className="m-0">
              This entry changed. Your unsaved text is kept above. Review the
              current entry before saving.
            </p>
            <VersionComparison
              saved={
                <p className="m-0 whitespace-pre-wrap break-words">
                  {current?.text ?? 'Removed'}
                </p>
              }
              draft={
                <p className="m-0 whitespace-pre-wrap break-words">
                  {value.text}
                </p>
              }
            />
            {current && (
              <Button
                kind="secondary"
                onClick={() => {
                  setBase(current);
                  const next = valueOf(section, current);
                  setValue(next);
                  original.current = next;
                  setError(undefined);
                }}
              >
                Load current entry
              </Button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-bad">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            aria-label="Save entry"
            disabled={busy || conflict || !ready}
          >
            Save entry
          </Button>
          <Button kind="secondary" disabled={busy} onClick={close}>
            Cancel
          </Button>
          {questionState && (
            <Button
              kind="secondary"
              disabled={busy || conflict || !ready}
              onClick={() => void save(false, questionState)}
            >
              {questionState === 'Open'
                ? 'Save and reopen'
                : 'Save and mark answered'}
            </Button>
          )}
          {base && (
            <Button
              kind="danger"
              disabled={busy || conflict}
              onClick={async () => {
                if (confirming.current) return;
                const before = state.current;
                confirming.current = true;
                const accepted = await confirm({
                  title: 'Remove this entry?',
                  description:
                    'You can undo this change from the case history.',
                  action: 'Remove entry',
                  danger: true,
                });
                confirming.current = false;
                if (accepted && state.current === before) void save(true);
              }}
            >
              Remove entry
            </Button>
          )}
        </div>
        {busy && (
          <div
            role="status"
            className="flex items-center justify-between text-meta"
          >
            <span className="shimmer">Checking and saving…</span>
            <Button kind="ghost" onClick={cancelCheck}>
              Cancel
            </Button>
          </div>
        )}
      </form>
    </Modal>
  );
}
