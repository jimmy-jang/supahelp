// Account and Team calls share the same four concurrent identity checks.
// Leave one free for the OAuth broker. Release at headers, after authentication.
export function createAccountFetch(
  request: typeof fetch = fetch,
): typeof fetch {
  let available = 3;
  const waiting = new Set<() => void>();
  return async (input, init) => {
    const signal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    signal?.throwIfAborted();
    if (available) available--;
    else
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          waiting.delete(start);
          signal?.removeEventListener('abort', cancel);
          resolve();
        };
        const cancel = () => {
          waiting.delete(start);
          reject(signal?.reason);
        };
        waiting.add(start);
        signal?.addEventListener('abort', cancel, { once: true });
      });
    try {
      signal?.throwIfAborted();
      return await request(input, init);
    } finally {
      const next = waiting.values().next().value;
      if (next) next();
      else available++;
    }
  };
}
