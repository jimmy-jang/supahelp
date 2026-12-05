import type {
  AutoRunSettings,
  AutoRunSource,
  InsightsResult,
  TeamInsights,
} from '@supahelp/contracts/auto-run';
import type { Reply } from './chat.ts';
export type {
  AutoRunSettings,
  AutoRunSource,
  CaseEventKind,
  Decision,
  DecisionAction,
  DecisionOption,
  DecisionOutcome,
  Handoff,
  InsightsResult,
  PersonInsights,
  MailProvider,
  MailSource,
  RequestKey,
  RequestRef,
  RequestType,
  RunLogItem,
  StopReason,
  TeamInsights,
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
  // Whether this device has a usable model for Auto run.
  modelReady: boolean;
  // From a team's server: false for members, who see the settings read-only.
  // Always true in Personal.
  canEdit: boolean;
  settings: AutoRunSettings;
  // Source key to the number of items older than the catch-up window.
  skipped: Record<string, number>;
};

export type SourceOption = {
  source: AutoRunSource;
  detail: string;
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
  // A New source case: Run queues it; Dismiss closes it without a run. In a
  // team the server decides; `takenBy` names the person whose claim won.
  runAutoRunCase(
    caseId: string,
  ): Promise<Reply<{ status: 'queued' } | { takenBy: string }>>;
  dismissAutoRunCase(
    caseId: string,
  ): Promise<Reply<void | { takenBy: string }>>;
  // Resume required -> Queued.
  resumeAutoRunCase(caseId: string): Promise<Reply<{ status: 'queued' }>>;
  // Opens the case's original request in the browser.
  openAutoRunSource(caseId: string): Promise<Reply<void>>;
  // Availability or a team's settings changed: call getAutoRun again.
  onAutoRunChanged(listener: () => void): () => void;
  // ISO timestamps. With or without Auto run: Personal counts this Mac's
  // events; a team answers with its server's numbers, per person too.
  getInsights(range: {
    from: string;
    to: string;
  }): Promise<Reply<InsightsResult | TeamInsights>>;
};
