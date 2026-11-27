import type {
  AutoRunSettings,
  AutoRunSource,
} from '@supahelp/contracts/auto-run';
export type {
  AutoRunSettings,
  AutoRunSource,
  CaseEventKind,
  Handoff,
  RequestKey,
  RequestRef,
  RunLogItem,
  StopReason,
} from '@supahelp/contracts/auto-run';

export type AutoRunSnapshot = {
  available: boolean;
  settings: AutoRunSettings;
  // Source key to the number of items older than the catch-up window.
  skipped: Record<string, number>;
};

export type SourceOption = {
  source: AutoRunSource;
  detail: string;
  added: boolean;
};

// Times are in milliseconds.
export type InsightsResult = {
  resolved: number;
  medianToRun?: number;
  medianToHandoff?: number;
  medianToResolve?: number;
  medianToResolveManual?: number;
  reopened: number;
  perWeek: { week: string; resolved: number }[];
};
