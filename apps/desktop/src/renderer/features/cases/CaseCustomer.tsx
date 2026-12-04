import { useEffect, useState } from 'react';
import { customerEmailKey } from '@supahelp/contracts/cases';
import type {
  CaseCustomerSelection,
  CaseRequester,
  Customer,
} from '../../../contracts/cases';
import { CreateCustomerForm, CustomerContact } from './CreateCustomerForm';
import { Icon } from '../../components/Icon';
import { useAccount } from '../accounts/AccountProvider';
import { CaseLookup } from './CaseLookup';
import { useCustomers } from './useCustomers';

type Value = { name: string; reference?: string };

const requesterSources = {
  zendesk: 'Zendesk',
  slack: 'Slack',
  gmail: 'Gmail',
  outlook: 'Outlook',
};

export function CustomerValue({ customer }: { customer: Value }) {
  return (
    <>
      {customer.name && (
        <span className="min-w-0 truncate">{customer.name}</span>
      )}
      {customer.reference && (
        <span className="font-mono text-meta tabular-nums">
          {customer.reference}
        </span>
      )}
      {!customer.name && !customer.reference && (
        <span className="text-ink-3">Not set</span>
      )}
    </>
  );
}

export function CaseCustomer({
  caseId,
  fallback,
  confirmed,
  syncState,
  customerRevision,
  canEdit,
}: {
  caseId: string;
  fallback: Value;
  confirmed?: React.ReactNode;
  syncState?: string;
  customerRevision?: number;
  canEdit: boolean;
}) {
  const {
    snapshot: { context },
    isCurrent,
  } = useAccount();
  const personal = context.context.kind === 'personal';
  const [pickerOpen, setPickerOpen] = useState(false);
  const linked = useCustomers(
    caseId,
    'linked',
    true,
    syncState,
    customerRevision,
  );
  const canOpen = personal || (canEdit && linked.directory.canWrite !== false);
  const { directory, error, loading, retry } = useCustomers(
    caseId,
    'directory',
    pickerOpen,
    syncState,
    customerRevision,
  );
  const [createQuery, setCreateQuery] = useState<string>();
  const creating = createQuery !== undefined;
  const canWrite =
    canOpen && !loading && !error && (personal || directory.canWrite === true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [profileError, setProfileError] = useState<string>();
  const [requester, setRequester] = useState<{
    generation: number;
    value?: CaseRequester;
    error?: string;
  }>();
  const [lookup, setLookup] = useState(0);
  const currentRequester =
    requester?.generation === context.generation ? requester : undefined;
  const link = linked.directory.links.find((item) => item.caseId === caseId);
  const customer = linked.directory.customers.find(
    (item) => item.id === link?.customerId,
  );

  useEffect(() => {
    if (!window.supahelp) return;
    let active = true;
    const generation = context.generation;
    void window.supahelp.getCaseRequester(caseId, context).then(
      (reply) => {
        if (active && isCurrent(context))
          setRequester({
            generation,
            ...(reply.ok ? { value: reply.value } : { error: reply.error }),
          });
      },
      () => {
        if (active && isCurrent(context))
          setRequester({ generation, error: 'Could not look up requester.' });
      },
    );
    return () => {
      active = false;
    };
  }, [caseId, context, isCurrent, lookup]);

  async function save(selection: CaseCustomerSelection) {
    setSaving(true);
    setSaveError(undefined);
    try {
      const reply = await window.supahelp.setCaseCustomer(
        caseId,
        selection,
        context,
      );
      if (!isCurrent(context)) return undefined;
      if (!reply.ok) {
        setSaveError(reply.error);
        return undefined;
      }
      return reply.value;
    } catch {
      if (isCurrent(context))
        setSaveError('Could not save customer. Try again.');
      return undefined;
    } finally {
      if (isCurrent(context)) setSaving(false);
    }
  }

  async function openProfile() {
    setProfileError(undefined);
    const reply = await window.supahelp
      .openCaseRequester(caseId, context)
      .catch(() => undefined);
    if (!reply?.ok && isCurrent(context))
      setProfileError(
        'Could not open the Zendesk requester profile. Try again.',
      );
  }

  function returnToSearch() {
    setCreateQuery(undefined);
    setSaveError(undefined);
  }

  const source = currentRequester?.value
    ? requesterSources[currentRequester.value.source]
    : undefined;
  const requesterName = currentRequester?.value?.name;
  const profileAvailable = currentRequester?.value?.profileAvailable;
  const useRequester = !customer && !fallback.name && !fallback.reference;
  const value = (
    <CustomerValue
      customer={
        customer ??
        (useRequester && requesterName ? { name: requesterName } : fallback)
      }
    />
  );
  // Older records may have stored email addresses in Reference. Show one row
  // per exact legacy email and prefer the current case's link when present.
  const items = new Map<string, { item: Customer; search: string }>();
  const pickerLink = directory.links.find((item) => item.caseId === caseId);
  const linkedItem = directory.customers.find(
    (item) => item.id === pickerLink?.customerId,
  );
  for (const item of linkedItem
    ? [
        linkedItem,
        ...directory.customers.filter((item) => item.id !== linkedItem.id),
      ]
    : directory.customers) {
    const email =
      personal && !item.email && !item.username
        ? customerEmailKey(item.reference)
        : undefined;
    const key = email ? `legacy:${email}` : item.id;
    const search = [
      item.name,
      item.reference,
      item.email,
      item.username && `@${item.username}`,
      item.usernameScope,
    ]
      .filter(Boolean)
      .join(' ');
    const existing = items.get(key);
    if (existing) existing.search += ` ${search}`;
    else items.set(key, { item, search });
  }
  return (
    <>
      {canOpen || pickerOpen ? (
        <CaseLookup
          property="Customer"
          value={value}
          items={[...items.values()].map(({ item, search }) => ({
            id: item.id,
            search,
            content: (
              <>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-1.5">
                    <CustomerValue customer={item} />
                  </div>
                  <CustomerContact customer={item} />
                </div>
                {item.id === linkedItem?.id && (
                  <span className="ml-auto text-meta text-ink-3">Linked</span>
                )}
              </>
            ),
            select:
              saving || !canWrite || item.id === linkedItem?.id
                ? undefined
                : () => void save({ customerId: item.id }),
          }))}
          empty="No saved customers."
          status={
            loading ? (
              <p role="status" className="m-0 px-2 py-2 text-meta text-ink-3">
                Loading customers…
              </p>
            ) : error ? (
              <p role="alert" className="m-0 px-2 py-2 text-meta text-bad">
                Customers could not load.{' '}
                <button
                  type="button"
                  className="underline"
                  onClick={(event) => {
                    event.stopPropagation();
                    retry();
                  }}
                >
                  Retry
                </button>
              </p>
            ) : undefined
          }
          onCreate={
            saving || !canWrite
              ? undefined
              : (query) => {
                  setSaveError(undefined);
                  setCreateQuery(query);
                }
          }
          onOpen={() => {
            if (linked.error) linked.retry();
            retry();
            setPickerOpen(true);
          }}
          onClose={() => {
            setPickerOpen(false);
            returnToSearch();
          }}
          form={
            createQuery !== undefined && (
              <CreateCustomerForm
                query={createQuery}
                saving={saving}
                error={saveError}
                onBack={returnToSearch}
                onSave={save}
              />
            )
          }
        />
      ) : (
        value
      )}
      {!customer && confirmed}
      {saving && !creating && (
        <span role="status" className="text-meta text-ink-3">
          Saving…
        </span>
      )}
      {((!creating && saveError) || profileError) && (
        <span role="alert" className="basis-full text-meta text-bad">
          {(!creating && saveError) || profileError}
        </span>
      )}
      {profileAvailable && (
        <button
          type="button"
          aria-label="Open requester in Zendesk"
          title="Open requester in Zendesk"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-item text-ink-2 hover:bg-hover"
          onClick={() => void openProfile()}
        >
          <Icon name="ext" size={14} />
        </button>
      )}
      {!requesterName &&
        !profileAvailable &&
        (currentRequester?.value || currentRequester?.error) && (
          <span className="basis-full text-meta text-ink-3">
            {currentRequester.error ?? `Requester unavailable from ${source}.`}{' '}
            <button
              type="button"
              className="underline"
              onClick={() => {
                setRequester(undefined);
                setLookup((value) => value + 1);
              }}
            >
              Retry
            </button>
          </span>
        )}
    </>
  );
}
