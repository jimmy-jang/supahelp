import type {
  RequestQueueMetrics,
  RequestRoutingSource,
} from '@supahelp/contracts/sync';
import type {
  PublicationCommand,
  PublicationResults,
} from '@supahelp/contracts/playbooks';
import type {
  AutoRunProgress,
  AutoRunSettings,
  TeamAutoRun,
  TeamInsights,
} from '@supahelp/contracts/auto-run';
import type {
  Customer,
  CustomerSave,
  TeamCustomerPage,
} from '@supahelp/contracts/cases';
import type {
  RequestDestination,
  RequestQueuePage,
  RequestView,
  SyncLease,
  SyncPage,
  SyncReceipt,
  WorkPage,
} from '../../contracts/sync';
import type { ZendeskReplyWatch } from '@supahelp/contracts/sync';
import type { SyncTransport } from '../features/sync/service';
import { AccountApiError } from './account-api.ts';

export function teamApi(
  origin: string,
  token: (signal: AbortSignal) => Promise<string | undefined>,
  request: typeof fetch = fetch,
  allowLoopback = false,
): SyncTransport {
  const url = new URL(origin);
  if (
    (url.protocol !== 'https:' &&
      !(
        allowLoopback &&
        url.protocol === 'http:' &&
        ['127.0.0.1', 'localhost'].includes(url.hostname)
      )) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error('invalid-sync-origin');
  async function call(
    path: string,
    method: string,
    body: unknown,
    signal: AbortSignal,
    binary = false,
    acceptsNull = false,
  ): Promise<unknown> {
    const bearer = await token(signal);
    if (!bearer) throw new AccountApiError(401, 'unauthenticated');
    const response = await request(url.origin + path, {
      method,
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': binary ? 'image/png' : 'application/json',
        ...(binary ? { 'X-Screenshot-Confirmed': 'true' } : {}),
      },
      body:
        body === undefined
          ? undefined
          : binary
            ? (body as Uint8Array<ArrayBuffer>)
            : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    const reader = response.body?.getReader();
    if (!reader) throw new AccountApiError();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > 2097152) {
          await reader.cancel();
          throw new AccountApiError();
        }
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = Buffer.concat(chunks);
    if (!response.ok) {
      let code = 'unavailable';
      try {
        code = JSON.parse(bytes.toString()).error.code;
      } catch {}
      throw new AccountApiError(response.status, code);
    }
    if (response.headers.get('content-type')?.startsWith('image/png'))
      return bytes;
    const value = JSON.parse(bytes.toString());
    if (
      value.ok !== true ||
      (!(acceptsNull && value.value === null) &&
        (!value.value || typeof value.value !== 'object'))
    )
      throw new AccountApiError();
    return value.value;
  }
  const root = (workspace: string) => {
    if (!/^[a-f0-9-]{36}$/.test(workspace)) throw new AccountApiError();
    return `/v1/workspaces/${workspace}`;
  };
  const customerPath = (workspace: string, caseId: string) => {
    if (!/^[a-f0-9-]{36}$/i.test(caseId)) throw new AccountApiError();
    return root(workspace) + `/cases/${caseId}/customers`;
  };
  function organizationPath(organizationId: string) {
    if (!/^[a-f0-9-]{36}$/i.test(organizationId)) throw new AccountApiError();
    return `/v1/organizations/${organizationId}`;
  }
  const workPath = (organizationId: string) =>
    organizationPath(organizationId) + '/my-work';
  const requestPath = (organizationId: string) =>
    organizationPath(organizationId) + '/requests';
  function requestDetail(organizationId: string, id: string) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw new AccountApiError();
    return requestPath(organizationId) + '/' + id;
  }
  const transfersPath = (org: string) =>
    organizationPath(org) + '/ownership-transfers';
  return {
    listTransfers: async (org, target, signal) =>
      (await call(
        transfersPath(org) + (target ? '?' + new URLSearchParams(target) : ''),
        'GET',
        undefined,
        signal,
      )) as import('../../contracts/sync').TransferList,
    offerTransfer: async (org, draft, signal) =>
      (await call(
        transfersPath(org),
        'POST',
        draft,
        signal,
      )) as import('@supahelp/contracts/sync').TransferOffer,
    updateTransfer: async (org, command, signal) => {
      await call(
        transfersPath(org) + '/' + encodeURIComponent(command.id),
        'POST',
        command,
        signal,
        false,
        true,
      );
    },
    beginCaseEffect: async (org, workspaceId, effect, signal) =>
      (await call(
        transfersPath(org) +
          '/effects/' +
          encodeURIComponent(workspaceId) +
          '/begin',
        'POST',
        effect,
        signal,
      )) as { tracked: boolean },
    finishCaseEffect: async (org, workspaceId, id, signal) => {
      await call(
        transfersPath(org) +
          '/effects/' +
          encodeURIComponent(workspaceId) +
          '/finish',
        'POST',
        { id },
        signal,
        false,
        true,
      );
    },
    async publication<C extends PublicationCommand>(
      workspace: string,
      command: C,
      signal: AbortSignal,
    ) {
      return (await call(
        root(workspace) + '/published-playbooks',
        'POST',
        command,
        signal,
      )) as PublicationResults[C['action']];
    },
    zendeskReplyWatch: async (workspace, site, signal) => {
      try {
        return (await call(
          root(workspace) +
            '/zendesk-reply-watch?' +
            new URLSearchParams({ site }),
          'GET',
          undefined,
          signal,
        )) as ZendeskReplyWatch;
      } catch (error) {
        if (error instanceof AccountApiError && error.status === 404)
          return undefined;
        throw error;
      }
    },
    recordZendeskReplies: async (workspace, observation, signal) => {
      await call(
        root(workspace) + '/zendesk-reply-watch',
        'POST',
        observation,
        signal,
        false,
        true,
      );
    },
    requestQueue: async (
      organizationId,
      workspaceId,
      signal,
      after,
      metricsWorkspaceId,
    ) => {
      const query = new URLSearchParams();
      if (workspaceId) query.set('workspaceId', workspaceId);
      if (after) query.set('after', after);
      if (metricsWorkspaceId)
        query.set('metricsWorkspaceId', metricsWorkspaceId);
      return (await call(
        requestPath(organizationId) + '/queue?' + query,
        'GET',
        undefined,
        signal,
      )) as RequestQueuePage;
    },
    getTeamRequest: async (organizationId, id, signal) =>
      (await call(
        requestDetail(organizationId, id),
        'GET',
        undefined,
        signal,
      )) as RequestView,
    transitionTeamRequest: async (organizationId, id, command, signal) =>
      (await call(
        requestDetail(organizationId, id) + '/transition',
        'POST',
        command,
        signal,
        false,
        true,
      )) as RequestView | null,
    requestRoutingSource: async (organizationId, workspaceId, caseId, signal) =>
      (await call(
        requestPath(organizationId) +
          '/routing?' +
          new URLSearchParams({ workspaceId, caseId }),
        'GET',
        undefined,
        signal,
      )) as RequestRoutingSource,
    requestQueueMetrics: async (organizationId, workspaceId, signal) =>
      (await call(
        requestPath(organizationId) +
          '/queue/' +
          encodeURIComponent(workspaceId) +
          '/metrics',
        'GET',
        undefined,
        signal,
      )) as RequestQueueMetrics,
    listRequestDestinations: async (organizationId, signal, requestId) => {
      const { destinations } = (await call(
        (requestId
          ? requestDetail(organizationId, requestId)
          : requestPath(organizationId)) + '/directory',
        'GET',
        undefined,
        signal,
      )) as { destinations: RequestDestination[] };
      return destinations;
    },
    createRequest: async (organizationId, draft, signal) =>
      (await call(
        requestPath(organizationId),
        'POST',
        draft,
        signal,
      )) as RequestView,
    listMyWork: async (organizationId, query, signal) => {
      const params = new URLSearchParams({ bucket: query.bucket });
      if (query.cursor) params.set('cursor', query.cursor);
      if (query.requests) params.set('requests', '1');
      return (await call(
        workPath(organizationId) + '?' + params,
        'GET',
        undefined,
        signal,
      )) as WorkPage;
    },
    reviewMyWork: async (organizationId, review, signal) => {
      await call(
        workPath(organizationId) + '/review',
        'POST',
        review,
        signal,
        false,
        true,
      );
    },
    followUpMyWork: async (organizationId, followUp, signal) => {
      await call(
        workPath(organizationId) + '/follow-up',
        'PUT',
        followUp,
        signal,
        false,
        true,
      );
    },
    customers: async (workspace, caseId, signal, linkedOnly) => {
      const path = customerPath(workspace, caseId);
      if (linkedOnly) {
        const { customers, links, canWrite } = (await call(
          path + '?scope=linked',
          'GET',
          undefined,
          signal,
        )) as TeamCustomerPage;
        // Older servers ignore scope, but always include the linked customer.
        return {
          customers: customers.filter(({ id }) =>
            links.some(({ customerId }) => id === customerId),
          ),
          links,
          canWrite,
        };
      }
      const customers = new Map<string, Customer>();
      let after: string | undefined;
      for (;;) {
        const page = (await call(
          path + (after ? `?after=${encodeURIComponent(after)}` : ''),
          'GET',
          undefined,
          signal,
        )) as TeamCustomerPage;
        if (!page.canWrite)
          return {
            customers: page.customers,
            links: page.links,
            canWrite: false,
          };
        for (const customer of page.customers)
          customers.set(customer.id, customer);
        if (!page.next)
          return {
            customers: [...customers.values()],
            links: page.links,
            canWrite: true,
          };
        if (!/^[a-f0-9-]{36}$/.test(page.next) || (after && page.next <= after))
          throw new AccountApiError();
        after = page.next;
      }
    },
    saveCustomer: async (workspace, caseId, selection, signal) =>
      (await call(
        customerPath(workspace, caseId),
        'POST',
        selection,
        signal,
      )) as CustomerSave,
    allNotifications: async (s) =>
      (await call('/v1/notifications', 'GET', undefined, s)) as {
        events: import('../../contracts/sync').CaseNotification[];
        preferences: import('../../contracts/sync').NotificationPreferences;
      },
    getPreferences: async (s) =>
      (await call(
        '/v1/account/notification-preferences',
        'GET',
        undefined,
        s,
      )) as import('../../contracts/sync').NotificationPreferences,
    collaboration: async (w, s) =>
      (await call(
        root(w) + '/collaboration',
        'GET',
        undefined,
        s,
      )) as import('../../contracts/sync').CollaborationSnapshot,
    lookup: async (id, s, workspaceId) => {
      if (!/^[a-f0-9-]{36}$/.test(id)) throw new AccountApiError();
      const query = workspaceId
        ? '?' + new URLSearchParams({ workspaceId })
        : '';
      return (await call('/v1/cases/' + id + query, 'GET', undefined, s)) as {
        workspaceId: string;
        caseId: string;
      };
    },
    preferences: async (v, s) =>
      (await call(
        '/v1/account/notification-preferences',
        'PUT',
        v,
        s,
      )) as import('../../contracts/sync').NotificationPreferences,
    readEvent: async (w, id, s) =>
      call(root(w) + '/collaboration/read', 'POST', { id }, s),
    holdAnswer: async (w, v, s) =>
      call(root(w) + '/collaboration/answers', 'POST', v, s),
    cancelAnswer: async (w, id, s) =>
      call(root(w) + `/collaboration/answers/${id}/cancel`, 'POST', {}, s),
    checkAnswer: async (w, id, text, s) =>
      call(root(w) + `/collaboration/answers/${id}/check`, 'POST', { text }, s),
    privacy: async (w, id, s) =>
      (await call(
        root(w) + `/documents/${id}/privacy`,
        'GET',
        undefined,
        s,
      )) as {
        kind: 'case' | 'playbook';
        version: number;
        generation: number;
      },
    autoRun: async (w, s) =>
      (await call(root(w) + '/auto-run', 'GET', undefined, s)) as TeamAutoRun,
    saveAutoRun: async (w, v: AutoRunSettings, s) =>
      (await call(root(w) + '/auto-run', 'PUT', v, s)) as TeamAutoRun,
    progress: async (w, source, s) =>
      (await call(
        root(w) + `/auto-run/cursors?source=${encodeURIComponent(source)}`,
        'GET',
        undefined,
        s,
      )) as AutoRunProgress,
    saveProgress: async (w, v, s) =>
      (await call(root(w) + '/auto-run/cursors', 'POST', v, s)) as {
        source: string;
        cursor: string | null;
      },
    insights: async (w, from, to, s) =>
      (await call(
        root(w) +
          `/insights?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        'GET',
        undefined,
        s,
      )) as TeamInsights,
    authorize: async (w, s) =>
      (await call(
        root(w) + '/sync/authorize',
        'POST',
        undefined,
        s,
      )) as SyncLease,
    page: async (w, a, n, s) =>
      (await call(
        root(w) +
          `/sync/changes?caseWorkflow=1&after=${a}${n === undefined ? '' : `&sequence=${n}`}`,
        'GET',
        undefined,
        s,
      )) as SyncPage,
    operation: async (w, op, s) =>
      (await call(root(w) + '/sync/operations', 'POST', op, s)) as SyncReceipt,
    upload: async (w, d, id, b, s) => {
      await call(root(w) + `/documents/${d}/assets/${id}`, 'PUT', b, s, true);
    },
    download: async (w, d, id, s) =>
      (await call(
        root(w) + `/documents/${d}/assets/${id}`,
        'GET',
        undefined,
        s,
      )) as Buffer,
  };
}
