import type { ReactNode } from 'react';

export function VersionComparison({
  saved,
  draft,
}: {
  saved: ReactNode;
  draft: ReactNode;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <section
        aria-label="Saved version"
        className="min-w-0 rounded-item bg-surface p-2"
      >
        <h3 className="m-0 mb-1 text-meta font-semibold text-ink-2">
          Saved version
        </h3>
        {saved}
      </section>
      <section
        aria-label="Your unsaved version"
        className="min-w-0 rounded-item bg-surface p-2"
      >
        <h3 className="m-0 mb-1 text-meta font-semibold text-ink-2">
          Your unsaved version
        </h3>
        {draft}
      </section>
    </div>
  );
}
