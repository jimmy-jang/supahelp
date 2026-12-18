import type {
  TransferDraft,
  TransferOffer,
  TransferCommand,
  TeamCaseEffect,
} from '@supahelp/contracts/sync';
import type {
  PublicationCommand,
  PublicationResults,
} from '@supahelp/contracts/playbooks';
import {
  maskRequestText,
  type RequestQueueMetrics,
  type RequestRoutingSource,
} from '@supahelp/contracts/sync';
import { suggestRoutes, type RoutingContext } from '../chat/request-routing.ts';
import type { ContextStamp } from '../../../contracts/accounts.ts';
import type {
  RequestCommand,
  RequestDestination,
  RequestQueuePage,
  RequestDraft,
  RequestRoutingInput,
  TransferList,
  RequestView,
  WorkFollowUp,
  WorkPage,
  WorkQuery,
  WorkResult,
  WorkReview,
} from '../../../contracts/sync.ts';
import { AccountApiError } from '../../integrations/account-api.ts';
import type { AccountService } from '../accounts/service.ts';

export type WorkTransport = {
  listTransfers?(
    org: string,
    target: { workspaceId: string; caseId: string } | undefined,
    signal: AbortSignal,
  ): Promise<TransferList>;
  offerTransfer?(
    org: string,
    draft: TransferDraft,
    signal: AbortSignal,
  ): Promise<TransferOffer>;
  updateTransfer?(
    org: string,
    command: TransferCommand,
    signal: AbortSignal,
  ): Promise<void>;
  beginCaseEffect?(
    org: string,
    workspaceId: string,
    effect: TeamCaseEffect,
    signal: AbortSignal,
  ): Promise<{ tracked: boolean }>;
  finishCaseEffect?(
    org: string,
    workspaceId: string,
    effectId: string,
    signal: AbortSignal,
  ): Promise<void>;

  publication?<C extends PublicationCommand>(
    workspace: string,
    command: C,
    signal: AbortSignal,
  ): Promise<PublicationResults[C['action']]>;
  requestRoutingSource?(
    organizationId: string,
    workspaceId: string,
    caseId: string,
    signal: AbortSignal,
  ): Promise<RequestRoutingSource>;
  requestQueueMetrics?(
    organizationId: string,
    workspaceId: string,
    signal: AbortSignal,
  ): Promise<RequestQueueMetrics>;

  requestQueue?(
    organizationId: string,
    workspaceId: string | undefined,
    signal: AbortSignal,
    after?: string,
    metricsWorkspaceId?: string,
  ): Promise<RequestQueuePage>;
  getTeamRequest?(
    organizationId: string,
    id: string,
    signal: AbortSignal,
  ): Promise<RequestView>;
  transitionTeamRequest?(
    organizationId: string,
    id: string,
    command: RequestCommand,
    signal: AbortSignal,
  ): Promise<RequestView | null>;
  listRequestDestinations?(
    organizationId: string,
    signal: AbortSignal,
    requestId?: string,
  ): Promise<RequestDestination[]>;
  createRequest?(
    organizationId: string,
    draft: RequestDraft,
    signal: AbortSignal,
  ): Promise<RequestView>;
  listMyWork?(
    organizationId: string,
    query: WorkQuery,
    signal: AbortSignal,
  ): Promise<WorkPage>;
  reviewMyWork?(
    organizationId: string,
    review: WorkReview,
    signal: AbortSignal,
  ): Promise<void>;
  followUpMyWork?(
    organizationId: string,
    followUp: WorkFollowUp,
    signal: AbortSignal,
  ): Promise<void>;
};

function workFailure(error: unknown): Exclude<WorkResult, { state: 'ready' }> {
  if (error instanceof AccountApiError) {
    if (error.status === 401 || error.status === 403)
      return { state: 'denied' };
    if (error.status === 404) return { state: 'unavailable' };
  }
  if (
    error instanceof TypeError ||
    (error instanceof Error && error.name === 'TimeoutError')
  )
    return { state: 'offline' };
  return { state: 'error' };
}

