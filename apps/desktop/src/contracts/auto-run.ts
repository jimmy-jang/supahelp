import type {
  AutoRunSettings,
  AutoRunSource,
  InsightsResult,
} from '@supahelp/contracts/auto-run';
import type { Reply } from './chat.ts';
export type {
  AutoRunSettings,
  AutoRunSource,
  CaseEventKind,
  Handoff,
  InsightsResult,
  RequestKey,
  RequestRef,
  RunLogItem,
  StopReason,
} from '@supahelp/contracts/auto-run';

// `zd:<site>:view:<id>` or `sl:<team>:<channel>`.
export const sourceKey = (source: AutoRunSource) =>
  source.kind === 'zendesk-view'
    ? `zd:${source.site}:view:${source.id}`
    : `sl:${source.team}:${source.id}`;

export type AutoRunSnapshot = {
  available: boolean;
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
  // Opens the case's Zendesk ticket or Slack message in the browser.
  openAutoRunSource(caseId: string): Promise<Reply<void>>;
  // Availability or a team's settings changed: call getAutoRun again.
  onAutoRunChanged(listener: () => void): () => void;
  // ISO timestamps. Personal workspace only, with or without Auto run.
  getInsights(range: {
    from: string;
    to: string;
  }): Promise<Reply<InsightsResult>>;
};
