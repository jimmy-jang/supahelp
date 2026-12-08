import type { ReactNode } from 'react';
import type { ActionField } from './action-fields';

export function ActionFields({
  fields,
  renderEditor,
}: {
  fields: ActionField[];
  renderEditor?: (field: ActionField) => ReactNode;
}) {
  return (
    <dl className="m-0 flex flex-col gap-2.5">
      {fields.map((f) => (
        <div key={f.key} className="flex flex-col gap-1">
          <dt className="text-label text-ink-3">{f.label}</dt>
          <dd className="m-0 min-w-0 select-text">
            {renderEditor?.(f) ??
              (f.fields ? (
                <div className="border-l border-line pl-3">
                  <ActionFields fields={f.fields} />
                </div>
              ) : f.items ? (
                <ul className="m-0 list-disc pl-4">
                  {f.items.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              ) : f.long ? (
                <p className="m-0 max-h-48 overflow-auto rounded-item bg-canvas p-3 whitespace-pre-wrap break-words">
                  {f.text}
                </p>
              ) : (
                <span className="break-words">{f.text}</span>
              ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}
