import { useEffect, useState, type ReactNode } from 'react';

export function PageSkeleton({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 200);
    return () => clearTimeout(timer);
  }, []);

  return (
    <>
      <span role="status" className="sr-only">
        {visible ? label : ''}
      </span>
      {visible && <div aria-hidden="true">{children}</div>}
    </>
  );
}

export function SkeletonLine({ className }: { className: string }) {
  return (
    <span
      className={`block rounded-chip bg-line motion-safe:animate-[pulse_2s_ease-in-out_2] ${className}`}
    />
  );
}
