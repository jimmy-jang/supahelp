import type {
  AutoRunSettings,
  AutoRunSource,
} from '@supahelp/contracts/auto-run';
import type { Reply } from './chat.ts';
export type {
  AutoRunSettings,
  AutoRunSource,
  CaseEventKind,
  Handoff,
  MailProvider,
  MailSource,
  RequestKey,
  RequestRef,
  RunLogItem,
  StopReason,
} from '@supahelp/contracts/auto-run';

export const mailProvider = (kind: 'gmail-label' | 'outlook-folder') =>
  kind === 'gmail-label' ? 'gmail' : 'outlook';

export function sourceKey(source: AutoRunSource) {
  switch (source.kind) {
    case 'zendesk-view':
      return `zd:${source.site}:view:${source.id}`;
    case 'slack-channel':
      return `sl:${source.team}:${source.id}`;
    default:
      return `${source.kind}:${source.mailbox}:${source.id}`;
  }
}

export type AutoRunSnapshot = {
  available: boolean;
  settings: AutoRunSettings;
  // Source key to the number of items older than the catch-up window.
  skipped: Record<string, number>;
};

export type SourceOption = {
  source: AutoRunSource;
  detail: string;
};

// Times are in milliseconds.
export type InsightsResult = {
  resolved: number;
  medianToRun?: number;
  medianToHandoff?: number;
  // All cases, then those where Run was clicked and where it never was.
  medianToResolve?: number;
  medianToResolveAutoRun?: number;
  medianToResolveManual?: number;
  reopened: number;
  perWeek: { week: string; resolved: number }[];
};

// Preload bridge. Errors are text, except the codes the settings page maps:
// 'settings-changed', 'invalid-input', 'duplicate-source', 'zendesk-reconnect',
// 'zendesk-views-forbidden', 'zendesk-views-unavailable'.
export type AutoRunApi = {
  getAutoRun(): Promise<Reply<AutoRunSnapshot>>;
  // `settings.version` is the version the change was made from.
  saveAutoRun(settings: AutoRunSettings): Promise<Reply<AutoRunSnapshot>>;
  getAutoRunSourceOptions(
    kind: AutoRunSource['kind'],
  ): Promise<Reply<SourceOption[]>>;
  // A New source case: Run queues it; Dismiss closes it without a run.
  runAutoRunCase(caseId: string): Promise<Reply<{ status: 'queued' }>>;
  dismissAutoRunCase(caseId: string): Promise<Reply<void>>;
  // Resume required -> Queued.
  resumeAutoRunCase(caseId: string): Promise<Reply<{ status: 'queued' }>>;
  // Opens the case's original request in the browser.
  openAutoRunSource(caseId: string): Promise<Reply<void>>;
  // ISO timestamps. Personal workspace only, with or without Auto run.
  getInsights(range: {
    from: string;
    to: string;
  }): Promise<Reply<InsightsResult>>;
};
