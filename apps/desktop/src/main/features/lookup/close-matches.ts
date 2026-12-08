export type NameMatches<T> = { exact: T[]; formatting: T[]; close: T[] };

// Same as normalizeLookup in playbooks/search-index.ts, kept here to avoid an import cycle.
const exactKey = (name: string) =>
  name.normalize('NFKC').toLowerCase().trim().replace(/^#/, '');

/** Name with case, a leading #, and `-`, `_`, `.` or spaces ignored. */
export const formatKey = (name: string) =>
  exactKey(name)
    .replace(/[-_\s.]+/g, ' ')
    .trim();

function distance(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length];
}

// A typo keeps the first letter, so "api" never matches inside "rapid".
const wordMatches = (word: string, name: string) =>
  name.startsWith(word) ||
  (word[0] === name[0] &&
    (distance(word, name) <= 1 ||
      distance(word, name.slice(0, word.length + 1)) <= 1));

const digits = (text: string) => text.replace(/\D/g, '');

function score(query: string, name: string) {
  // incident-2023 is a different channel from incident-2024, not a typo.
  if (digits(query) && digits(name) && digits(query) !== digits(name)) return 0;
  let best = 1 - distance(query, name) / Math.max(query.length, name.length, 1);
  if (query.length < 3 || name.length < 3) return best;
  // Whole words only, so "ops" is not found inside "devops".
  if (` ${name} `.includes(` ${query} `) || ` ${query} `.includes(` ${name} `))
    best = Math.max(best, 0.7);
  const nameWords = name.split(' ');
  if (query.split(' ').every((w) => nameWords.some((n) => wordMatches(w, n))))
    best = Math.max(best, 0.8);
  return best;
}

/** Sort candidate names into exact, formatting-only and close (typo/partial) matches. */
export function matchNames<T>(
  query: string,
  items: readonly T[],
  nameOf: (item: T) => string | undefined,
  limit = 5,
): NameMatches<T> {
  const exact: T[] = [];
  const formatting: T[] = [];
  const close: { item: T; score: number }[] = [];
  const raw = exactKey(query);
  const key = formatKey(query);
  for (const item of items) {
    const name = nameOf(item);
    if (!name || !formatKey(name)) continue;
    if (exactKey(name) === raw) exact.push(item);
    else if (formatKey(name) === key) formatting.push(item);
    else {
      const value = score(key, formatKey(name));
      if (value >= 0.6) close.push({ item, score: value });
    }
  }
  return {
    exact,
    formatting: formatting.slice(0, limit),
    close: close
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ item }) => item),
  };
}
