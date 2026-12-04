import type { IpcMain } from 'electron';
import type { ModelSelection } from '../../../contracts/chat';
import { notificationDefaults } from '../../../contracts/sync.ts';
import type { AccountService } from '../accounts/service';
import { publicCaseError } from '../cases/errors.ts';
import type { CaseService } from '../cases/service';
import {
  autoRunScope,
  type NotificationDelivery,
} from '../notifications/service.ts';
import { syncFor, type SyncSource } from '../sync/ipc.ts';
import type { SyncService, SyncTransport } from '../sync/service';
import { changeQuestionAnswer, uuid } from './questions.ts';
const unavailable = 'This case is unavailable or you no longer have access.';
export function registerCollaborationIpc(
  ipc: Pick<IpcMain, 'handle'>,
  cases: CaseService,
  source: SyncSource,
  accounts: AccountService,
  transport: SyncTransport | undefined,
  selection: () => Promise<ModelSelection>,
  notifications: NotificationDelivery,
) {
  const channels = [
    'collaboration',
    'collaborate',
    'answer',
    'check-answer',
    'cancel-answer',
    'read-notification',
    'preferences',
    'banner-settings',
    'resolve-link',
    'clear-link',
    'open-link',
  ];
  for (const kind of channels)
    ipc.handle(`sync:${kind}`, async (_event, input) => {
      let sync: SyncService | undefined;
      try {
        if (!input || typeof input !== 'object' || Array.isArray(input))
          throw Error('Invalid request.');
        const allowed: Record<string, string[]> = {
          collaboration: [],
          collaborate: [
            'id',
            'caseId',
            'type',
            'recipientId',
            'ownerRevision',
            'entryId',
            'base',
          ],
          answer: ['id', 'caseId', 'entryId', 'base', 'text'],
          'check-answer': ['id'],
          'cancel-answer': ['id'],
          'read-notification': ['id'],
          preferences: ['preferences'],
          'banner-settings': ['value'],
          'resolve-link': ['id'],
          'clear-link': ['id'],
          'open-link': ['id'],
        };
        if (
          Object.keys(input).some(
            (k) => k !== 'context' && !allowed[kind].includes(k),
          )
        )
          throw Error('Invalid request.');
        accounts.assertCurrentContext(input.context);
        const context = input.context;
        if (kind === 'banner-settings')
          return { ok: true, value: await notifications.settings(input.value) };
        if (kind === 'open-link') {
          if (!uuid(input.id)) throw Error(unavailable);
          await accounts.receiveLink(`supahelp://case/${input.id}`);
          return { ok: true, value: undefined };
        }
        if (kind === 'clear-link') {
          if (!uuid(input.id)) throw Error('Invalid link.');
          accounts.clearCaseLink(input.id);
          return { ok: true, value: undefined };
        }
        if (kind === 'resolve-link') {
          if (!uuid(input.id) || !transport?.lookup || !context.accountId)
            throw Error(unavailable);
          const value = await transport.lookup(
            input.id,
            cases.operationSignal(),
          );
          accounts.assertCurrentContext(context);
          if (
            context.context.kind === 'team' &&
            context.context.workspaceId === value.workspaceId
          ) {
            sync = await syncFor(source, context);
            // Only sync when the case isn't cached: a sync is a network round trip.
            if (!sync.cases().some((c) => c.id === value.caseId))
              await sync.sync();
            accounts.assertCurrentContext(context);
            if (!sync.cases().some((c) => c.id === value.caseId))
              throw Error(unavailable);
          }
          return { ok: true, value };
        }
        if (context.context.kind === 'personal') {
          const scope = `${context.accountId ?? 'anonymous'}/personal`;
          if (kind === 'preferences') {
            if (!context.accountId || !transport?.preferences)
              throw Error('Sign in to save account preferences.');
            const value = await transport.preferences(
              input.preferences,
              cases.operationSignal(),
            );
            accounts.assertCurrentContext(context);
            await notifications.preferences(scope, value);
          } else if (kind === 'read-notification') {
            if (typeof input.id !== 'string' || input.id.length > 100)
              throw Error('Invalid notification.');
            if (uuid(input.id) && transport?.readEvent)
              await transport.readEvent('', input.id, cases.operationSignal());
            else await notifications.read(scope, input.id);
          } else if (kind !== 'collaboration')
            throw Error('Select a team workspace.');
          const local = await notifications.local(scope),
            visible = new Set(cases.snapshot().cases.map((c) => c.id));
          let global: {
            events: import('../../../contracts/sync').CaseNotification[];
            preferences: import('../../../contracts/sync').NotificationPreferences;
          } = {
            events: [],
            preferences: local.preferences ?? notificationDefaults,
          };
          if (context.accountId && transport?.allNotifications) {
            try {
              global = await transport.allNotifications(
                cases.operationSignal(),
              );
              accounts.assertCurrentContext(context);
              await notifications.preferences(scope, global.preferences);
              if (kind === 'collaboration')
                await notifications.deliver(
                  `${context.accountId}/team`,
                  global.events,
                  global.preferences,
                );
            } catch {
              accounts.assertCurrentContext(context);
            }
          }
          return {
            ok: true,
            value: {
              members: [],
              candidates: [],
              events: [
                ...global.events,
                ...local.events.filter((e) => visible.has(e.documentId)),
              ],
              preferences: global.preferences,
            },
          };
        }
        if (context.context.kind !== 'team')
          throw Error('Select a team workspace.');
        sync = await syncFor(source, context);
        accounts.assertCurrentContext(context);
        if (
          kind !== 'collaboration' &&
          kind !== 'preferences' &&
          !uuid(input.id)
        )
          throw Error('Invalid request ID.');
        if (kind === 'collaborate') {
          if (
            !uuid(input.caseId) ||
            !['bring-in', 'handoff', 'assign-question'].includes(input.type) ||
            (input.recipientId !== undefined && !uuid(input.recipientId)) ||
            (input.type === 'assign-question' &&
              (!uuid(input.entryId) || !Number.isSafeInteger(input.base))) ||
            (input.type !== 'assign-question' &&
              !Number.isSafeInteger(input.ownerRevision))
          )
            throw Error('Invalid case command.');
          const { context: _context, ...command } = input;
          const value = await sync.collaborate(command);
          accounts.assertCurrentContext(context);
          return {
            ok: true,
            value: {
              ...value,
              candidates: value.candidates.map((a) => ({ ...a, text: '' })),
            },
          };
        }
        if (
          kind === 'answer' ||
          kind === 'check-answer' ||
          kind === 'cancel-answer'
        ) {
          const signal = cases.operationSignal();
          await changeQuestionAnswer(
            cases,
            sync,
            kind === 'answer'
              ? {
                  type: kind,
                  id: input.id,
                  caseId: input.caseId,
                  entryId: input.entryId,
                  base: input.base,
                  text: input.text,
                }
              : { type: kind, id: input.id },
            {
              context,
              signal,
              ...(kind === 'check-answer'
                ? { selection: await selection() }
                : {}),
            },
          );
        }
        // Local Auto run events of this workspace stay on this computer.
        const scope = autoRunScope(context);
        // Unreadable local events are left out; the team command still counts.
        const localEvents = () =>
          notifications.local(scope).catch(() => ({ events: [] }));
        let local = await localEvents();
        if (kind === 'read-notification') {
          if (local.events.some((e) => e.id === input.id)) {
            await notifications.read(scope, input.id);
            local = await localEvents();
          } else
            await sync.online((t, w, s) => {
              if (!t.readEvent) throw Error('Unavailable');
              return t.readEvent(w, input.id, s);
            });
        }
        if (kind === 'preferences')
          await sync.online((t, _w, s) => {
            if (!t.preferences) throw Error('Unavailable');
            return t.preferences(input.preferences, s);
          });
        const value = await sync.collaboration();
        accounts.assertCurrentContext(context);
        // Candidate text is private masking input. Only IDs/state reach the renderer.
        await notifications.preferences(
          `${context.accountId}/personal`,
          value.preferences,
        );
        if (kind === 'collaboration')
          await notifications.deliver(
            `${context.accountId}/team`,
            value.events,
            value.preferences,
          );
        const visible = new Set(cases.snapshot().cases.map((c) => c.id));
        return {
          ok: true,
          value: {
            ...value,
            events: [
              ...value.events,
              ...local.events.filter((e) => visible.has(e.documentId)),
            ],
            candidates: value.candidates.map((a) => ({ ...a, text: '' })),
          },
        };
      } catch (error) {
        // A refused assignment: say why, and pull what the server now holds.
        const refused =
          kind === 'collaborate'
            ? ({
                'case-changed':
                  'This case changed before Supahelp could update the owner or contributors. Check the current case status and ownership, then try again if the action is still available.',
                forbidden:
                  'Supahelp couldn’t make this change. Ask the case owner to assign the case or add a contributor.',
              }[(error as { code?: string }).code ?? ''] as string | undefined)
            : undefined;
        if (refused) void sync?.sync().catch(() => {});
        return {
          ok: false,
          error:
            refused ??
            (kind === 'resolve-link'
              ? unavailable
              : ['answer', 'check-answer', 'cancel-answer'].includes(kind)
                ? publicCaseError(error)
                : error instanceof Error &&
                    [
                      'Select a team workspace.',
                      'Sign in to save account preferences.',
                    ].includes(error.message)
                  ? error.message
                  : 'Shared work is unavailable or changed. Refresh and review it.'),
        };
      }
    });
}
