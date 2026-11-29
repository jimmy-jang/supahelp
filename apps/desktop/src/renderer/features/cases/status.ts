import { CASE_STATUS_LABELS } from '@supahelp/contracts/cases';
import type { StatusKey } from './types';

// Statuses from DESIGN.md. Amber ("attn") only for the ones that need a person.
export const STATUS: Record<
  StatusKey,
  { label: string; dot: string; text: string; pill: string; needsYou?: boolean }
> = {
  new: {
    label: CASE_STATUS_LABELS.new,
    dot: 'bg-ink-3',
    text: 'text-ink-3',
    pill: 'bg-surface text-ink ring-1 ring-inset ring-line',
  },
  inv: {
    label: CASE_STATUS_LABELS.inv,
    dot: 'bg-busy',
    text: 'text-busy',
    pill: 'bg-busy-soft text-busy',
  },
  fix: {
    label: CASE_STATUS_LABELS.fix,
    dot: 'bg-busy',
    text: 'text-busy',
    pill: 'bg-busy-soft text-busy',
  },
  verify: {
    label: CASE_STATUS_LABELS.verify,
    dot: 'bg-busy',
    text: 'text-busy',
    pill: 'bg-busy-soft text-busy',
  },
  ready: {
    label: CASE_STATUS_LABELS.ready,
    dot: 'bg-ok',
    text: 'text-ok',
    pill: 'bg-ok-soft text-ok',
  },
  run: {
    label: CASE_STATUS_LABELS.run,
    dot: 'bg-busy animate-pulse',
    text: 'text-busy',
    pill: 'bg-busy-soft text-busy',
  },
  appr: {
    label: CASE_STATUS_LABELS.appr,
    dot: 'bg-attn',
    text: 'text-attn',
    pill: 'bg-attn-soft text-attn',
    needsYou: true,
  },
  unk: {
    label: CASE_STATUS_LABELS.unk,
    dot: 'ring-[1.5px] ring-inset ring-attn',
    text: 'text-attn',
    pill: 'ring-1 ring-inset ring-attn text-attn',
    needsYou: true,
  },
  wcust: {
    label: CASE_STATUS_LABELS.wcust,
    dot: 'bg-ink-3',
    text: 'text-ink-3',
    pill: 'bg-sunk text-ink-2',
  },
  weng: {
    label: CASE_STATUS_LABELS.weng,
    dot: 'bg-ink-3',
    text: 'text-ink-3',
    pill: 'bg-sunk text-ink-2',
  },
  done: {
    label: CASE_STATUS_LABELS.done,
    dot: 'bg-ok',
    text: 'text-ok',
    pill: 'bg-ok-soft text-ok',
  },
  fail: {
    label: CASE_STATUS_LABELS.fail,
    dot: 'bg-bad',
    text: 'text-bad',
    pill: 'bg-bad-soft text-bad',
  },
  queued: {
    label: CASE_STATUS_LABELS.queued,
    dot: 'bg-ink-3',
    text: 'text-ink-3',
    pill: 'bg-sunk text-ink-2',
  },
  running: {
    label: CASE_STATUS_LABELS.running,
    dot: 'bg-busy animate-pulse',
    text: 'text-busy',
    pill: 'bg-busy-soft text-busy',
  },
  resume: {
    label: CASE_STATUS_LABELS.resume,
    dot: 'bg-attn',
    text: 'text-attn',
    pill: 'bg-attn-soft text-attn',
    needsYou: true,
  },
  handoff: {
    label: CASE_STATUS_LABELS.handoff,
    dot: 'bg-attn',
    text: 'text-attn',
    pill: 'bg-attn-soft text-attn',
    needsYou: true,
  },
  dismissed: {
    label: CASE_STATUS_LABELS.dismissed,
    dot: 'bg-ink-3',
    text: 'text-ink-3',
    pill: 'bg-sunk text-ink-2',
  },
};
