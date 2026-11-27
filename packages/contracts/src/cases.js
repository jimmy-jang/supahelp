export const CASE_STATUS_LABELS = Object.freeze({
  new: 'New',
  inv: 'In progress',
  wcust: 'Waiting on customer',
  weng: 'Waiting on engineering',
  fix: 'Fix in progress',
  verify: 'Verifying fix',
  ready: 'Ready to resolve',
  done: 'Resolved',
  run: 'Running',
  appr: 'Needs approval',
  unk: 'Outcome unknown',
  fail: 'Failed',
  queued: 'Queued',
  running: 'Investigating',
  resume: 'Resume required',
  handoff: 'Handed off',
  dismissed: 'Dismissed',
});

export const MANUAL_CASE_STATUSES = Object.freeze([
  'new',
  'inv',
  'wcust',
  'weng',
  'fix',
  'verify',
  'ready',
]);

export function isManualCaseStatus(status) {
  return MANUAL_CASE_STATUSES.includes(status);
}
