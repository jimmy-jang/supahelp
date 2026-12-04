import { useEffect, useState } from 'react';
import type { CustomerDirectory } from '../../../contracts/cases';
import { useAccount } from '../accounts/AccountProvider';

const empty: CustomerDirectory = { customers: [], links: [] };

export function useCustomers(
  caseId: string,
  scope: 'linked' | 'directory',
  enabled: boolean,
  syncState?: string,
  customerRevision?: number,
) {
  const { snapshot, isCurrent } = useAccount();
  const { context } = snapshot;
  const [revision, refresh] = useState(0);
  const [state, setState] = useState<{
    generation: number;
    caseId: string;
    revision: number;
    syncState?: string;
    customerRevision?: number;
    directory?: CustomerDirectory;
    error?: string;
  }>();
  useEffect(() => {
    if (!enabled || !window.supahelp) return;
    let mounted = true;
    const request =
      scope === 'linked'
        ? window.supahelp.getLinkedCustomer(context, caseId)
        : window.supahelp.getCustomers(context, caseId);
    function finish(result: { directory?: CustomerDirectory; error?: string }) {
      if (!mounted || !isCurrent(context)) return;
      setState((previous) => ({
        generation: context.generation,
        caseId,
        revision,
        syncState,
        customerRevision,
        directory:
          result.directory ??
          (scope === 'linked' &&
          previous?.generation === context.generation &&
          previous.caseId === caseId
            ? previous.directory
            : undefined),
        error: result.error,
      }));
    }
    void request.then(
      (reply) =>
        finish(reply.ok ? { directory: reply.value } : { error: reply.error }),
      () => finish({ error: 'Customers could not load.' }),
    );
    return () => {
      mounted = false;
    };
  }, [
    caseId,
    context.generation,
    isCurrent,
    enabled,
    scope,
    revision,
    syncState,
    customerRevision,
  ]);

  const current =
    state?.generation === context.generation && state.caseId === caseId
      ? state
      : undefined;
  const loading =
    enabled &&
    (!current ||
      current.revision !== revision ||
      current.syncState !== syncState ||
      current.customerRevision !== customerRevision);
  return {
    directory: current?.directory ?? empty,
    error: loading ? undefined : current?.error,
    loading,
    retry: () => refresh((value) => value + 1),
  };
}
