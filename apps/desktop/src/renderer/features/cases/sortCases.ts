import type { Case, StatusKey } from './types';

// Needs-you first, then Autopilot, in progress, waiting, resolved. Stable within a group.
const ORDER: StatusKey[] = [
  'appr',
  'unk',
  'handoff',
  'resume',
  'fail',
  'run',
  'running',
  'queued',
  'new',
  'inv',
  'fix',
  'verify',
  'ready',
  'weng',
  'wcust',
  'done',
  'dismissed',
];
export const sortCases = (cs: Case[]) =>
  [...cs].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
