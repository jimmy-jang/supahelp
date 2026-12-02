import type { AccountService } from '../features/accounts/service';
import type { NotificationDelivery } from '../features/notifications/service';
import type { SyncTransport } from '../features/sync/service';

export function startAccountPolling({
  accounts,
  sweep,
  teamTransport,
  notifications,
  refreshWorkspaces,
}: {
  accounts: AccountService;
  sweep(): Promise<void>;
  teamTransport?: SyncTransport;
  notifications: NotificationDelivery;
  refreshWorkspaces(): Promise<void>;
}) {
  let checkingNotifications = false;
  const notificationPolling = new AbortController();
  const accountTimer = setInterval(() => {
    if (
      !checkingNotifications &&
      accounts.principal() &&
      teamTransport?.allNotifications
    ) {
      checkingNotifications = true;
      const principal = accounts.principal();
      const session = accounts.authenticationGeneration();
      const current = () =>
        !notificationPolling.signal.aborted &&
        accounts.principal() === principal &&
        accounts.authenticationGeneration() === session;
      void teamTransport
        .allNotifications(notificationPolling.signal)
        .then(async (value) => {
          if (current()) {
            await notifications.preferences(
              `${principal}/personal`,
              value.preferences,
            );
            if (!current()) return;
            await notifications.deliver(
              `${principal}/team`,
              value.events,
              value.preferences,
            );
          }
        })
        .catch(() => {})
        .finally(() => {
          checkingNotifications = false;
        });
    }
    void accounts
      .refreshWhenSettled()
      .then(refreshWorkspaces)
      .catch(() => {});
    void sweep().catch(() => {});
  }, 60_000);
  accountTimer.unref();
  return () => {
    clearInterval(accountTimer);
    notificationPolling.abort();
  };
}
