import { useState } from 'react';
import {
  customerEmailKey,
  type CustomerInput,
} from '@supahelp/contracts/cases';
import type {
  CaseCustomerSelection,
  Customer,
  CustomerSave,
} from '../../../contracts/cases';
import { Button } from '../../components/Button';

export function CustomerContact({ customer }: { customer: Customer }) {
  return (
    <>
      {customer.email && (
        <span className="block wrap-anywhere text-meta text-ink-3">
          {customer.email}
        </span>
      )}
      {customer.username && (
        <span className="block wrap-anywhere text-meta text-ink-3">
          @{customer.username} · {customer.usernameScope}
        </span>
      )}
    </>
  );
}

export function CreateCustomerForm({
  query,
  saving,
  error,
  onBack,
  onSave,
}: {
  query: string;
  saving: boolean;
  error?: string;
  onBack: () => void;
  onSave: (
    selection: CaseCustomerSelection,
  ) => Promise<CustomerSave | undefined>;
}) {
  const [draft, setDraft] = useState<CustomerInput>(() => ({
    name: /^[\p{L}][\p{L}\p{M} .,'’-]*$/u.test(query)
      ? query.slice(0, 120)
      : '',
    email: customerEmailKey(query) ? query : '',
    username: /^@[^\s@]{1,119}$/u.test(query) ? query : '',
  }));
  const [match, setMatch] = useState<Customer>();
  const change = (key: keyof CustomerInput, value: string) => {
    setDraft((current) => ({
      ...current,
      [key]: value,
      ...(key === 'username' && !value.trim()
        ? { usernameScope: undefined }
        : {}),
    }));
    setMatch(undefined);
  };
  return (
    <form
      aria-label="Create customer"
      className="max-h-[min(70vh,440px)] overflow-y-auto p-2"
      onClick={(event) => event.stopPropagation()}
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !draft.name.trim()) return;
        const popover = event.currentTarget.closest<HTMLElement>('[popover]');
        const result = await onSave(match ? { customerId: match.id } : draft);
        if (result && 'match' in result) setMatch(result.match);
        else if (result?.linked) popover?.hidePopover();
      }}
    >
      <fieldset
        disabled={saving}
        className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0"
      >
        <p className="m-0 font-medium">Create customer</p>
        <Field
          label="Name"
          ariaLabel="Customer name"
          value={draft.name}
          onChange={(value) => change('name', value)}
          required
          autoFocus
        />
        <Field
          label="Email (optional)"
          ariaLabel="Customer email"
          type="email"
          maxLength={254}
          value={draft.email}
          onChange={(value) => change('email', value)}
        />
        <Field
          label="Username (optional)"
          ariaLabel="Customer username"
          value={draft.username}
          onChange={(value) => change('username', value)}
        />
        {draft.username?.trim() && (
          <Field
            label="Product or service/workspace"
            placeholder="Your product or Slack / Acme"
            value={draft.usernameScope}
            onChange={(value) => change('usernameScope', value)}
            required
          />
        )}
        <Field
          label="Reference (optional)"
          ariaLabel="Customer reference (optional)"
          value={draft.reference}
          onChange={(value) => change('reference', value)}
        />
        {match && (
          <div role="status" className="rounded-item bg-sunk px-2.5 py-2">
            <p className="m-0 text-meta text-ink-3">Existing customer found</p>
            <p className="m-0 wrap-anywhere font-medium">{match.name}</p>
            {match.reference && (
              <p className="m-0 wrap-anywhere text-meta text-ink-3">
                {match.reference}
              </p>
            )}
            <CustomerContact customer={match} />
          </div>
        )}
        {error && (
          <p role="alert" className="m-0 text-meta text-bad">
            {error}
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          <Button kind="ghost" onClick={onBack}>
            Back
          </Button>
          <Button type="submit" disabled={saving || !draft.name.trim()}>
            {saving
              ? 'Saving…'
              : match
                ? 'Link existing customer'
                : 'Create and link'}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

function Field({
  label,
  ariaLabel,
  value,
  onChange,
  maxLength = 120,
  ...props
}: {
  label: string;
  ariaLabel?: string;
  value?: string;
  onChange: (value: string) => void;
  maxLength?: number;
  type?: 'email';
  required?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
}) {
  return (
    <label className="grid gap-1 text-meta text-ink-2">
      {label}
      <input
        {...props}
        aria-label={ariaLabel}
        className="h-8 min-w-0 rounded-item bg-field px-2 text-ink outline-none focus:ring-1 focus:ring-busy"
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value)}
        maxLength={maxLength}
      />
    </label>
  );
}
