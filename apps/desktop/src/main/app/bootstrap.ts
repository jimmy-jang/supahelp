import { createAccountFetch } from '../integrations/account-fetch.ts';
import { AccountApiError } from '../integrations/account-api.ts';
import {
  actionReceipt,
  teamCaseEffects,
} from '../features/connections/actions.ts';
import type { AccountSnapshot, ContextStamp } from '../../contracts/accounts';
import { AutoRunCoordinator } from '../features/auto-run/coordinator';
import { WorkspaceSync } from '../features/sync/workspaces';
import { execFile } from 'node:child_process';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';
import { encryption } from '../platform/os-encryption.ts';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  Notification,
  shell,
} from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  registerAccountsIpc,
  scopedFeatureIpc,
} from '../features/accounts/ipc';
import { parseAppLink } from '../features/accounts/links';
import { AccountService } from '../features/accounts/service';
import { Intake } from '../features/auto-run/intake';
import { deviceName, installDevice } from '../features/auto-run/device';
import { registerAutoRunIpc } from '../features/auto-run/ipc';
import { RunQueue, RunSlots } from '../features/auto-run/queue';
import { Runner } from '../features/auto-run/runner';
import {
  AutoRunSettingsStore,
  AutoRunState,
  resolveAutoRunModel,
} from '../features/auto-run/settings';
import { registerCasesIpc } from '../features/cases/ipc';
import { ResolveService } from '../features/cases/resolve';
import { CaseService } from '../features/cases/service';
import { lookupRequester } from '../features/cases/requester';
import { CaseStore } from '../features/cases/store';
import { registerChatIpc } from '../features/chat/ipc';
import { ChatModels } from '../features/chat/models';
import { ChatService } from '../features/chat/service';
import { registerConnectionsIpc } from '../features/connections/ipc';
import { Connections } from '../features/connections/service';
import { registerLinearIpc } from '../features/linear/ipc';
import { LinearConnector } from '../features/linear/service';
import {
  autoRunScope,
  NotificationDelivery,
} from '../features/notifications/service';
import { registerMyWorkIpc } from '../features/my-work/ipc';
import { MyWorkService } from '../features/my-work/service';
import { registerPilotMetricsIpc } from '../features/pilot-metrics/ipc';
import { PilotMetrics } from '../features/pilot-metrics/service';
import { registerPlaybooksIpc } from '../features/playbooks/ipc';
import { PlaybookService } from '../features/playbooks/service';
import { registerCollaborationIpc } from '../features/collaboration/ipc';
import { TeamDocuments } from '../features/sync/documents';
import { registerSyncIpc } from '../features/sync/ipc';
import { registerQuickTourIpc } from '../features/tour/ipc';
import { SyncService } from '../features/sync/service';
import { registerZendeskIpc } from '../features/zendesk/ipc';
import { ZendeskConnector } from '../features/zendesk/service';
import { AccountApi } from '../integrations/account-api';
import { AuthKit } from '../integrations/authkit';
import { ClaudeCode } from '../integrations/claude-code';
import { Codex } from '../integrations/codex';
import type { CatalogRecord } from '../integrations/connection-oauth';
import { oauthApp } from '../integrations/oauth-apps';
import { OAuthBroker } from '../integrations/oauth-broker';
import { teamApi } from '../integrations/team-api';
import {
  ZendeskRemote,
  zendeskSubdomain,
  type ZendeskRecord,
} from '../integrations/zendesk';
import { AccountCache } from '../platform/account-cache';
import { AuthStore } from '../platform/auth-store';
import { ChatResources } from '../platform/chat-resources';
import { ChatStore } from '../platform/chat-store';
import { ConnectionStore } from '../platform/connection-store';
import type { LinearRecord } from '../platform/linear-store';
import { LocalAccess } from '../platform/local-access';
import { ModelCredentials } from '../platform/model-credentials';
import { PersonalRecovery } from '../platform/personal-workspace-recovery';
import {
  PersonalWorkspace,
  personalDirectory,
} from '../platform/personal-workspace';
import { PlaybookScreenshots } from '../platform/playbook-screenshots';
import { isTrustedSender } from '../ipc/trusted-sender.ts';
import {
  checkNow,
  getUpdateState,
  installNow,
  onUpdateState,
} from './updates.ts';
import { createWindow, rendererLocation } from '../window';
import { closeBeforeQuit } from '../window-close';
import { startAccountPolling } from './account-polling.ts';
import { connectLinks, routeLink } from './links.ts';

// macOS knows the full name; elsewhere the login name is the best there is.
async function deviceUserName() {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await promisify(execFile)('/usr/bin/id', ['-F']);
      if (stdout.trim()) return stdout.trim();
    }
  } catch {}
  try {
    return userInfo().username;
  } catch {
    return undefined;
  }
}

