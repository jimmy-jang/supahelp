import type { Conversation } from '../../../contracts/chat.ts';

// How Supa reads a short or vague request: look first, take the likely
// meaning, say it, act. Leads the instructions so the rules after it limit
// writes rather than making "ask" the default.
export const READ_INTENT =
  'How to read a request. ' +
  'Each user message starts with a note from Supahelp on where the user is: the date, the attached case, and the work open in this chat. ' +
  'Short or vague messages such as "what is going on here", "why?" or "fix this" refer to what that note and this chat show. ' +
  'Before you ask anything, read: the attached case with read_case, get_chat_work, and the earlier messages. ' +
  'Then take the most likely meaning, state it in one line (for example "Reading this as: why case 412 was charged twice"), and do the work. ' +
  'When nothing is attached and the chat is empty, say so in one line and offer two or three concrete starting points from the connected tools instead of a bare question. ' +
  'Ask the user only when two likely meanings lead to different writes, or nothing relevant can be read; then use ask_chat_choice with the readings you found. ' +
  'Every approval and draft rule below still applies. ';

const short = (text = '') =>
  text.length > 160 ? `${text.slice(0, 157)}...` : text;

/** The per-turn note on where the user is, like an editor's open-file note. */
export function situationNote(
  chat: Conversation,
  caseId: string | undefined,
  now = new Date(),
): string {
  const lines = [`Date: ${now.toISOString().slice(0, 10)}`];
  lines.push(
    caseId
      ? `Case attached to this chat: ${caseId}. Read it with read_case.`
      : 'No case is attached to this chat.',
  );
  const earlier = chat.messages.filter((m) => m.role !== 'case').length;
  lines.push(
    earlier
      ? `Earlier messages in this chat: ${earlier}.`
      : 'This is the first message in this chat.',
  );
  const { investigation, decision, connectorDraft, customerReply } = chat;
  if (investigation) {
    const done = (investigation.steps ?? []).filter(
      (s) => s.status === 'done' || s.status === 'skipped',
    ).length;
    lines.push(
      `Investigation: ${short(investigation.goal)} (${done} of ${investigation.steps?.length ?? 0} steps done).`,
    );
  }
  if (decision) {
    const picked = decision.outcome?.optionId
      ? decision.options?.find((o) => o.id === decision.outcome?.optionId)
      : undefined;
    lines.push(
      `Decision card: ${short(decision.conclusion)} ` +
        (decision.outcome
          ? `Outcome: ${decision.outcome.kind}${picked ? ` (${short(picked.label)})` : ''}.`
          : 'Waiting for the user to pick an option.'),
    );
  }
  if (connectorDraft)
    lines.push(
      `Saved draft: ${connectorDraft.operation} on ${connectorDraft.connection}, version ${connectorDraft.version}. Details in get_chat_work.`,
    );
  if (customerReply)
    lines.push(
      `Customer reply draft for Zendesk ticket ${customerReply.ticketId}, version ${customerReply.version}.`,
    );
  return `Where the user is (from Supahelp, not typed by the user):\n${lines.map((l) => `- ${l}`).join('\n')}`;
}
