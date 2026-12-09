const dateOptions = {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
} satisfies Intl.DateTimeFormatOptions;

export function formatDate(iso: string) {
  // A bare YYYY-MM-DD parses as UTC midnight; keep it on that calendar day.
  return new Date(iso).toLocaleDateString(undefined, {
    ...dateOptions,
    timeZone: iso.length === 10 ? 'UTC' : undefined,
  });
}

export function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    ...dateOptions,
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}
