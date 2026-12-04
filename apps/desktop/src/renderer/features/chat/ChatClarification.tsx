import type { Conversation } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { DecisionCard } from '../../components/DecisionCard';

export function ChatClarification({
  request,
  busy,
  onChoose,
}: {
  request: NonNullable<Conversation['clarification']>;
  busy: boolean;
  onChoose(label: string, requestId: string): void;
}) {
  return (
    <DecisionCard
      label="Supa clarification"
      title={request.question}
      actions={
        request.options.length > 0 &&
        request.options.map((label, index) => (
          <div
            key={label}
            className="flex min-w-0 flex-col items-start gap-1 [&_button]:whitespace-normal [&_button]:text-left"
          >
            <Button
              kind="secondary"
              disabled={busy}
              onClick={() => onChoose(label, request.id)}
            >
              {label}
            </Button>
            {request.details?.[index] && (
              <p className="m-0 max-w-64 text-meta text-ink-2">
                {request.details[index]}
              </p>
            )}
          </div>
        ))
      }
    >
      <p className="m-0 text-meta text-ink-2">
        {request.options.length
          ? 'You can also type your answer.'
          : 'Type your answer below.'}
      </p>
    </DecisionCard>
  );
}
