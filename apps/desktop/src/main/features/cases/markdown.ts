import { CASE_STATUS_LABELS } from '@supahelp/contracts/cases';
import {
  CASE_REQUEST_TITLE,
  caseEntryContent,
  caseEntryTextOnly,
  type CaseRecord,
} from '../../../contracts/cases.ts';

// Same headings and order as the case panel (renderer caseDoc.ts BRIEF).
const blocks = [
  [CASE_REQUEST_TITLE, ['problem', 'reproduction']],
  ['What we know', ['findings']],
  ['What we tried', ['actions']],
  ['Open questions', ['questions']],
  ['Resolution', ['resolution']],
] as const;
// Confirmed, Guess, any other pill, then Ruled out.
const rank = (pill?: string) =>
  pill === 'Confirmed'
    ? 0
    : pill === 'Guess'
      ? 1
      : pill === 'Ruled out'
        ? 3
        : 2;
const line = (text: string) =>
  text
    .replace(/\s*\n\s*/g, ' ')
    .trim()
    .replace(/[\\`*_{}[\]<>#|]/g, '\\$&');
// Real exports read the checked record in main; preview formatting stays in renderer.
export function storedCaseMarkdown(
  c: CaseRecord,
  people: readonly { id: string; name: string }[] = [],
): string {
  const name = (id: string) => people.find((p) => p.id === id)?.name;
  const person = (id: string) =>
    name(id) ??
    (id === 'local'
      ? 'You'
      : c.workspaceId === 'personal'
        ? 'Local contributor'
        : 'Teammate');
  const out = [`# Case #${c.number} · ${line(c.title)}`, ''];
  const field = (key: string, text: string) =>
    out.push(`- **${key}:** ${line(text)}`);
  const heading = (h: string) => out.push('', h, '');
  const of = (key: string) =>
    c.entries.filter((entry) => entry.section === key);
  const write = (entry: CaseRecord['entries'][number]) => {
    if (entry.recipientId)
      out.push(`- **For:** ${line(person(entry.recipientId))}`);
    if (entry.answer)
      out.push(
        `- **Answer:** ${line(entry.answer)} _(${line(entry.answeredBy ? person(entry.answeredBy) : 'Teammate')})_`,
      );
    const plain =
      caseEntryTextOnly(entry.section) || entry.section === 'problem';
    const content = plain
      ? caseEntryContent({ ...entry, detail: undefined })
      : entry.text;
    const detail = entry.detail;
    const description = [content, detail]
      .filter(Boolean)
      .map((text) => line(text!))
      .join(' — ');
    if (entry.section === 'next') {
      field(
        'Next step',
        [entry.text, entry.detail].filter(Boolean).join(' — '),
      );
    } else if (plain || entry.kind === 'text') {
      out.push(description);
    } else if (entry.kind === 'row') {
      out.push(`- **${line(entry.label ?? '')}:** ${description}`);
    } else {
      const pill =
        entry.section === 'actions' &&
        !entry.systemOwned &&
        entry.pill !== 'Proposed'
          ? 'Unverified'
          : (entry.pill ?? '');
      out.push(`- **${line(pill)}:** ${description}`);
    }
    if (!(c.fromSource && entry.systemOwned && entry.label === 'Reported')) {
      const id = entry.onBehalfOf ?? entry.authorId;
      const author =
        (id === entry.authorId ? entry.authorName : undefined) ?? person(id);
      out.push('', `_${line(author)}_`, '');
    }
  };

  field('Status', CASE_STATUS_LABELS[c.status]);
  field(
    'Customer',
    `${c.customer.name || 'Not set'}${c.customer.reference ? ` · ${c.customer.reference}` : ''} (${c.customer.confirmed ? 'Confirmed' : 'Unconfirmed'})`,
  );
  const ticket = [c.ticket, c.issue].filter(Boolean);
  if (ticket.length) field('Ticket', ticket.join(' · '));
  field(
    'Owner',
    c.ownerId === null
      ? 'Nobody yet'
      : (name(c.ownerId) ?? c.ownerName ?? person(c.ownerId)),
  );

  const summary = of('summary');
  const next = of('next');
  const notDone = c.handoff?.notDone ?? [];
  if (summary.length || next.length || notDone.length) {
    heading('## Where it stands');
    summary.forEach(write);
    if (summary.length && (next.length || notDone.length)) out.push('');
    next.forEach(write);
    for (const item of notDone) field('Not done (Autopilot)', item);
  }

  for (const [title, keys] of blocks) {
    if (!keys.some((key) => of(key).length)) continue;
    heading(`## ${title}`);
    for (const key of keys) {
      let entries = of(key);
      if (!entries.length) continue;
      if (key === 'reproduction' && of('problem').length)
        heading('### Steps to reproduce');
      if (key === 'findings')
        entries = entries
          .map((entry, i) => [entry, i] as const)
          .sort(([a, i], [b, j]) => rank(a.pill) - rank(b.pill) || i - j)
          .map(([entry]) => entry);
      entries.forEach(write);
    }
  }

  heading('## Details');
  if (c.contributorIds?.length)
    field('Contributors', c.contributorIds.map(person).join(', '));
  field('Updated', c.updatedAt);
  const customer = of('customer');
  if (customer.length) {
    heading('### Customer information');
    customer.forEach(write);
  }
  return out.join('\n') + '\n';
}
