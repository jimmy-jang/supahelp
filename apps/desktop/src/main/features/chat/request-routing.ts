import type { RequestRoutingSource } from '@supahelp/contracts/sync';
import type { PublishedPlaybook } from '@supahelp/contracts/playbooks';
import type { RouteSuggestion, RoutingEvidence } from '../../../contracts/sync';
import { words } from '../playbooks/search.ts';

export type RoutingContext = RequestRoutingSource & {
  evidence: string[];
  publications: Pick<PublishedPlaybook, 'ref' | 'title' | 'text'>[];
};

const generic = new Set(
  'about another ask case check confirm could customer email from have help information investigate investigation issue link need please private problem question request secret should support team that their them then these this ticket tried verify were what when where which will with work would'.split(
    ' ',
  ),
);

const terms = (text: string) =>
  new Set(
    words(text.replace(/\[(?:CARD|PHONE|EMAIL|SECRET|LINK)\]/g, ' ')).filter(
      (word) => word.length >= 4 && !generic.has(word),
    ),
  );

function shared(a: Set<string>, b: Set<string>) {
  return [...a].filter((word) => b.has(word));
}

export async function suggestRoutes(
  input: RoutingContext,
): Promise<RouteSuggestion[]> {
  const evidenceTerms = terms(input.evidence.join(' '));
  if (evidenceTerms.size < 2) return [];
  const ranked = input.destinations
    .filter(({ responders }) => responders.length > 0)
    .flatMap(({ id, description }) => {
      const remit = terms(description);
      const match = shared(remit, evidenceTerms);
      const precedent = input.precedents
        .filter(({ destinationId }) => destinationId === id)
        .map(({ title }) => ({
          title,
          matches: shared(terms(title), evidenceTerms),
        }))
        .filter(({ matches }) => matches.length >= 3)
        .sort((a, b) => b.matches.length - a.matches.length)[0];
      if (match.length < 2 && !precedent) return [];
      const evidence: RoutingEvidence[] = [];
      if (match.length)
        evidence.push({
          kind: 'directory',
          text: description,
          matchedTerms: match.slice(0, 6),
        });
      const guide = input.publications
        .map((publication) => ({
          publication,
          matches: shared(
            terms(publication.title + ' ' + publication.text),
            new Set(match),
          ),
        }))
        .find(({ matches }) => matches.length >= 2);
      if (guide)
        evidence.push({
          kind: 'publication',
          text: guide.publication.title,
          ref: guide.publication.ref,
          matchedTerms: guide.matches.slice(0, 6),
        });
      if (precedent)
        evidence.push({
          kind: 'precedent',
          text: precedent.title,
          matchedTerms: precedent.matches.slice(0, 6),
        });
      const score =
        Math.min(match.length, 4) + Number(!!guide) + (precedent ? 3 : 0);
      return [{ destinationId: id, evidence, score }];
    })
    .sort(
      (a, b) =>
        b.score - a.score || a.destinationId.localeCompare(b.destinationId),
    );
  const [first, second] = ranked;
  if (!first || (second && first.score - second.score < 2)) return [];
  return [{ destinationId: first.destinationId, evidence: first.evidence }];
}
