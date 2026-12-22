import { encryption } from '../../src/main/platform/os-encryption';
import { registerCollaborationIpc } from '../../src/main/features/collaboration/ipc';
import { NotificationDelivery } from '../../src/main/features/notifications/service';
// Controlled composition of production services + the packaged preload/renderer.
import { BrowserWindow, ipcMain, nativeImage } from 'electron';
import { join } from 'node:path';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { AccountService } from '../../src/main/features/accounts/service';
import { AccountApi } from '../../src/main/integrations/account-api';
import { LocalAccess } from '../../src/main/platform/local-access';
import {
  registerAccountsIpc,
  scopedFeatureIpc,
} from '../../src/main/features/accounts/ipc';
import { CaseStore } from '../../src/main/features/cases/store';
import { CaseService } from '../../src/main/features/cases/service';
import { registerCasesIpc } from '../../src/main/features/cases/ipc';
import { PlaybookService } from '../../src/main/features/playbooks/service';
import { registerPlaybooksIpc } from '../../src/main/features/playbooks/ipc';
import { ResolveService } from '../../src/main/features/cases/resolve';
import { PlaybookScreenshots } from '../../src/main/platform/playbook-screenshots';
import { SyncService } from '../../src/main/features/sync/service';
import { TeamDocuments } from '../../src/main/features/sync/documents';
import { registerMyWorkIpc } from '../../src/main/features/my-work/ipc';
import { MyWorkService } from '../../src/main/features/my-work/service';
import { registerSyncIpc } from '../../src/main/features/sync/ipc';
import { createAccountFetch } from '../../src/main/integrations/account-fetch';
import { teamApi } from '../../src/main/integrations/team-api';
import { ChatService } from '../../src/main/features/chat/service';
import { ChatModels } from '../../src/main/features/chat/models';
import { registerChatIpc } from '../../src/main/features/chat/ipc';
import { ChatResources } from '../../src/main/platform/chat-resources';
import { ModelCredentials } from '../../src/main/platform/model-credentials';
import type { ClaudeCode } from '../../src/main/integrations/claude-code';
import { Codex } from '../../src/main/integrations/codex';
export async function boot(
  profile: string,
  packaged: string,
  origin: string,
  token: string,
  workspaceId: string,
  organizationId: string,
  executable: string,
) {
  await mkdir(profile, { recursive: true });
  const location = pathToFileURL(
    join(packaged, '.vite/renderer/main_window/index.html'),
  ).href;
  const window = new BrowserWindow({
    width: 1400,
    height: 950,
    webPreferences: {
      preload: join(packaged, '.vite/build/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.webContents.on('console-message', (event) => {
    if (event.level === 'error')
      console.error('renderer console:', event.message);
  });

  const accountFetch = createAccountFetch();
  const auth = {
    begin: async () => {},
    cancel: () => {},
    finish: async () => {},
    token: async () => token,
    signOut: async () => {},
    close: async () => {},
  };
  const accounts = new AccountService({
    auth,
    api: new AccountApi(origin, auth.token, accountFetch, true),
    access: new LocalAccess(join(profile, 'access.enc'), encryption),
    changed: (s) => {
      if (!window.isDestroyed()) window.webContents.send('accounts:changed', s);
    },
    invalidate: async () => {
      cases.cancelPending();
      await sync.activate(accounts.snapshot().context);
    },
  });
  const publish = (channel: string, value: Record<string, any>) =>
    void accounts
      .scopeSnapshot(channel, value)
      .then((v) => {
        if (!window.isDestroyed()) window.webContents.send(channel, v);
      })
      .catch(() => {});
  const cases = new CaseService(
    new CaseStore(join(profile, 'cases.db')),
    (s) => publish('cases:changed', s),
    {
      context: () => accounts.snapshot().context,
      assertContext: (c) => accounts.assertCurrentContext(c),
      encryption,
    },
  );
  const books = new PlaybookService(cases, cases.store.books, (s) =>
    publish('playbooks:changed', s),
  );
  const sync = new SyncService({
    directory: join(profile, 'team'),
    encryption,
    transport: teamApi(origin, auth.token, accountFetch, true),
    changed: () => {
      cases.emit();
      books.refreshTeam();
    },
    invalidated: () => cases.cancelPending(),
  });
  cases.team = new TeamDocuments(sync, cases);
  accounts.documentsVisible = () => {
    try {
      sync.guard();
      return true;
    } catch {
      return false;
    }
  };
  accounts.reconciled = (v, out) => sync.reconcile(v, out);
  const screenshots = new PlaybookScreenshots(join(profile, 'screenshots'), {
    decode: (b) => {
      const i = nativeImage.createFromBuffer(b);
      return { ...i.getSize(), pixels: i.toBitmap() };
    },
    encode: (i) =>
      nativeImage
        .createFromBitmap(i.pixels, {
          width: i.width,
          height: i.height,
          scaleFactor: 1,
        })
        .toPNG(),
  });
  screenshots.team = {
    active: () => true,
    allowed: (b, id) => sync.imageAllowed(b, id),
    read: (b, id) => sync.image(b, id),
    save: (b, id, data) => sync.saveImage(b, id, data),
  };
  await chmod(executable, 0o700);
  const preferences = join(profile, 'models.json');
  await writeFile(
    preferences,
    JSON.stringify({
      selected: { provider: 'chatgpt', model: 'fixture-model' },
    }),
  );
  const credentials = new ModelCredentials(
    join(profile, 'model-credentials'),
    encryption,
    () => accounts.principal(),
  );
  const claude = {
    status: async () => ({ state: 'missing', model: 'sonnet' }),
    models: async () => [],
  } as unknown as ClaudeCode;
  const models = new ChatModels(
    preferences,
    claude,
    new Codex(join(profile, 'codex'), executable, credentials),
    undefined,
    undefined,
    undefined,
    accounts,
    cases,
    (id, update) => chats.caseUpdated(id, update),
    credentials,
  );
  const chats = new ChatService(models, (s) =>
    publish(
      'chat:changed',
      chats.visibleSnapshot(accounts.snapshot().context, s),
    ),
  );
  cases.teamChats = {
    get: (chatId) => chats.teamCase(chatId),
    link: (chatId, caseId) => chats.linkTeamCase(chatId, caseId),
    chats: (caseId) => chats.teamCaseChats(caseId),
  };
  const resolve = new ResolveService(cases, books, () => false);
  models.configurePlaybooks(books, chats);
  models.configureResolution(resolve, chats);
  const selection = async () => (await models.settings()).selected;
  const channels: string[] = [];
  const ipc = {
    handle: (name: string, fn: Parameters<typeof ipcMain.handle>[1]) => {
      channels.push(name);
      ipcMain.handle(name, fn);
    },
  };
  registerAccountsIpc(ipc, () => window, location, accounts);
  const scoped = scopedFeatureIpc(
    ipc,
    () => window,
    location,
    accounts,
    async () => (await selection()).provider,
    new Set(),
  );
  registerCasesIpc(scoped, () => window, location, cases, chats);
  registerPlaybooksIpc(
    scoped,
    () => window,
    location,
    cases,
    books,
    resolve,
    models,
    chats,
    screenshots,
    async () => undefined,
  );
  const delivered: string[] = [];
  const notifications = new NotificationDelivery(
    join(profile, 'notifications.enc'),
    encryption,
    (e) => delivered.push(e.id),
  );
  let delayedCaseLookup:
    | { path: string; hold: () => Promise<void> }
    | undefined;
  const collaborationFetch: typeof fetch = async (input, init) => {
    const response = await accountFetch(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (delayedCaseLookup && new URL(url).pathname === delayedCaseLookup.path) {
      const { hold } = delayedCaseLookup;
      delayedCaseLookup = undefined;
      await hold();
    }
    return response;
  };
  registerCollaborationIpc(
    scoped,
    cases,
    sync,
    accounts,
    teamApi(origin, auth.token, collaborationFetch, true),
    notifications,
  );
  const myWork = new MyWorkService(
    accounts,
    teamApi(origin, auth.token, accountFetch, true),
    () => cases.operationSignal(),
  );
  registerMyWorkIpc(scoped, myWork, chats);
  registerSyncIpc(scoped, cases, sync);
  registerChatIpc({
    ipcMain: scoped,
    assertSupportIntake: (target) => accounts.assertSupportIntake(target),
    visibleChats: () => chats.visibleSnapshot(accounts.snapshot().context),
    requestContext: async (id) => {
      const target = chats.requestForChat(id);
      return target
        ? myWork.investigationContext(accounts.snapshot().context, target)
        : undefined;
    },
    getWindow: () => window,
    location,
    provider: claude,
    chats,
    models,
    resources: new ChatResources(join(profile, 'projects.json')),
    choosePaths: async () => [],
    chooseExecutable: async () => undefined,
    openInstall: async () => {},
    openExternal: async () => {},
  });
  await accounts.refresh();
  await accounts.select({ kind: 'team', workspaceId, organizationId });
  const modelConnection = await accounts.beginConnection('model:chatgpt');
  await credentials.set(
    'chatgpt',
    'api-key',
    'controlled-fixture-api-key-only',
  );
  accounts.finishConnection('model:chatgpt', modelConnection, true);
  await accounts.canUseModel('chatgpt', true);
  await window.loadURL(location);
  return {
    window,
    delivered,
    notifications,
    sync,
    cases,
    books,
    accounts,
    screenshots,
    delayCaseLookup(caseId: string) {
      const started = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      delayedCaseLookup = {
        path: `/v1/cases/${caseId}`,
        hold: () => {
          started.resolve();
          return released.promise;
        },
      };
      return { started: started.promise, release: released.resolve };
    },
    async close() {
      window.destroy();
      await chats.close();
      await sync.deactivate();
      await accounts.close();
      cases.close();
      channels.forEach((c) => ipcMain.removeHandler(c));
    },
  };
}