export async function startApplication() {
  let window: BrowserWindow | undefined;
  const profile = app.getPath('userData');
  const guest = personalDirectory(profile, null);
  await mkdir(guest, { recursive: true, mode: 0o700 });
  const localAccess = new LocalAccess(
    path.join(app.getPath('userData'), 'local-access.enc'),
    encryption,
  );
  let accountApi: AccountApi | undefined, auth: AuthKit | undefined;
  const accountConfig =
    process.env.SUPAHELP_WORKOS_CLIENT_ID || process.env.SUPAHELP_API_BASE_URL
      ? {
          clientId: process.env.SUPAHELP_WORKOS_CLIENT_ID,
          apiBaseUrl: process.env.SUPAHELP_API_BASE_URL,
        }
      : __SUPAHELP_ACCOUNT_CONFIG__;
  // Only `npm start` may use a local HTTP account API; packaged builds require HTTPS.
  const localApi = !app.isPackaged;
  const accountFetch = createAccountFetch();
  try {
    if (accountConfig.clientId && accountConfig.apiBaseUrl) {
      auth = new AuthKit({
        clientId: accountConfig.clientId,
        store: new AuthStore(
          path.join(app.getPath('userData'), 'account.enc'),
          encryption,
        ),
        openExternal: (url) => shell.openExternal(url),
        logout: (token) => accountApi!.logout(token),
      });
      accountApi = new AccountApi(
        accountConfig.apiBaseUrl,
        (signal) => auth!.token(signal),
        accountFetch,
        localApi,
      );
    }
  } catch {
    auth = undefined;
    accountApi = undefined;
  }
  let accountChanged = (_snapshot: AccountSnapshot) => {};
  const accounts = new AccountService({
    deviceName: await deviceUserName(),
    signInRequired: app.isPackaged,
    individualBillingRequired:
      __SUPAHELP_INDIVIDUAL_BILLING__ ||
      (!app.isPackaged && process.env.SUPAHELP_INDIVIDUAL_BILLING === '1'),
    auth,
    cache: new AccountCache(
      path.join(app.getPath('userData'), 'account-view.enc'),
      encryption,
    ),
    api: accountApi,
    access: localAccess,
    changed: (snapshot) => {
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send('accounts:changed', snapshot);
      accountChanged(snapshot);
    },
    invalidate: async (context, keepModelLogin) => {
      const previous = storageAccount;
      if (!keepModelLogin) {
        await coordinator.close('Supahelp sign-in changed');
        await workspaces.close();
        if (previous && previous !== context.accountId)
          await rm(path.join(teamDirectory, previous), {
            recursive: true,
            force: true,
          });
        for (const n of nativeNotifications.values()) n.close();
        nativeNotifications.clear();
        models.close();
      } else {
        models.cancelDocumentDrafts();
      }
      cases.cancelPending();
      chats.refreshTools();
      resources.clear();
      screenshots.clear();
      await personal.activate(context.accountId);
      storageAccount = context.accountId;
      if (context.generation !== accounts.generation()) return;
      const session = accounts.authenticationGeneration();
      if (sessionReady !== session) coordinator.resume();
      sessionReady = session;
      accountChanged(accounts.snapshot());
    },
    saveExport: async (data) => {
      if (!window) return false;
      const generation = accounts.generation();
      const result = await dialog.showSaveDialog(window, {
        title: 'Export organization data',
        defaultPath: 'supahelp-organization.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (
        result.canceled ||
        !result.filePath ||
        accounts.generation() !== generation
      )
        return false;
      const temporary = `${result.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, data, { mode: 0o600 });
        if (accounts.generation() !== generation) return false;
        await rename(temporary, result.filePath);
        return true;
      } finally {
        await rm(temporary, { force: true });
      }
    },
  });
  let notificationDelivery: NotificationDelivery | undefined;
  // Set once cases exist; chats and actions drive the live case statuses.
  let refreshCases = () => {};
  const publish = (channel: string, value: Record<string, any>) => {
    if (
      [
        'chat:changed',
        'linear:changed',
        'zendesk:changed',
        'connections:changed',
      ].includes(channel)
    )
      refreshCases();
    void accounts
      .scopeSnapshot(channel, value)
      .then((snapshot) => {
        if (accounts.generation() !== snapshot.context.generation) return;
        if (
          window &&
          !window.isDestroyed() &&
          !window.webContents.isDestroyed()
        )
          window.webContents.send(channel, snapshot);
        if (
          notificationDelivery &&
          ['linear:changed', 'zendesk:changed', 'connections:changed'].includes(
            channel,
          )
        ) {
          const scope = `${accounts.principal() ?? 'anonymous'}/personal`;
          const values = snapshot as Record<string, any>;
          const actions =
            values.actions ??
            values.connections?.flatMap(
              (c: Record<string, any>) => c.actions ?? [],
            ) ??
            [];
          void notificationDelivery.observe(scope, actions).catch(() => {});
        }
      })
      .catch(() => {});
  };
  const linear = new LinearConnector(
    new ConnectionStore<LinearRecord>(
      path.join(app.getPath('userData'), 'linear.enc'),
      encryption,
    ),
    (url) => shell.openExternal(url),
    (snapshot) => publish('linear:changed', snapshot),
    undefined,
    {
      principal: () => accounts.principal(),
      generation: () => accounts.authenticationGeneration(),
      canUse: () => accounts.canUseInBackground('linear'),
      canManage: () => accounts.canManageConnection('linear'),
    },
  );
  const zendesk = new ZendeskConnector(
    new ConnectionStore<ZendeskRecord>(
      path.join(app.getPath('userData'), 'zendesk.enc'),
      encryption,
    ),
    (url) => shell.openExternal(url),
    (snapshot) => publish('zendesk:changed', snapshot),
    // Same rule as the auto-run IPC's `available`.
    (record, save, open) =>
      new ZendeskRemote(
        record,
        save,
        open,
        undefined,
        undefined,
        () => coordinator.active,
      ),
    (() => {
      try {
        return oauthApp('zendesk').clientId;
      } catch {
        return undefined;
      }
    })(),
    {
      principal: () => accounts.principal(),
      generation: () => accounts.authenticationGeneration(),
      canUse: () => accounts.canUseInBackground('zendesk'),
      canManage: () => accounts.canManageConnection('zendesk'),
    },
  );
  const modelCredentials = new ModelCredentials(
    path.join(app.getPath('userData'), 'model-credentials'),
    encryption,
    () => accounts.principal(),
  );
  const provider = new ClaudeCode(
    path.join(app.getPath('userData'), 'claude.json'),
    path.join(app.getPath('userData'), 'chat-workspace'),
    modelCredentials,
  );
  const connections = new Connections(
    (id) =>
      new ConnectionStore<CatalogRecord>(
        path.join(app.getPath('userData'), 'connections', `${id}.enc`),
        encryption,
      ),
    (url) => shell.openExternal(url),
    (snapshot) => publish('connections:changed', snapshot),
    undefined,
    {
      principal: () => accounts.principal(),
      generation: () => accounts.authenticationGeneration(),
      canUse: (id) => accounts.canUseInBackground(`catalog:${id}`),
      canManage: (id) => accounts.canManageConnection(`catalog:${id}`),
    },
    accountConfig.apiBaseUrl && auth
      ? new OAuthBroker(
          accountConfig.apiBaseUrl,
          (signal) => auth!.token(signal),
          localApi,
        )
      : undefined,
    // The user's own MCP servers and APIs are saved one file each.
    async () =>
      (
        await readdir(path.join(app.getPath('userData'), 'connections')).catch(
          () => [],
        )
      )
        .map((file) => file.replace(/\.enc$/, ''))
        .filter((id) => /^custom-(mcp|api)-[0-9a-f]{8}$/.test(id)),
    app.isPackaged ? ['google-drive', 'teams'] : ['teams'],
  );
  const cases: CaseService = new CaseService(
    new CaseStore(path.join(guest, 'cases.db')),
    (snapshot) => publish('cases:changed', snapshot),
    {
      context: () => accounts.snapshot().context,
      assertContext: (context) => accounts.assertCurrentContext(context),
      encryption,
      lookupRequester: (request, signal) =>
        lookupRequester(request, signal, zendesk, connections),
      zendeskSubdomain: () => {
        const { state, site } = zendesk.snapshot();
        return state === 'connected' && site
          ? zendeskSubdomain(site)
          : undefined;
      },
    },
  );
  const models: ChatModels = new ChatModels(
    path.join(app.getPath('userData'), 'models.json'),
    provider,
    new Codex(
      path.join(app.getPath('userData'), 'codex'),
      undefined,
      modelCredentials,
    ),
    linear,
    zendesk,
    connections,
    accounts,
    cases,
    (chatId, update) => chats.caseUpdated(chatId, update),
    modelCredentials,
  );
  const resources = new ChatResources(path.join(guest, 'projects.json'));
  const chatStore = await ChatStore.open(
    path.join(guest, 'chats'),
    'local-chats',
    encryption,
  );
  const chats = new ChatService(
    models,
    (snapshot) =>
      publish(
        'chat:changed',
        chats.visibleSnapshot(accounts.snapshot().context, snapshot),
      ),
    chatStore,
  );
  const books = new PlaybookService(cases, cases.store.books, (snapshot) =>
    publish('playbooks:changed', snapshot),
  );
  const allActions = () => [
    ...linear.snapshot().actions,
    ...zendesk.snapshot().actions,
    ...connections.snapshot().connections.flatMap((c) => c.actions ?? []),
  ];
  models.configureChatWork(chats, async (chatId) => {
    const generation = accounts.generation();
    const entries = [
      { capability: 'linear', actions: () => linear.snapshot().actions },
      { capability: 'zendesk', actions: () => zendesk.snapshot().actions },
      ...connections.snapshot().connections.map(({ id }) => ({
        capability: `catalog:${id}`,
        actions: () =>
          connections.snapshot().connections.find((item) => item.id === id)
            ?.actions ?? [],
      })),
    ];
    const groups = await Promise.all(
      entries.map(async ({ capability, actions }) => {
        if (
          !(await accounts.canUse(capability)) ||
          generation !== accounts.generation()
        )
          return [];
        return actions()
          .filter(
            (action) =>
              action.chatId === chatId &&
              (action.principal ?? null) === accounts.principal(),
          )
          .slice(0, 10)
          .map((action) => ({
            connector: capability,
            ...actionReceipt(action),
            ...(capability === 'zendesk'
              ? { ticketId: action.arguments.ticket_id, site: action.scope }
              : {}),
          }));
      }),
    );
    if (generation !== accounts.generation()) throw Error('chat-closed');
    return groups.flat();
  });
  cases.liveInputs = () => ({
    actions: allActions(),
    chats: chats.snapshot().chats,
  });
  refreshCases = () => cases.refresh();
  const hasUnsettledActions = (chatIds: string[], caseId?: string) => {
    const actions = allActions();
    return actions.some(
      (a) =>
        ((caseId !== undefined && a.source?.caseId === caseId) ||
          chatIds.includes(a.chatId)) &&
        ['pending', 'running', 'unknown'].includes(a.status),
    );
  };
  const resolve = new ResolveService(cases, books, (caseId) =>
    hasUnsettledActions(
      cases.snapshot().cases.find((c) => c.id === caseId)?.chatIds ?? [],
      caseId,
    ),
  );
  const screenshots = new PlaybookScreenshots(
    path.join(guest, 'playbook-screenshots'),
    {
      decode: (data) => {
        const image = nativeImage.createFromBuffer(data);
        const size = image.getSize();
        return { ...size, pixels: image.toBitmap() };
      },
      encode: (image) =>
        nativeImage
          .createFromBitmap(image.pixels, {
            width: image.width,
            height: image.height,
            scaleFactor: 1,
          })
          .toPNG(),
    },
  );
  const recovery = new PersonalRecovery(profile, encryption);
  const personal = new PersonalWorkspace({
    recovery,
    root: profile,
    encryption,
    cases,
    chats,
    models,
    resources,
    screenshots,
    chatStore,
  });
  accounts.recovery = {
    available: () => recovery.available(),
    restore: async (id, guard) => {
      await coordinator.close('Personal workspace is being restored', true);
      try {
        await personal.restore(id, guard);
      } finally {
        coordinator.resume();
      }
    },
  };
  const teamTransport =
    accountConfig.apiBaseUrl && auth
      ? teamApi(
          accountConfig.apiBaseUrl,
          (s) => auth!.token(s),
          accountFetch,
          localApi,
        )
      : undefined;
  const nativeNotifications = new Map<string, Notification>();
  const notifications = new NotificationDelivery(
    path.join(app.getPath('userData'), 'notifications.enc'),
    encryption,
    (event, hideDetails, origin) => {
      if (origin) accounts.assertBackgroundContext(origin);
      if (!Notification.isSupported()) return;
      const label =
        event.category === 'auto-run'
          ? (event.text ?? 'Auto run update')
          : event.category === 'question'
            ? 'An open question is for you'
            : event.category === 'handed-off'
              ? 'A case was handed to you'
              : event.category === 'brought-in'
                ? 'You were brought into a case'
                : event.category === 'approval'
                  ? 'A case needs approval'
                  : event.category === 'playbook-published'
                    ? 'A new Playbook was published'
                    : event.category === 'playbook-updated'
                      ? 'Your Playbook was updated'
                      : 'An action needs checking';
      const banner = new Notification({
        title: 'Supahelp',
        body: hideDetails ? 'You have an update in Supahelp.' : label,
      });
      nativeNotifications.set(event.id, banner);
      const context = accounts.snapshot().context;
      banner.on('click', () => {
        if (origin) {
          void openAutoRunNotification(origin, event.documentId).catch(
            () => {},
          );
          return;
        }
        if (accounts.principal() !== context.accountId) return;
        // Playbook banners only bring the app forward; the bell opens the Playbook.
        if (event.category.startsWith('playbook-')) {
          /* no case link */
        } else if (
          event.category === 'approval' ||
          event.category === 'failure'
        )
          accounts.receiveLocalCaseLink(event.documentId);
        else routeLink(`supahelp://case/${event.documentId}`);
        if (!window) openWindow();
        window?.show();
        window?.focus();
      });
      banner.on('close', () => nativeNotifications.delete(event.id));
      banner.on('failed', () => nativeNotifications.delete(event.id));
      banner.show();
    },
  );
  await notifications
    .observe(`${accounts.principal() ?? 'anonymous'}/personal`, [
      ...linear.snapshot().actions,
      ...zendesk.snapshot().actions,
      ...connections.snapshot().connections.flatMap((c) => c.actions ?? []),
    ])
    .catch(() => {});
  notificationDelivery = notifications;
  const teamDirectory = path.join(app.getPath('userData'), 'team');
  const syncOptions = {
    directory: teamDirectory,
    encryption,
    transport: teamTransport,
    cacheOpen: (accountId: string, workspaceId: string): boolean =>
      workspaces.hasCache(accountId, workspaceId),
  };
  const idleSync = new SyncService({ ...syncOptions, changed: () => {} });
  const workspaces = new WorkspaceSync((stamp) => {
    const knownCaseAuthority = new Map<string, string>();
    const sync = new SyncService({
      ...syncOptions,
      assertForeground: (context) => accounts.assertCurrentContext(context),
      assertSession: () => accounts.assertBackgroundContext(stamp),
      changed: () => {
        const current = new Map(
          sync.cases().map((record) => [record.id, record]),
        );
        for (const [id, authority] of knownCaseAuthority) {
          const c = current.get(id);
          if (!c || `${c.ownerId}/${c.ownerRevision ?? 0}` !== authority) {
            void Promise.all([
              linear.cancelCase(id),
              zendesk.cancelCase(id),
              connections.cancelCase(id),
            ]).catch(() => {});
          }
        }
        knownCaseAuthority.clear();
        for (const c of current.values())
          knownCaseAuthority.set(c.id, `${c.ownerId}/${c.ownerRevision ?? 0}`);
        const scope = coordinator.scope(stamp.context);
        if (scope?.sync === sync) scope.queue.synced();
        if (cases.team?.sync === sync) {
          cases.emit();
          books.refreshTeam();
        }
      },
      invalidated: () => {
        if (cases.team?.sync === sync) {
          cases.cancelPending();
          screenshots.clear();
          chats.refreshTools();
        }
      },
    });
    return sync;
  });
  const foregroundSync = async (context: ContextStamp) => {
    accounts.assertCurrentContext(context);
    const scope = coordinator.scope(context.context);
    if (!scope?.sync) throw Error('sync-disabled');
    await scope.sync.activate(scope.context);
    accounts.assertCurrentContext(context);
    return scope.sync;
  };
  const openAutoRunNotification = async (origin: ContextStamp, id: string) => {
    accounts.assertBackgroundContext(origin);
    if (origin.context.kind === 'team') {
      const scope = coordinator.scope(origin.context);
      if (!scope?.sync) return;
      const accessible = await scope.sync.onlineFor(
        scope.context,
        (t, w, s) =>
          t
            .lookup?.(id, s)
            .then((value) => value.workspaceId === w && value.caseId === id) ??
          Promise.resolve(false),
      );
      if (!accessible) return;
      accounts.assertBackgroundContext(origin);
      await accounts.receiveLink(`supahelp://case/${id}`);
    } else {
      if (cases.context().context.kind !== 'personal')
        await accounts.select({ kind: 'personal' });
      accounts.assertBackgroundContext(origin);
      accounts.receiveLocalCaseLink(id);
    }
    if (!window) openWindow();
    window?.show();
    window?.focus();
  };
  cases.teamChats = {
    get: (chatId) => chats.teamCase(chatId),
    link: (chatId, caseId) => chats.linkTeamCase(chatId, caseId),
    chats: (caseId) => chats.teamCaseChats(caseId),
  };
  accounts.documentsVisible = () => {
    try {
      if (!cases.team) return false;
      cases.team.sync.guard();
      return true;
    } catch {
      return false;
    }
  };
  screenshots.team = {
    active: () => accounts.snapshot().context.context.kind === 'team',
    allowed: (book, id) => cases.team?.sync.imageAllowed(book, id) ?? false,
    read: (book, id) => {
      if (!cases.team) throw Error('sync-disabled');
      return cases.team.sync.image(book, id);
    },
    save: (book, id, data) => {
      if (!cases.team) throw Error('sync-disabled');
      return cases.team.sync.saveImage(book, id, data);
    },
  };
  models.configurePlaybooks(books, chats);
  models.configureResolution(resolve, chats);
  for (const chat of chats.snapshot().chats)
    models.attachPlaybooks(chat.id, chat.playbookIds ?? []);
  registerAccountsIpc(
    ipcMain,
    () => window,
    rendererLocation(),
    accounts,
    async () => {
      const stamp = accounts.snapshot().context;
      if (!window || stamp.context.kind !== 'personal') return { saved: false };
      const guard = () => accounts.assertCurrentContext(stamp);
      await accounts.settled();
      guard();
      const documents = books.snapshot({
        context: stamp,
        signal: new AbortController().signal,
        guard,
      });
      const data = JSON.stringify(
        {
          chats: chats.visibleSnapshot(stamp).chats,
          cases: cases.snapshot().cases,
          playbooks: documents.playbooks,
          resolutionDrafts: documents.resolutions,
        },
        null,
        2,
      );
      const result = await dialog.showSaveDialog(window, {
        title: 'Export Personal work',
        defaultPath: 'supahelp-personal.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      guard();
      if (result.canceled || !result.filePath) return { saved: false };
      const temporary = `${result.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, data, { mode: 0o600, flag: 'wx' });
        guard();
        await rename(temporary, result.filePath);
        return { saved: true };
      } finally {
        await rm(temporary, { force: true });
      }
    },
  );
  registerQuickTourIpc(
    ipcMain,
    () => window,
    rendererLocation(),
    path.join(app.getPath('userData'), 'quick-tour.json'),
  );
  const trusted = (event: Electron.IpcMainInvokeEvent) =>
    isTrustedSender(event, window?.webContents, rendererLocation());
  ipcMain.handle('app:update-state', (event) =>
    trusted(event) ? getUpdateState() : undefined,
  );
  ipcMain.handle('app:update-check', (event) => {
    if (trusted(event)) checkNow();
  });
  ipcMain.handle('app:update-install', (event) => {
    if (trusted(event)) installNow();
  });
  onUpdateState((state) => {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send('app:update-state-changed', state);
  });
  const featureIpc = scopedFeatureIpc(
    ipcMain,
    () => window,
    rendererLocation(),
    accounts,
    async () => (await models.settings()).selected.provider,
    new Set(connections.snapshot().connections.map((item) => item.id)),
  );
  registerCollaborationIpc(
    featureIpc,
    cases,
    foregroundSync,
    accounts,
    teamTransport,
    notifications,
  );
  teamCaseEffects.capture = (chatId, sourceCaseId) => {
    const context = accounts.snapshot().context;
    const active = context.context;
    const attached = chats.teamCase(chatId);
    if (active.kind !== 'team' || !context.accountId) {
      if (attached)
        throw Error(
          'Return to the case workspace before approving this action.',
        );
      return;
    }
    const id = sourceCaseId ?? attached;
    if (!id) return;
    const record = cases.read(id, { context, signal: cases.operationSignal() });
    return {
      accountId: context.accountId,
      organizationId: active.organizationId,
      workspaceId: active.workspaceId,
      caseId: id,
      securityGeneration: record.securityGeneration ?? 1,
      ownerRevision: record.ownerRevision ?? 0,
    };
  };
  teamCaseEffects.begin = async (target, id, signal) => {
    const { context, accountId } = accounts.snapshot().context;
    if (
      context.kind !== 'team' ||
      context.workspaceId !== target.workspaceId ||
      context.organizationId !== target.organizationId ||
      accountId !== target.accountId
    )
      throw Error('Return to the case workspace before approving this action.');
    try {
      const result = await teamTransport?.beginCaseEffect?.(
        target.organizationId,
        target.workspaceId,
        {
          id,
          caseId: target.caseId,
          securityGeneration: target.securityGeneration,
          ownerRevision: target.ownerRevision,
        },
        signal,
      );
      return result?.tracked ?? false;
    } catch (error) {
      if (
        error instanceof AccountApiError &&
        error.status === 404 &&
        error.code === 'unavailable'
      )
        return false;
      throw error;
    }
  };
  teamCaseEffects.finish = async (target, id) => {
    if (accounts.snapshot().context.accountId !== target.accountId)
      throw Error('Return to the account that owns this action.');
    try {
      await teamTransport?.finishCaseEffect?.(
        target.organizationId,
        target.workspaceId,
        id,
        AbortSignal.timeout(15000),
      );
    } catch (error) {
      if (
        !(
          error instanceof AccountApiError &&
          error.status === 404 &&
          error.code === 'unavailable'
        )
      )
        throw error;
    }
  };
  const myWork = new MyWorkService(accounts, teamTransport, () =>
    cases.operationSignal(),
  );
  registerMyWorkIpc(featureIpc, myWork, chats);
  registerSyncIpc(featureIpc, cases, foregroundSync);
  registerCasesIpc(
    featureIpc,
    () => window,
    rendererLocation(),
    cases,
    chats,
    (caseId, chatIds) => hasUnsettledActions(chatIds, caseId),
    (url) => shell.openExternal(url),
    () => {
      const { view, deviceName } = accounts.snapshot();
      return view?.account.name || deviceName;
    },
  );
  registerPilotMetricsIpc(
    featureIpc,
    () => window,
    rendererLocation(),
    new PilotMetrics(cases),
    async (data, guard) => {
      if (!window) return false;
      guard();
      const result = await dialog.showSaveDialog(window, {
        title: 'Export local pilot counts',
        defaultPath: 'supahelp-pilot-counts.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      guard();
      if (result.canceled || !result.filePath) return false;
      const temporary = `${result.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, data, { mode: 0o600, flag: 'wx' });
        guard();
        await rename(temporary, result.filePath);
        return true;
      } finally {
        await rm(temporary, { force: true });
      }
    },
  );
  registerPlaybooksIpc(
    featureIpc,
    () => window,
    rendererLocation(),
    cases,
    books,
    resolve,
    models,
    chats,
    screenshots,
    async () => {
      if (!window) return;
      const result = await dialog.showOpenDialog(window, {
        title: 'Add Playbook screenshot',
        filters: [{ name: 'PNG screenshot', extensions: ['png'] }],
        properties: ['openFile'],
      });
      return result.canceled ? undefined : result.filePaths[0];
    },
    zendesk,
    {
      chooseExport: async (title) => {
        if (!window) return;
        const result = await dialog.showSaveDialog(window, {
          title: 'Export Playbook',
          defaultPath: `${title.replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'playbook'}.md`,
          filters: [{ name: 'Markdown', extensions: ['md'] }],
        });
        return result.canceled ? undefined : result.filePath;
      },
      openLink: (url) => shell.openExternal(url),
      copyMarkdown: (markdown) => clipboard.writeText(markdown),
    },
    () =>
      coordinator.scope(cases.context().context)?.state.available() ?? false,
  );
  registerLinearIpc(
    featureIpc,
    () => window,
    rendererLocation(),
    linear,
    chats,
  );
  registerZendeskIpc(
    featureIpc,
    () => window,
    rendererLocation(),
    zendesk,
    chats,
    (url) => shell.openExternal(url),
  );
  registerConnectionsIpc(
    featureIpc,
    () => window,
    rendererLocation(),
    connections,
    chats,
  );
  const setTimer = (run: () => void, ms: number) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  };
  const flushTeam = async (sync: SyncService) => {
    let cancel = () => {};
    await Promise.race([
      sync
        .sync()
        .then(() => sync.sync())
        .catch(() => {}),
      new Promise<void>((resolve) => {
        cancel = setTimer(resolve, 3_000);
      }),
    ]);
    cancel();
  };
  const device = await installDevice(
    path.join(app.getPath('userData'), 'device-id'),
  ).catch(() => undefined);
  cases.device = device;
  const slots = new RunSlots();
  let storageAccount: string | null = null;
  let sessionReady: number | undefined;
  const coordinator: AutoRunCoordinator = new AutoRunCoordinator({
    context: (context) => accounts.backgroundContext(context),
    create: (context) => {
      const sync =
        context.context.kind === 'team' ? workspaces.get(context) : undefined;
      const scopedCases = cases.forBackground(context, (stamp) =>
        accounts.assertBackgroundContext(stamp),
      );
      if (sync) scopedCases.team = new TeamDocuments(sync, scopedCases);
      const state = new AutoRunState({
        snapshot: () => {
          accounts.assertBackgroundContext(context);
          return { ...accounts.snapshot(), context };
        },
        read: (stamp) => {
          if (!sync) throw Error('sync-disabled');
          return sync.onlineFor(stamp, (t, w, s) => {
            if (!t.autoRun) throw Error('sync-disabled');
            return t.autoRun(w, s);
          });
        },
        write: (stamp, settings) => {
          if (!sync) throw Error('sync-disabled');
          return sync.onlineFor(stamp, (t, w, s) => {
            if (!t.saveAutoRun) throw Error('sync-disabled');
            return t.saveAutoRun(w, settings, s);
          });
        },
        changed: () => {
          if (
            coordinator.scope(cases.context().context)?.state === state &&
            window &&
            !window.isDestroyed() &&
            !window.webContents.isDestroyed()
          )
            window.webContents.send('auto-run:changed');
        },
      });
      const settings = new AutoRunSettingsStore(
        () => personal.chatStore,
        state,
      );
      const available = () => {
        if (!state.available()) return false;
        if (context.context.kind === 'personal' && !accounts.canUsePersonal())
          return false;
        try {
          sync?.guard(true);
          return true;
        } catch {
          return false;
        }
      };
      const intake = new Intake({
        cases: scopedCases,
        settings,
        zendesk,
        connections,
        ...(sync && {
          replyWatch: {
            load: (site, op) =>
              sync.onlineFor(
                op.context,
                (transport, id, signal) =>
                  transport.zendeskReplyWatch?.(
                    id,
                    site,
                    AbortSignal.any([op.signal, signal]),
                  ) ?? Promise.resolve(undefined),
              ),
            record: (observation, op) =>
              sync.onlineFor(op.context, (transport, id, signal) => {
                if (!transport.recordZendeskReplies)
                  throw Error('Reply tracking is unavailable.');
                return transport.recordZendeskReplies(
                  id,
                  observation,
                  AbortSignal.any([op.signal, signal]),
                );
              }),
          },
        }),
        allowOwnSlackPosts:
          !app.isPackaged && __SUPAHELP_DEV_SLACK_SELF_INTAKE__,
        available,
        stale: () => void state.refresh().catch(() => {}),
        now: Date.now,
        setTimer,
        op: () => ({ context, signal: scopedCases.operationSignal() }),
      });
      const resolveModel = async () => {
        accounts.assertBackgroundContext(context);
        const catalog = await models.settings(true);
        accounts.assertBackgroundContext(context);
        return resolveAutoRunModel(settings.get(), catalog);
      };
      const runner: Runner = new Runner({
        cases: scopedCases,
        chats,
        background: {
          cases: scopedCases,
          playbooks: new PlaybookService(
            scopedCases,
            scopedCases.store.books,
            () => {},
          ),
        },
        zendesk,
        connections,
        settings,
        available,
        model: async () => {
          const { configured, effective } = await resolveModel();
          return effective ?? configured;
        },
        efforts: async ({ provider, model }) =>
          (await models.settings(true)).models.find(
            (entry) => entry.provider === provider && entry.model === model,
          )?.efforts,
        decision: (chatId) => chats.decision(chatId),
        signedOut: async (id) =>
          (await modelCredentials.get(id)).mode === 'disconnected',
        op: () => queue.operation(),
        now: Date.now,
        device: device?.name ?? deviceName(),
        setTimer,
      });
      const queue: RunQueue = new RunQueue({
        cases: scopedCases,
        runOne: (caseId, signal, selection) =>
          runner.runOne(caseId, signal, selection),
        missing: (caseId, op, selection) =>
          runner.missing(caseId, op, selection, false),
        selection: async () => (await resolveModel()).effective,
        slots,
        context: () => context,
        notify: (caseId, text, stamp) => {
          accounts.assertBackgroundContext(stamp);
          void notifications
            .notify(autoRunScope(stamp), caseId, text, stamp, () =>
              accounts.assertBackgroundContext(stamp),
            )
            .catch(() => {});
        },
        setTimer,
      });
      return { context, state, settings, intake, queue, sync };
    },
    release: (stamp, revoke) => workspaces.release(stamp, revoke),
    flush: flushTeam,
  });
  accounts.beforeSignOut = () =>
    coordinator.close('Supahelp sign-in removed', true);
  cases.runLive = (caseId) =>
    coordinator.holds(caseId, cases.context().context);
  const updateAutoRun = (snapshot: AccountSnapshot, refresh = false) => {
    if (
      sessionReady !== accounts.authenticationGeneration() ||
      snapshot.context.accountId !== storageAccount ||
      snapshot.status === 'signing-in'
    )
      return Promise.resolve();
    const updating = coordinator.reconcile(snapshot, refresh);
    const selected = coordinator.scope(snapshot.context.context)?.sync;
    if (selected !== cases.team?.sync) {
      cases.team = selected ? new TeamDocuments(selected, cases) : undefined;
    }
    return updating;
  };
  accountChanged = (snapshot) => void updateAutoRun(snapshot).catch(() => {});
  accounts.reconciled = (view, signedOut, guard) =>
    signedOut ? Promise.resolve() : idleSync.reconcile(view, false, guard);
  registerAutoRunIpc(ipcMain, () => window, rendererLocation(), {
    accounts,
    workspace: (context) => {
      const scope = coordinator.scope(context.context);
      if (!scope) throw Error('unavailable');
      return {
        accounts,
        settings: scope.settings,
        available: () =>
          scope.state.available() &&
          (context.context.kind === 'team' || accounts.canUsePersonal()),
        models: () =>
          models.settings(false, (provider) => {
            accounts.assertCurrentContext(context);
            return accounts.canUseModel(provider, true);
          }),
        skipped: () => scope.intake.skipped(),
        forget: (sources) => scope.intake.forget(sources),
        zendesk,
        connections,
        cases,
        queue: {
          enqueue: (id) => scope.queue.enqueue(id),
          resume: (id, op) =>
            scope.queue.resume(id, {
              ...op,
              context: scope.context,
              guard: () => accounts.assertCurrentContext(context),
            }),
        },
        teamInsights: async (context, from, to) => {
          const sync = await foregroundSync(context);
          // Activating sync can invalidate local case operations during this read.
          return sync.onlineFor(context, (t, w, s) => {
            if (!t.insights) throw Error('sync-disabled');
            return t.insights(w, from, to, s);
          });
        },
        openExternal: (url) => shell.openExternal(url),
      };
    },
  });
  registerChatIpc({
    ipcMain: featureIpc,
    assertSupportIntake: (target) => accounts.assertSupportIntake(target),
    visibleChats: () => chats.visibleSnapshot(accounts.snapshot().context),
    requestContext: async (chatId) => {
      const target = chats.requestForChat(chatId);
      if (!target) return;
      try {
        return await myWork.investigationContext(
          accounts.snapshot().context,
          target,
        );
      } catch {
        chats.hideRequestInvestigation(target.id);
        throw Error('request-chat-unavailable');
      }
    },
    removalBlocked: (chatId) => hasUnsettledActions([chatId]),
    sent: (chatId) => cases.chatSent(chatId),
    decided: async (chatId, decision) => {
      try {
        const caseId = cases.caseForChat(chatId);
        if (caseId && decision.outcome)
          await cases.setDecisionOutcome(
            caseId,
            decision.id,
            decision.outcome,
            {
              context: cases.context(),
              signal: cases.operationSignal(),
            },
          );
      } catch {
        // The chat keeps the outcome; a team case has none until R18.
      }
    },
    resources,
    choosePaths: async (kind) => {
      if (!window) return [];
      const result = await dialog.showOpenDialog(window, {
        title:
          kind === 'project'
            ? 'Connect a project folder'
            : 'Attach photos and files',
        properties:
          kind === 'project'
            ? ['openDirectory']
            : ['openFile', 'multiSelections'],
      });
      return result.canceled ? [] : result.filePaths;
    },
    provider,
    chats,
    models,
    openExternal: (url) => shell.openExternal(url),
    getWindow: () => window,
    location: rendererLocation(),
    chooseExecutable: async (id = 'claude') => {
      if (!window) return;
      const result = await dialog.showOpenDialog(window, {
        title: id === 'claude' ? 'Choose Claude Code' : 'Choose Codex',
        properties: ['openFile', 'showHiddenFiles'],
      });
      return result.canceled ? undefined : result.filePaths[0];
    },
    openInstall: (id = 'claude') =>
      shell.openExternal(
        id === 'claude'
          ? 'https://code.claude.com/docs/en/setup'
          : 'https://developers.openai.com/codex/cli',
      ),
  });
  const openWindow = () => {
    window = createWindow(() => cases.cancelPending());
    window.on('focus', () => {
      void accounts
        .refreshWhenSettled()
        .then(() => updateAutoRun(accounts.snapshot(), true));
    });
    window.on('closed', () => {
      window = undefined;
      // Auto runs and the queue keep going until Quit.
      cases.cancelPending();
      screenshots.clear();
      void chats.close({ keepBackground: true });
      resources.clear();
      models.cancelDocumentDrafts();
      chats.refreshTools();
    });
  };
  await idleSync.sweep();
  await personal.activate(null);
  sessionReady = accounts.authenticationGeneration();
  await accounts.refresh();
  void updateAutoRun(accounts.snapshot());
  openWindow();
  connectLinks((url) => accounts.receiveLink(url));
  void accounts.refresh();
  const stopAccountPolling = startAccountPolling({
    accounts,
    sweep: () => idleSync.sweep(),
    teamTransport,
    notifications,
    refreshWorkspaces: () => updateAutoRun(accounts.snapshot(), true),
  });
  app.on('second-instance', (_event, argv) => {
    for (const url of argv) if (parseAppLink(url)) routeLink(url);
    if (!window) openWindow();
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  });

  let quitting = false;
  let closingForQuit = false;
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    if (closingForQuit) return;
    closingForQuit = true;
    closeBeforeQuit(
      window,
      () => {
        quitting = true;
        stopAccountPolling();
        for (const n of nativeNotifications.values()) n.close();
        nativeNotifications.clear();
        cases.cancelPending();
        screenshots.clear();
        // Hand off active runs before closing the database. A team hand-off
        // stays queued if this bounded send does not get it out.
        void coordinator
          .close('Supahelp closed before Auto run finished.', true)
          .then(() => {
            // Connections still close if this throws.
            try {
              models.close();
            } catch {
              /* Provider processes end with the app. */
            }
            return Promise.allSettled([
              chats.close(),
              linear.close(),
              zendesk.close(),
              connections.close(),
              accounts.close(),
              workspaces.close(),
            ]);
          })
          .finally(() => {
            cases.close();
            personal.close();
            app.quit();
          });
      },
      () => {
        closingForQuit = false;
      },
    );
  });

  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      openWindow();
    }
  });
}
