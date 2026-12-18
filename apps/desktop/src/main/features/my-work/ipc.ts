import type { IpcMain } from 'electron';
import type {
  RequestCommand,
  RequestDraft,
  WorkFollowUp,
  WorkQuery,
  WorkReview,
} from '../../../contracts/sync.ts';
import { uuid } from '../collaboration/questions.ts';
import type { ChatService } from '../chat/service.ts';
import type { MyWorkService } from './service.ts';

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const revision = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const requestText = (value: unknown, limit: number) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= limit;

export function registerMyWorkIpc(
  ipc: Pick<IpcMain, 'handle'>,
  service: MyWorkService,
  chats?: Pick<
    ChatService,
    'openRequestInvestigation' | 'hideRequestInvestigation'
  >,
) {
  ipc.handle('sync:transfer-list', async (_event, input) => {
    if (input?.caseId !== undefined && !uuid(input.caseId))
      return { ok: false, error: 'Invalid case.' };
    return {
      ok: true,
      value: await service.listTransfers(input?.context, input?.caseId),
    };
  });
  ipc.handle('sync:transfer-offer', async (_event, input) => {
    const draft = input?.draft;
    if (
      !draft ||
      !uuid(draft.commandId) ||
      !uuid(draft.workspaceId) ||
      !uuid(draft.caseId) ||
      !uuid(draft.recipientId) ||
      !revision(draft.expectedOwnerRevision)
    )
      return { ok: false, error: 'Invalid ownership offer.' };
    const {
      commandId,
      workspaceId,
      caseId,
      recipientId,
      expectedOwnerRevision,
    } = draft;
    return {
      ok: true,
      value: await service.offerTransfer(input.context, {
        commandId,
        workspaceId,
        caseId,
        recipientId,
        expectedOwnerRevision,
      }),
    };
  });
  ipc.handle('sync:transfer-update', async (_event, input) => {
    const { id, action, expectedOwnerRevision, confirmed } =
      input?.command ?? {};
    if (
      !uuid(id) ||
      !revision(expectedOwnerRevision) ||
      (action !== 'accept' && action !== 'decline' && action !== 'cancel') ||
      (action === 'accept' && confirmed !== true)
    )
      return { ok: false, error: 'Invalid ownership offer.' };
    await service.updateTransfer(input.context, {
      id,
      expectedOwnerRevision,
      ...(action === 'accept' ? { action, confirmed: true } : { action }),
    });
    return { ok: true, value: null };
  });
  ipc.handle('sync:request-investigation', async (_event, input) => {
    if (!chats || !uuid(input?.id))
      return { ok: false, error: 'Invalid request.' };
    const { organizationId, request } = await service.authorizeInvestigation(
      input.context,
      input.id,
    );
    return {
      ok: true,
      value: chats.openRequestInvestigation(
        { id: request.id, organizationId, workspaceId: request.destinationId },
        input.context,
      ),
    };
  });
  ipc.handle('sync:request-queue', async (_event, input) => {
    if (input?.after !== undefined && !uuid(input.after))
      return { ok: false, error: 'Invalid request cursor.' };
    return {
      ok: true,
      value: await service.requestQueue(
        input?.context,
        input?.after,
        input?.organizationWide === true,
      ),
    };
  });
  ipc.handle('sync:request-detail', async (_event, input) => {
    if (!uuid(input?.id)) return { ok: false, error: 'Invalid request.' };
    return {
      ok: true,
      value: await service.getTeamRequest(input.context, input.id),
    };
  });
  ipc.handle('sync:request-transition', async (_event, input) => {
    const command = input?.command;
    if (
      !uuid(input?.id) ||
      !record(command) ||
      !uuid(command.commandId) ||
      !revision(command.expectedVersion) ||
      command.expectedVersion === 0
    )
      return { ok: false, error: 'Invalid request update.' };
    const base = {
      commandId: command.commandId,
      expectedVersion: command.expectedVersion,
    } as Pick<RequestCommand, 'commandId' | 'expectedVersion'>;
    const { action, message } = command;
    const transition = async (next: RequestCommand) => {
      const value = await service.transitionTeamRequest(
        input.context,
        input.id,
        next,
      );
      if (action !== 'claim' && action !== 'answer')
        chats?.hideRequestInvestigation(input.id);
      return { ok: true, value };
    };
    if (action === 'claim' || action === 'release' || action === 'cancel')
      return transition({ ...base, action });
    if (
      (action === 'clarify' || action === 'answer' || action === 'return') &&
      typeof message === 'string' &&
      requestText(message, 8000)
    )
      return transition({ ...base, action, message });
    if (
      action === 'redirect' &&
      requestText(message, 8000) &&
      typeof message === 'string' &&
      typeof command.destinationId === 'string' &&
      uuid(command.destinationId) &&
      Array.isArray(command.audience) &&
      command.audience.length > 0 &&
      command.audience.length <= 50 &&
      command.audience.every((id) => uuid(id))
    )
      return transition({
        ...base,
        action,
        message,
        destinationId: command.destinationId,
        audience: command.audience,
      });
    return { ok: false, error: 'Invalid request update.' };
  });
  ipc.handle('sync:request-directory', async (_event, input) => {
    if (input?.requestId !== undefined && !uuid(input.requestId))
      return { ok: false, error: 'Invalid request.' };
    return {
      ok: true,
      value: await service.listRequestDestinations(
        input?.context,
        input?.requestId,
      ),
    };
  });
  ipc.handle('sync:request-routing', async (_event, input) => {
    const query = input?.query;
    if (
      !record(query) ||
      typeof query.caseId !== 'string' ||
      !uuid(query.caseId) ||
      !Array.isArray(query.evidence) ||
      query.evidence.length > 10 ||
      query.evidence.some((item) => !requestText(item, 8000))
    )
      return { ok: false, error: 'Invalid routing details.' };
    return {
      ok: true,
      value: await service.suggestRequestRoutes(input.context, {
        caseId: query.caseId,
        evidence: query.evidence,
      }),
    };
  });
  ipc.handle('sync:request-metrics', async (_event, input) => ({
    ok: true,
    value: await service.requestQueueMetrics(input?.context),
  }));
  ipc.handle('sync:request-create', async (_event, input) => {
    const draft = input?.draft;
    if (
      !record(draft) ||
      !uuid(draft.commandId) ||
      !uuid(draft.workspaceId) ||
      !uuid(draft.caseId) ||
      !uuid(draft.destinationId) ||
      (draft.assigneeId !== undefined && !uuid(draft.assigneeId)) ||
      !revision(draft.ownerRevision) ||
      (draft.suggestionAccepted !== undefined &&
        draft.suggestionAccepted !== true) ||
      'attachments' in draft ||
      !Array.isArray(draft.audience) ||
      draft.audience.length < 1 ||
      draft.audience.length > 50 ||
      draft.audience.some((id) => !uuid(id)) ||
      (draft.kind !== 'work' && draft.kind !== 'question') ||
      !requestText(draft.title, 100) ||
      !requestText(draft.brief, 8000) ||
      !Array.isArray(draft.evidence) ||
      draft.evidence.length > 8 ||
      draft.evidence.some((item) => !requestText(item, 1000)) ||
      (draft.dueAt !== undefined &&
        (typeof draft.dueAt !== 'string' ||
          draft.dueAt.length > 32 ||
          !Number.isFinite(Date.parse(draft.dueAt))))
    )
      return { ok: false, error: 'Invalid request details.' };
    const {
      commandId,
      workspaceId,
      caseId,
      destinationId,
      assigneeId,
      audience,
      ownerRevision,
      kind,
      title,
      brief,
      evidence,
      dueAt,
      suggestionAccepted,
    } = draft as RequestDraft;
    return {
      ok: true,
      value: await service.createRequest(input.context, {
        commandId,
        workspaceId,
        caseId,
        destinationId,
        assigneeId,
        audience,
        ownerRevision,
        kind,
        title,
        brief,
        evidence,
        dueAt,
        suggestionAccepted,
      }),
    };
  });
  ipc.handle('sync:my-work-list', async (_event, input) => {
    const query = input?.query;
    if (
      !record(query) ||
      !['needs-me', 'waiting', 'following', 'completed'].some(
        (v) => v === query.bucket,
      ) ||
      (query.cursor !== undefined &&
        (typeof query.cursor !== 'string' || query.cursor.length > 2048))
    )
      return { ok: false, error: 'Invalid My Work filter.' };
    return {
      ok: true,
      value: await service.list(input.context, {
        bucket: query.bucket,
        cursor: query.cursor,
        requests: query.requests === true,
      } as WorkQuery),
    };
  });
  ipc.handle('sync:my-work-review', async (_event, input) => {
    const review = input?.review;
    if (
      !record(review) ||
      !uuid(review.workspaceId) ||
      !uuid(review.caseId) ||
      !revision(review.securityGeneration) ||
      !Array.isArray(review.reviews) ||
      review.reviews.length < 1 ||
      review.reviews.length > 50 ||
      review.reviews.some(
        (item) =>
          !record(item) ||
          (item.kind !== 'returned-answer' &&
            item.kind !== 'returned-request' &&
            item.kind !== 'customer-reply') ||
          !uuid(item.subjectId) ||
          !revision(item.revision),
      )
    )
      return { ok: false, error: 'Invalid work review.' };
    const { workspaceId, caseId, securityGeneration, reviews } =
      review as WorkReview;
    await service.review(input.context, {
      workspaceId,
      caseId,
      securityGeneration,
      reviews: reviews.map(({ kind, subjectId, revision }) => ({
        kind,
        subjectId,
        revision,
      })),
    });
    return { ok: true, value: undefined };
  });
  ipc.handle('sync:my-work-follow-up', async (_event, input) => {
    const followUp = input?.followUp;
    if (
      !record(followUp) ||
      !uuid(followUp.workspaceId) ||
      !uuid(followUp.caseId) ||
      !revision(followUp.securityGeneration) ||
      (followUp.dueAt !== null &&
        (typeof followUp.dueAt !== 'string' ||
          followUp.dueAt.length > 32 ||
          !Number.isFinite(Date.parse(followUp.dueAt))))
    )
      return { ok: false, error: 'Invalid follow-up date.' };
    const { workspaceId, caseId, securityGeneration, dueAt } =
      followUp as WorkFollowUp;
    await service.followUp(input.context, {
      workspaceId,
      caseId,
      securityGeneration,
      dueAt,
    });
    return { ok: true, value: undefined };
  });
}
