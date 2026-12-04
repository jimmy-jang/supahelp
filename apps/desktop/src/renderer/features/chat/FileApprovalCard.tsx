import { DecisionCard } from '../../components/DecisionCard';
import { useState } from 'react';
import type { FileApproval } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { useAccount } from '../accounts/AccountProvider';

const block =
  'm-0 max-h-64 overflow-auto rounded-item bg-canvas p-3 font-mono text-meta whitespace-pre-wrap break-words select-text';

export function FileApprovalCard({
  approval,
  chatId,
}: {
  approval: FileApproval;
  chatId: string;
}) {
  const { snapshot: account, isCurrent } = useAccount();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const { context } = account;
  const answer = async (approved: boolean) => {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const result = await window.supahelp.answerFileApproval(
        { chatId, requestId: approval.requestId, approved },
        context,
      );
      if (isCurrent(context) && !result.ok) setError(result.error);
    } catch {
      if (isCurrent(context))
        setError(
          'The decision could not be delivered. Check the approval before trying again.',
        );
    } finally {
      if (isCurrent(context)) setPending(false);
    }
  };
  return (
    <DecisionCard
      label="File change approval"
      title={approval.tool === 'Write' ? 'Write file' : 'Edit file'}
      context={<span className="font-mono">{approval.path}</span>}
      status="Needs approval"
      attention
      busy={pending}
      error={error}
      actions={
        <>
          <Button disabled={pending} onClick={() => void answer(true)}>
            Approve change
          </Button>
          <Button
            kind="secondary"
            disabled={pending}
            onClick={() => void answer(false)}
          >
            Decline
          </Button>
        </>
      }
    >
      {approval.before !== undefined && (
        <>
          <p className="m-0 text-meta text-ink-2">Replace</p>
          <pre className={block}>{approval.before}</pre>
          <p className="m-0 text-meta text-ink-2">With</p>
        </>
      )}
      <pre className={block}>{approval.after}</pre>
    </DecisionCard>
  );
}