export class MyWorkService {
  private readonly accounts: Pick<
    AccountService,
    'assertCurrentContext' | 'snapshot'
  >;
  private readonly transport: WorkTransport | undefined;
  private readonly signal: () => AbortSignal;
  constructor(
    accounts: Pick<AccountService, 'assertCurrentContext' | 'snapshot'>,
    transport: WorkTransport | undefined,
    signal: () => AbortSignal,
  ) {
    this.accounts = accounts;
    this.transport = transport;
    this.signal = signal;
  }
  private scope(context: ContextStamp, write = false) {
    this.accounts.assertCurrentContext(context);
    if (context.context.kind !== 'team' || !context.accountId)
      throw Error('Select a team workspace.');
    const { organizationId } = context.context;
    const view = this.accounts.snapshot().view;
    const organization = view?.organizations.find(
      (o) => o.id === organizationId,
    );
    if (!organization || !['active', 'read-only'].includes(organization.access))
      throw new AccountApiError(403, 'access-inactive');
    if (write && organization.access !== 'active')
      throw new AccountApiError(403, 'sync-read-only');
    const workspaces = new Set(
      view?.workspaces
        .filter(
          (w) =>
            w.organizationId === organizationId &&
            (!write || w.role !== 'viewer'),
        )
        .map((w) => w.id),
    );
    return { organizationId, workspaces };
  }
  async list(context: ContextStamp, query: WorkQuery): Promise<WorkResult> {
    try {
      const { organizationId } = this.scope(context);
      if (!this.transport?.listMyWork) return { state: 'unavailable' };
      const page = await this.transport.listMyWork(
        organizationId,
        query,
        this.signal(),
      );
      const { workspaces } = this.scope(context);
      if (
        page.rows.some(
          (row) =>
            row.organizationId !== organizationId ||
            !workspaces.has(row.workspaceId),
        )
      )
        return { state: 'denied' };
      return { state: 'ready', page };
    } catch (error) {
      this.accounts.assertCurrentContext(context);
      return workFailure(error);
    }
  }
  async authorizeInvestigation(context: ContextStamp, id: string) {
    const { organizationId, workspaces } = this.scope(context, true);
    const request = await this.getTeamRequest(context, id);
    if (
      request.relationship !== 'responder' ||
      request.state !== 'claimed' ||
      context.context.kind !== 'team' ||
      context.context.workspaceId !== request.destinationId ||
      !workspaces.has(request.destinationId)
    )
      throw Error('request-chat-unavailable');
    this.scope(context, true);
    return { organizationId, request };
  }

  async investigationContext(
    context: ContextStamp,
    target: { id: string; organizationId: string; workspaceId: string },
  ) {
    if (
      context.context.kind !== 'team' ||
      target.organizationId !== context.context.organizationId ||
      target.workspaceId !== context.context.workspaceId
    )
      throw Error('request-chat-unavailable');
    const { request } = await this.authorizeInvestigation(context, target.id);
    return [
      request.title,
      request.brief,
      ...request.evidence,
      request.question,
      request.answer,
      request.routingNote,
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 12_000);
  }

  async requestQueue(
    context: ContextStamp,
    after?: string,
    organizationWide = false,
  ) {
    const { organizationId, workspaces } = this.scope(context);
    if (
      context.context.kind !== 'team' ||
      !workspaces.has(context.context.workspaceId)
    )
      throw Error('Open a receiving workspace to see its requests.');
    const { workspaceId } = context.context;
    if (!this.transport?.requestQueue)
      throw Error('Team requests are unavailable.');
    const queue = await this.transport.requestQueue(
      organizationId,
      organizationWide ? undefined : workspaceId,
      this.signal(),
      after,
      workspaceId,
    );
    const current = this.scope(context).workspaces;
    if (
      !current.has(workspaceId) ||
      queue.rows.some((row) => !current.has(row.destinationId))
    )
      throw Error('The receiving workspace is no longer available.');
    return queue;
  }

  async getTeamRequest(context: ContextStamp, id: string) {
    const { organizationId } = this.scope(context);
    if (!this.transport?.getTeamRequest)
      throw Error('Team requests are unavailable.');
    const view = await this.transport.getTeamRequest(
      organizationId,
      id,
      this.signal(),
    );
    const { workspaces } = this.scope(context);
    if (
      view.id !== id ||
      (view.relationship === 'responder' && !workspaces.has(view.destinationId))
    )
      throw Error('Team request is unavailable.');
    return view;
  }

  async transitionTeamRequest(
    context: ContextStamp,
    id: string,
    command: RequestCommand,
  ) {
    const { organizationId } = this.scope(context, true);
    if (!this.transport?.transitionTeamRequest)
      throw Error('Team requests are unavailable.');
    const view = await this.transport.transitionTeamRequest(
      organizationId,
      id,
      command,
      this.signal(),
    );
    const { workspaces } = this.scope(context, true);
    if (view === null && command.action === 'redirect') return null;
    if (
      !view ||
      view.id !== id ||
      (view.relationship === 'responder' && !workspaces.has(view.destinationId))
    )
      throw Error('Team request is unavailable.');
    return view;
  }

  async listRequestDestinations(context: ContextStamp, requestId?: string) {
    const { organizationId } = this.scope(context);
    if (!this.transport?.listRequestDestinations)
      throw Error('Team requests are unavailable.');
    const destinations = await this.transport.listRequestDestinations(
      organizationId,
      this.signal(),
      requestId,
    );
    this.scope(context);
    return destinations;
  }

  async listTransfers(
    context: ContextStamp,
    caseId?: string,
  ): Promise<TransferList> {
    const { organizationId } = this.scope(context);
    const target =
      caseId && context.context.kind === 'team'
        ? { caseId, workspaceId: context.context.workspaceId }
        : undefined;
    try {
      const result = await this.transport?.listTransfers?.(
        organizationId,
        target,
        this.signal(),
      );
      const { workspaces } = this.scope(context);
      return {
        enabled: result?.enabled ?? false,
        offers: (result?.offers ?? []).filter(
          ({ workspaceId, caseId }) =>
            workspaces.has(workspaceId) &&
            (!target ||
              (target.workspaceId === workspaceId && target.caseId === caseId)),
        ),
      };
    } catch (error) {
      this.scope(context);
      if (
        error instanceof AccountApiError &&
        error.status === 404 &&
        error.code === 'unavailable'
      )
        return { enabled: false, offers: [] };
      throw error;
    }
  }

