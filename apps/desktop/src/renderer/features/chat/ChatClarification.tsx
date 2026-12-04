import { useState } from 'react';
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
  const [selected, setSelected] = useState<string>();
  if (request.kind === 'record')
    return (
      <DecisionCard
        label="Supa record picker"
        title={request.question}
        actions={
          <Button
            disabled={busy || !selected}
            onClick={() => selected && onChoose(selected, request.id)}
          >
            Use selected record
          </Button>
        }
      >
        <fieldset
          disabled={busy}
          className="m-0 flex flex-col gap-2 border-0 p-0"
        >
          <legend className="sr-only">Matching records</legend>
          {request.options.map((option, index) => (
            <label
              key={option}
              className="flex items-start gap-2 rounded-item border border-line p-2.5"
            >
              <input
                type="radio"
                name={request.id}
                checked={selected === option}
                onChange={() => setSelected(option)}
              />
              <span className="min-w-0 break-words">
                <strong>{request.details?.[index] || option}</strong>
                <br />
                <span className="text-meta text-ink-2">{option}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </DecisionCard>
    );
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
