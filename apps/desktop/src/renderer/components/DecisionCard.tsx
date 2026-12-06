import { useId, type ReactNode, type Ref } from 'react';

export function DecisionCard({
  title,
  label,
  status,
  attention,
  context,
  children,
  actions,
  error,
  busy,
  cardRef,
  actionId,
  id,
  tabIndex,
}: {
  title: ReactNode;
  label?: string;
  status?: string;
  attention?: boolean;
  context?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  error?: string;
  busy?: boolean;
  cardRef?: Ref<HTMLElement>;
  actionId?: string;
  id?: string;
  tabIndex?: number;
}) {
  const heading = useId();
  return (
    <section
      ref={cardRef}
      id={id}
      tabIndex={tabIndex}
      aria-label={label}
      aria-labelledby={label ? undefined : heading}
      aria-busy={busy || undefined}
      data-connection-action-id={actionId}
      className="flex min-w-0 flex-col gap-2.5 rounded-card bg-surface px-3.5 py-3 shadow-1 focus-visible:outline-2 focus-visible:outline-busy"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2
          id={heading}
          className="m-0 min-w-0 text-body font-semibold break-words"
        >
          {title}
        </h2>
        {status && (
          <span
            role="status"
            className={attention ? 'text-attn' : 'text-ink-3'}
          >
            {status}
          </span>
        )}
      </div>
      {context && <div className="text-meta text-ink-2">{context}</div>}
      {children}
      {error && (
        <p role="alert" className="m-0 text-bad">
          {error}
        </p>
      )}
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </section>
  );
}
