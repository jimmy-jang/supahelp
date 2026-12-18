import type { PublishedPlaybook } from '@supahelp/contracts/playbooks';
import type { DocumentMatch } from '../../../contracts/playbooks';

const stop = new Set(
  'a an and are as at be been before by case for from how i in is it of on or our that the their this to was we what when with you your'.split(
    ' ',
  ),
);
export function words(text: string) {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
export function searchTerms(text: string) {
  return [
    ...new Set(words(text.slice(0, 2000)).filter((term) => !stop.has(term))),
  ].slice(0, 32);
}

// Scoped compatibility fallback for Electron runtimes without FTS5.
export function rankDocuments(
  query: string,
  documents: Omit<DocumentMatch, 'matchedTerms'>[],
): DocumentMatch[] {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  return documents
    .map((d) => {
      const title = new Set(words(d.title)),
        body = new Set(words(d.excerpt));
      const matchedTerms = terms.filter((t) => title.has(t) || body.has(t));
      const score = matchedTerms.reduce(
        (n, t) => n + (title.has(t) ? 3 : 1),
        0,
      );
      const at = d.excerpt
        .toLowerCase()
        .indexOf(matchedTerms.find((t) => body.has(t)) ?? '');
      return {
        ...d,
        excerpt: d.excerpt.slice(
          Math.max(0, at - 80),
          Math.max(0, at - 80) + 240,
        ),
        matchedTerms,
        score,
      };
    })
    .filter((d) => d.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 5)
    .map(({ score: _score, ...d }) => d);
}

export function mergePublicationMatches(
  query: string,
  local: DocumentMatch[],
  published: PublishedPlaybook[],
): DocumentMatch[] {
  const ranked = rankDocuments(
    query,
    published.map(
      ({ ref, title, text, publishedAt, maintainedBy, audience }) => ({
        id: ref.id,
        title,
        excerpt: text,
        updatedAt: publishedAt,
        publication: { ref, maintainedBy, audience },
      }),
    ),
  );
  const duplicated = new Set(
    published
      .filter(({ ref }) => ranked.some((match) => match.id === ref.id))
      .map(({ localPlaybookId }) => localPlaybookId),
  );
  return [...ranked, ...local.filter(({ id }) => !duplicated.has(id))].slice(
    0,
    5,
  );
}
