// Pure case-document helpers: section order, undoable edits and Markdown.
// Use .ts paths for runtime imports so Node's test runner can load this file directly.
import {
  CASE_REQUEST_TITLE,
  type CaseRecord,
} from '../../../contracts/cases.ts';
import { shownStatus } from './casesModel.ts';
import type {
  Case,
  CaseDoc,
  Change,
  Entry,
  Section,
  SectionKey,
} from './types';

export const SECTIONS: [SectionKey, string][] = [
  ['summary', 'Summary'],
  ['customer', 'Customer information'],
  ['problem', CASE_REQUEST_TITLE],
  ['reproduction', 'Steps to reproduce'],
  ['findings', 'What we know'],
  ['actions', 'What we tried'],
  ['questions', 'Open questions'],
  ['next', 'Next step'],
  ['resolution', 'Resolution'],
];

// The hand-off brief: blocks after "Where it stands" (summary + next step),
// in reading order. Customer rows live in Details.
export type BriefBlock = {
  id: 'request' | 'known' | 'tried' | 'questions' | 'resolution';
  title: string;
  sections: SectionKey[];
};
export const BRIEF: BriefBlock[] = [
  {
    id: 'request',
    title: CASE_REQUEST_TITLE,
    sections: ['problem', 'reproduction'],
  },
  { id: 'known', title: 'What we know', sections: ['findings'] },
  { id: 'tried', title: 'What we tried', sections: ['actions'] },
  { id: 'questions', title: 'Open questions', sections: ['questions'] },
  { id: 'resolution', title: 'Resolution', sections: ['resolution'] },
];

// Findings read Confirmed, Guess, anything else, then Ruled out.
export function groupFindings<T extends { pill?: string }>(entries: T[]) {
  const by = (p: string) => entries.filter((e) => e.pill === p);
  return {
    confirmed: by('Confirmed'),
    guess: by('Guess'),
    other: entries.filter(
      (e) => !['Confirmed', 'Guess', 'Ruled out'].includes(e.pill ?? ''),
    ),
    ruledOut: by('Ruled out'),
  };
}
const findingOrder = <T extends { pill?: string }>(entries: T[]) => {
  const g = groupFindings(entries);
  return [...g.confirmed, ...g.guess, ...g.other, ...g.ruledOut];
};

// Questions addressed to `me` first; otherwise stored order.
export const forYouFirst = <T extends { id: string; recipientId?: string }>(
  entries: T[],
  me?: string,
) =>
  me
    ? [
        ...entries.filter((e) => e.recipientId === me),
        ...entries.filter((e) => e.recipientId !== me),
      ]
    : entries;

// Which rows the "Where it stands" box shows, in order. Empty = no box.
export function standRows(s: {
  summary?: boolean;
  next?: boolean;
  notDone?: string[];
}) {
  const rows: ('summary' | 'next' | 'notDone')[] = [];
  if (s.summary) rows.push('summary');
  if (s.next) rows.push('next');
  if (s.notDone?.length) rows.push('notDone');
  return rows;
}

export const sectionTitle = (key: SectionKey) =>
  SECTIONS.find(([k]) => k === key)![1];

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

function current(doc: CaseDoc, c: Change) {
  const section = doc.sections[c.section];
  return c.entryId
    ? section?.entries?.find((e) => e.id === c.entryId)
    : section;
}

function put(doc: CaseDoc, c: Change, value: Entry | Section | undefined) {
  const sections = { ...doc.sections };
  if (c.entryId) {
    const entries = sections[c.section]?.entries ?? [];
    const next = entries.some((e) => e.id === c.entryId)
      ? entries.flatMap((e) =>
          e.id === c.entryId ? (value ? [value as Entry] : []) : [e],
        )
      : value
        ? [...entries, value as Entry]
        : entries;
    sections[c.section] = { ...sections[c.section], entries: next };
  } else if (value) sections[c.section] = value as Section;
  else delete sections[c.section];
  return { ...doc, sections };
}

export const applyChange = (doc: CaseDoc, c: Change) => put(doc, c, c.after);

// Undo reverts that one entry, unless it has changed since (brief: Editing rules).
export function undoChange(
  doc: CaseDoc,
  c: Change,
): { doc: CaseDoc } | { error: string } {
  if (!same(current(doc, c), c.after))
    return { error: 'Changed since. Edit it instead.' };
  return { doc: put(doc, c, c.before) };
}

const line = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();

