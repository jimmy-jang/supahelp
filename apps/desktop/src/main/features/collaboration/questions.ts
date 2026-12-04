import type { CaseOperation, CaseService } from '../cases/service';
import { maskForTeam } from '../cases/masking.ts';
import type { SyncService } from '../sync/service';

export const uuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );

type AnswerCommand =
  | {
      type: 'answer';
      id: string;
      caseId: string;
      entryId: string;
      base: number;
      text: string;
    }
  | { type: 'check-answer' | 'cancel-answer'; id: string; caseId?: string };

export async function changeQuestionAnswer(
  cases: CaseService,
  sync: SyncService,
  command: AnswerCommand,
  op: CaseOperation,
) {
  const guard = (write = false) => {
    cases.assertContext(op.context);
    op.guard?.();
    op.signal.throwIfAborted();
    return sync.guard(write);
  };
  guard(command.type === 'check-answer');
  if (!uuid(command.id)) throw Error('invalid-entry');
  if (command.type === 'answer') {
    const { caseId, entryId, base, text } = command;
    if (
      !uuid(caseId) ||
      !uuid(entryId) ||
      !Number.isSafeInteger(base) ||
      base < 1 ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 4000
    )
      throw Error('invalid-question-answer');
    return sync.onlineFor(op.context, (transport, workspace, signal) => {
      const lease = guard();
      const entry = sync
        .cases()
        .find((c) => c.id === caseId)
        ?.entries.find((e) => e.id === entryId);
      if (
        entry?.section !== 'questions' ||
        entry.recipientId !== lease.accountId ||
        entry.pill !== 'Open' ||
        entry.version !== base
      )
        throw Error('case-question-changed');
      if (!transport.holdAnswer) throw Error('sync-unavailable-operation');
      return transport.holdAnswer(
        workspace,
        {
          id: command.id,
          documentId: caseId,
          entryId,
          base,
          text: maskForTeam(text),
          enrollment: lease.enrollment,
        },
        AbortSignal.any([signal, op.signal]),
      );
    });
  }
  // The chat can only use candidates belonging to its attached case.
  const candidate = (await sync.collaboration()).candidates.find(
    (answer) =>
      answer.id === command.id &&
      (command.caseId === undefined || answer.documentId === command.caseId),
  );
  guard(command.type === 'check-answer');
  if (!candidate) throw Error('case-answer-unavailable');
  if (command.type === 'cancel-answer')
    return sync.onlineFor(op.context, (transport, workspace, signal) => {
      if (guard().enrollment !== candidate.enrollment)
        throw Error('case-answer-unavailable');
      if (!transport.cancelAnswer) throw Error('sync-unavailable-operation');
      return transport.cancelAnswer(
        workspace,
        command.id,
        AbortSignal.any([signal, op.signal]),
      );
    });

  const [clean] = await cases.mask(
    [{ id: 'answer', text: candidate.text }],
    op,
  );
  await sync.onlineFor(op.context, (transport, workspace, signal) => {
    guard(true);
    if (!transport.checkAnswer) throw Error('sync-unavailable-operation');
    return transport.checkAnswer(
      workspace,
      command.id,
      clean.text,
      AbortSignal.any([signal, op.signal]),
    );
  });
  await sync.sync();
}