  async offerTransfer(context: ContextStamp, draft: TransferDraft) {
    const { organizationId, workspaces } = this.scope(context, true);
    if (
      context.context.kind !== 'team' ||
      context.context.workspaceId !== draft.workspaceId ||
      !workspaces.has(draft.workspaceId) ||
      !this.transport?.offerTransfer
    )
      throw Error('Open the home workspace to offer ownership.');
    const result = await this.transport.offerTransfer(
      organizationId,
      draft,
      this.signal(),
    );
    this.scope(context, true);
    return result;
  }

  async updateTransfer(context: ContextStamp, command: TransferCommand) {
    const { organizationId } = this.scope(context, true);
    if (!this.transport?.updateTransfer)
      throw Error('Ownership transfers are unavailable.');
    await this.transport.updateTransfer(organizationId, command, this.signal());
    this.scope(context, true);
  }

  async suggestRequestRoutes(
    context: ContextStamp,
    input: RequestRoutingInput,
  ) {
    const { organizationId, workspaces } = this.scope(context, true);
    if (
      context.context.kind !== 'team' ||
      !workspaces.has(context.context.workspaceId)
    )
      throw Error('The source workspace is no longer available.');
    const { workspaceId } = context.context;
    const signal = this.signal();
    const transport = this.transport;
    if (!transport?.requestRoutingSource)
      throw Error('Routing suggestions are unavailable.');
    const evidence = input.evidence.map(maskRequestText);
    let publications: RoutingContext['publications'] = [];
    if (evidence.some((text) => text.trim()) && transport.publication) {
      try {
        // Match on this device so request evidence never becomes a search query on the API.
        publications = (
          await transport.publication(
            workspaceId,
            { action: 'search', query: '' },
            signal,
          )
        ).items;
      } catch (error) {
        if (!(error instanceof AccountApiError) || error.status !== 404)
          throw error;
      }
    }
    signal.throwIfAborted();
    if (!this.scope(context, true).workspaces.has(workspaceId))
      throw Error('The source workspace is no longer available.');
    const source = await transport.requestRoutingSource(
      organizationId,
      workspaceId,
      input.caseId,
      signal,
    );
    const suggestions = await suggestRoutes({
      ...source,
      publications,
      evidence,
    });
    signal.throwIfAborted();
    if (!this.scope(context, true).workspaces.has(workspaceId))
      throw Error('The source workspace is no longer available.');
    return { destinations: source.destinations, suggestions };
  }

  async requestQueueMetrics(context: ContextStamp) {
    const { organizationId, workspaces } = this.scope(context);
    if (
      context.context.kind !== 'team' ||
      !workspaces.has(context.context.workspaceId) ||
      !this.transport?.requestQueueMetrics
    )
      throw Error('Queue metrics are unavailable.');
    const { workspaceId } = context.context;
    const result = await this.transport.requestQueueMetrics(
      organizationId,
      workspaceId,
      this.signal(),
    );
    if (!this.scope(context).workspaces.has(workspaceId))
      throw Error('The receiving workspace is no longer available.');
    return result;
  }

  async createRequest(context: ContextStamp, draft: RequestDraft) {
    const { organizationId, workspaces } = this.scope(context, true);
    if (
      !workspaces.has(draft.workspaceId) ||
      (context.context.kind === 'team' &&
        context.context.workspaceId !== draft.workspaceId)
    )
      throw Error('Open the source workspace to send this request.');
    if (!this.transport?.createRequest)
      throw Error('Team requests are unavailable.');
    try {
      const result = await this.transport.createRequest(
        organizationId,
        draft,
        this.signal(),
      );
      if (!this.scope(context, true).workspaces.has(draft.workspaceId))
        throw Error('The source workspace is no longer available.');
      return result;
    } catch (error) {
      this.scope(context, true);
      if (
        error instanceof AccountApiError &&
        error.status === 404 &&
        error.code === 'not-found'
      )
        throw Error('This record is unavailable.');
      throw error;
    }
  }

  async review(context: ContextStamp, input: WorkReview) {
    return this.mutate(context, input.workspaceId, (orgId, signal) =>
      this.transport?.reviewMyWork?.(orgId, input, signal),
    );
  }
  async followUp(context: ContextStamp, input: WorkFollowUp) {
    return this.mutate(context, input.workspaceId, (orgId, signal) =>
      this.transport?.followUpMyWork?.(orgId, input, signal),
    );
  }
  private async mutate(
    context: ContextStamp,
    workspaceId: string,
    command: (orgId: string, signal: AbortSignal) => Promise<void> | undefined,
  ) {
    const { organizationId, workspaces } = this.scope(context, true);
    if (!workspaces.has(workspaceId))
      throw Error('My Work is read-only for this workspace.');
    const pending = command(organizationId, this.signal());
    if (!pending) throw Error('My Work is unavailable.');
    await pending;
    this.accounts.assertCurrentContext(context);
  }
}