// "Copy as Markdown": same headings and order as the panel.
export function caseMarkdown(
  c: {
    number: number;
    title: string;
    ticket: string;
    doc: CaseDoc;
  },
  extra: {
    status: string;
    person: (id: string) => string;
    playbook?: string;
  },
) {
  const d = c.doc;
  const s = d.sections;
  const out = [`# Case #${c.number} · ${line(c.title)}`, ''];
  const field = (k: string, v: string) => out.push(`- **${k}:** ${line(v)}`);
  const rows = (sec?: Section) => {
    for (const [k, v] of sec?.rows ?? []) field(k, v);
  };
  const heading = (h: string) => out.push('', h, '');
  field('Status', extra.status);
  field(
    'Customer',
    `${d.customer.name || 'Not set'}${d.customer.id ? ` · \`${d.customer.id}\`` : ''} (${d.customer.confirmed ? 'Confirmed' : 'Unconfirmed'})`,
  );
  const ticket = [c.ticket, d.issue].filter(Boolean);
  if (ticket.length) field('Ticket', ticket.map((t) => `\`${t}\``).join(' · '));
  if (d.ownerId) field('Owner', extra.person(d.ownerId));

  if (s.summary?.text || s.next?.text) {
    heading('## Where it stands');
    if (s.summary?.text) out.push(line(s.summary.text));
    if (s.summary?.text && s.next?.text) out.push('');
    if (s.next?.text) field('Next step', s.next.text);
  }

  for (const block of BRIEF) {
    if (!block.sections.some((k) => s[k])) continue;
    heading(`## ${block.title}`);
    for (const key of block.sections) {
      const sec = s[key];
      if (!sec) continue;
      if (key === 'reproduction' && s.problem)
        heading('### Steps to reproduce');
      if (sec.text) out.push(line(sec.text));
      rows(sec);
      const entries =
        key === 'findings'
          ? findingOrder(sec.entries ?? [])
          : (sec.entries ?? []);
      for (const e of entries)
        out.push(
          `- **${e.pill}:** ${line(e.text)}${e.detail ? ` — ${line(e.detail)}` : ''} _(${e.by})_`,
        );
    }
  }

  heading('## Details');
  if (d.contributorIds.length)
    field('Contributors', d.contributorIds.map(extra.person).join(', '));
  if (extra.playbook)
    field(
      'Playbook',
      `${extra.playbook} (${d.playbook?.state ?? 'suggested'})`,
    );
  field('Updated', d.updated);
  if (s.customer) {
    heading('### Customer information');
    if (s.customer.text) out.push(line(s.customer.text));
    rows(s.customer);
  }

  if (d.similar.length) {
    heading('## Similar cases');
    for (const sim of d.similar)
      out.push(`- ${line(sim.title)} — ${line(sim.note)} _(${sim.by})_`);
  }
  return `${out.join('\n')}\n`;
}

// Whether a chat looks like a customer support request (offers Create case).
export const looksLikeTicket = (t: string) =>
  /zendesk|intercom|ticket|#\d{3,}/i.test(t);

const clock = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
};

// A stored case, shaped for the case panel, sidebar and Markdown.
export function toCase(
  r: CaseRecord,
  time = clock,
  people: readonly { id: string; name: string }[] = [],
  // D16: a source case names the local person (the OS user when signed out), never "You".
  localName = 'You',
): Case {
  const who = (id: string) =>
    id === 'local'
      ? localName
      : (people.find((p) => p.id === id)?.name ??
        r.changes.find((c) => c.by === id)?.byName ??
        (r.ownerId === id ? r.ownerName : undefined) ??
        'Teammate');
  const sections: CaseDoc['sections'] = {};
  for (const e of r.entries) {
    const s = (sections[e.section] ??= {});
    const by = e.onBehalfOf
      ? who(e.onBehalfOf)
      : (e.authorName ?? who(e.authorId));
    if (e.kind === 'text') s.text = s.text ? `${s.text}\n${e.text}` : e.text;
    else if (e.kind === 'row') (s.rows ??= []).push([e.label ?? '', e.text]);
    else
      (s.entries ??= []).push({
        id: e.id,
        pill:
          e.section === 'actions' && !e.systemOwned && e.pill !== 'Proposed'
            ? 'Unverified'
            : (e.pill ?? ''),
        text: e.text,
        detail: e.detail,
        by,
      });
  }
  const last = r.changes[0];
  return {
    id: r.id,
    number: r.number,
    ticket: r.ticket,
    title: r.title,
    customer: r.customer.name,
    status: shownStatus(r),
    time: time(r.updatedAt),
    messages: [],
    chatId: r.chatIds.at(-1),
    doc: {
      // ponytail: '' stands for an unowned team New case; Task 5 gives it real UI.
      ownerId: r.ownerId ?? '',
      ownerName: people.find((p) => p.id === r.ownerId)?.name ?? r.ownerName,
      contributorIds: r.contributorIds ?? [],
      customer: {
        name: r.customer.name,
        id: r.customer.reference,
        confirmed: r.customer.confirmed,
      },
      issue: r.issue,
      playbook: r.playbookId ? { id: r.playbookId, state: 'used' } : undefined,
      updated: `${time(r.updatedAt)} · ${r.changes.some((change) => change.undoneAt === r.updatedAt) ? localName : who(last?.onBehalfOf ?? last?.by ?? r.ownerId)}`,
      sync:
        r.workspaceId === 'personal'
          ? 'On this computer'
          : (r.syncState ?? 'Waiting to sync'),
      sections,
      similar: [],
      log: [
        ...(r.collaborationChanges ?? []).map((c) => ({
          time: time(c.at),
          text: `${who(c.by)} · ${({ 'bring-in': 'Brought in', handoff: 'Handed off', 'assign-question': 'Question assigned' } as Record<string, string>)[c.type] ?? 'Case updated'}${c.recipientId ? ` · ${who(c.recipientId)}` : ''}`,
        })),
        ...r.changes.map((c) => {
          const v = c.after ?? c.before;
          const did = c.undoneAt
            ? 'undone'
            : !c.before
              ? 'added'
              : c.after
                ? 'edited'
                : 'removed';
          return {
            changeId: c.id,
            time: time(c.at),
            text: `${c.onBehalfOf ? who(c.onBehalfOf) : (c.byName ?? who(c.by))} · ${v ? sectionTitle(v.section) : ''}: ${did}${v ? ` · ${v.label ? `${v.label}: ` : ''}${v.text || v.detail || ''}` : ''}`,
          };
        }),
      ],
      fresh:
        last?.onBehalfOf &&
        !last.undoneAt &&
        r.entries.some(
          (entry) =>
            entry.id === last.entryId && entry.version === last.version,
        )
          ? [
              last.entryId,
              ...(last.after && last.after.kind !== 'item'
                ? [last.after.section]
                : []),
            ]
          : [],
    },
    attached: { caseId: r.id, playbookIds: [] },
    questionsForYou: 0,
  };
}
