import { useEffect, useState } from 'react';
import type {
  CaseCustomerSelection,
  CaseRequester,
} from '../../../contracts/cases';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useAccount } from '../accounts/AccountProvider';
import { CaseLookup } from './CaseLookup';
import { useCustomers } from './useCustomers';

type Value = { name: string; reference?: string };

const requesterSources = {
  zendesk: { provider: 'Zendesk', label: 'Zendesk requester' },
  slack: { provider: 'Slack', label: 'Slack author' },
  gmail: { provider: 'Gmail', label: 'Gmail sender' },
  outlook: { provider: 'Outlook', label: 'Outlook sender' },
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
}: {
  caseId: string;
  fallback: Value;
  confirmed?: React.ReactNode;
}) {
  const {
    snapshot: { context },
    isCurrent,
  } = useAccount();
  const personal = context.context.kind === 'personal';
  const { directory, error, retry } = useCustomers(personal);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [reference, setReference] = useState('');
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
  const link = directory.links.find((item) => item.caseId === caseId);
  const customer = directory.customers.find(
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
      if (!isCurrent(context)) return false;
      if (!reply.ok) {
        setSaveError(reply.error);
        return false;
      }
      setName('');
      setReference('');
      retry();
      return true;
    } catch {
      if (isCurrent(context))
        setSaveError('Could not save customer. Try again.');
      return false;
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
    setCreating(false);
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
  return (
    <>
      {personal ? (
        <CaseLookup
          property="Customer"
          value={value}
          items={directory.customers.map((item) => ({
            id: item.id,
            search: [item.name, item.reference].filter(Boolean).join(' '),
            content: (
              <>
                <CustomerValue customer={item} />
                {item.id === customer?.id && (
                  <span className="ml-auto text-meta text-ink-3">Linked</span>
                )}
              </>
            ),
            select:
              saving || item.id === customer?.id
                ? undefined
                : () => void save({ customerId: item.id }),
          }))}
          empty="No saved customers."
          onCreate={
            saving
              ? undefined
              : (query) => {
                  setName(
                    /^[\p{L}][\p{L}\p{M} .,'’-]*$/u.test(query)
                      ? query.slice(0, 120)
                      : '',
                  );
                  setReference('');
                  setSaveError(undefined);
                  setCreating(true);
                }
          }
          onClose={() => {
            if (creating) returnToSearch();
          }}
          form={
            creating && (
              <form
                aria-label="Create customer"
                className="flex flex-col gap-3 p-2"
                onClick={(event) => event.stopPropagation()}
                onSubmit={async (event) => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  if (
                    !saving &&
                    name.trim() &&
                    (await save({ name, reference }))
                  )
                    form.closest<HTMLElement>('[popover]')?.hidePopover();
                }}
              >
                <p className="m-0 font-medium">Create customer</p>
                <label className="grid gap-1 text-meta text-ink-2">
                  Name
                  <input
                    aria-label="Customer name"
                    autoFocus
                    className="h-8 rounded-item bg-field px-2 text-ink outline-none focus:ring-1 focus:ring-busy"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={120}
                    required
                  />
                </label>
                <label className="grid gap-1 text-meta text-ink-2">
                  Reference (optional)
                  <input
                    aria-label="Customer reference (optional)"
                    className="h-8 rounded-item bg-field px-2 text-ink outline-none focus:ring-1 focus:ring-busy"
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                    maxLength={120}
                  />
                </label>
                {saveError && (
                  <p role="alert" className="m-0 text-meta text-bad">
                    {saveError}
                  </p>
                )}
                <div className="flex items-center justify-between gap-2">
                  <Button
                    kind="ghost"
                    disabled={saving}
                    onClick={returnToSearch}
                  >
                    Back
                  </Button>
                  <Button type="submit" disabled={saving || !name.trim()}>
                    {saving ? 'Creating…' : 'Create and link'}
                  </Button>
                </div>
              </form>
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
      {(error || (!creating && saveError) || profileError) && (
        <span role="alert" className="basis-full text-meta text-bad">
          {(!creating && saveError) || error || profileError}{' '}
          {error && (
            <button type="button" className="underline" onClick={retry}>
              Refresh customers
            </button>
          )}
        </span>
      )}
      {source && (requesterName || profileAvailable) && (
        <span className="flex basis-full flex-wrap items-center gap-x-1.5 text-meta text-ink-2">
          <span>
            {source.label}
            {requesterName && !useRequester && ` · ${requesterName}`}
          </span>
          {profileAvailable && (
            <button
              type="button"
              aria-label="Open requester in Zendesk"
              title="Open requester in Zendesk"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-item hover:bg-hover"
              onClick={() => void openProfile()}
            >
              <Icon name="ext" size={14} />
            </button>
          )}
        </span>
      )}
      {!requesterName &&
        !profileAvailable &&
        (currentRequester?.value || currentRequester?.error) && (
          <span className="basis-full text-meta text-ink-3">
            {currentRequester.error ??
              `Requester unavailable from ${source?.provider}.`}{' '}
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
