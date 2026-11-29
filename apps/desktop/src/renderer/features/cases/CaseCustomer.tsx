import { useEffect, useState } from 'react';
import type {
  CaseCustomerSelection,
  CaseRequester,
} from '../../../contracts/cases';
import { useAccount } from '../accounts/AccountProvider';
import { CaseLookup } from './CaseLookup';
import { useCustomers } from './useCustomers';

type Value = { name: string; reference?: string };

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
  fromSource,
  fallback,
  confirmed,
}: {
  caseId: string;
  fromSource: boolean;
  fallback: Value;
  confirmed?: React.ReactNode;
}) {
  const {
    snapshot: { context },
    isCurrent,
  } = useAccount();
  const { directory, error, retry } = useCustomers(true);
  const [name, setName] = useState('');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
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
    if (!fromSource || context.context.kind !== 'personal') return;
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
  }, [caseId, fromSource, context, isCurrent, lookup]);

  async function save(selection: CaseCustomerSelection) {
    setSaving(true);
    setSaveError(undefined);
    try {
      const reply = await window.supahelp.setCaseCustomer(
        caseId,
        selection,
        context,
      );
      if (!isCurrent(context)) return;
      if (!reply.ok) {
        setSaveError(reply.error);
        return;
      }
      setName('');
      setReference('');
      retry();
    } catch {
      if (isCurrent(context))
        setSaveError('Could not save customer. Try again.');
    } finally {
      if (isCurrent(context)) setSaving(false);
    }
  }

  const source =
    currentRequester?.value?.source === 'zendesk' ? 'Zendesk' : 'Slack';
  const requesterName = currentRequester?.value?.name;
  return (
    <>
      <CaseLookup
        property="Customer"
        value={<CustomerValue customer={customer ?? fallback} />}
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
        actions={
          <form
            className="flex flex-col gap-1 px-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (!saving && name.trim()) void save({ name, reference });
            }}
          >
            <input
              aria-label="Customer name"
              placeholder="Customer name"
              className="h-7 rounded-item bg-field px-2 outline-none focus:ring-1 focus:ring-busy"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={120}
              required
            />
            <input
              aria-label="Customer reference (optional)"
              placeholder="Customer reference (optional)"
              className="h-7 rounded-item bg-field px-2 outline-none focus:ring-1 focus:ring-busy"
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              maxLength={120}
            />
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="h-7 self-start rounded-item px-2 text-left hover:bg-hover disabled:opacity-50"
            >
              Add and link customer
            </button>
          </form>
        }
      />
      {!customer && confirmed}
      {saving && (
        <span role="status" className="text-meta text-ink-3">
          Saving…
        </span>
      )}
      {(error || saveError) && (
        <span role="alert" className="basis-full text-meta text-bad">
          {saveError ?? error}{' '}
          {error && (
            <button type="button" className="underline" onClick={retry}>
              Refresh customers
            </button>
          )}
        </span>
      )}
      {requesterName && (
        <span className="basis-full text-meta text-ink-2">
          {source === 'Slack' ? 'Slack author' : 'Zendesk requester'} ·{' '}
          {requesterName}
        </span>
      )}
      {!requesterName &&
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
