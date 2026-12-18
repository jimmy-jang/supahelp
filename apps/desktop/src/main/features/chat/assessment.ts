import type {
  Assessment,
  Conversation,
  EvidenceRead,
  Investigation,
} from '../../../contracts/chat';

export const outcomes = [
  'diagnosed',
  'resolved',
  'ready-for-approval',
  'blocked',
  'inconclusive',
] as const;
export const MAX_ATTEMPTS = 24;
export function diagnosticRequest(text: string) {
  // A fallback for a model that stops without starting a plan. The model
  // can still start an investigation in any language or on a follow-up.
  const request = text
    .trim()
    .replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, '');
  if (
    /^(?:draft|rewrite|summari[sz]e|translate|list|show|look up|quote|write)\b/i.test(
      request,
    )
  )
    return false;
  return (
    /^(?:investigate|diagnose|troubleshoot|debug|find (?:out )?(?:why|the (?:root )?cause)|fix (?:this|the issue))\b/i.test(
      request,
    ) ||
    /\b(?:why|how (?:can|do) (?:i|we) fix)\b[^?\n]{0,180}\b(?:fail\w*|broken|error\w*|crash\w*|stuck|denied|missing|twice|duplicate\w*|can['’]t|cannot|won['’]t|unable|stopped|not working|timed? out)\b/i.test(
      request,
    ) ||
    /\b(?:is unable to|keeps? (?:getting logged out|failing|crashing)|(?:stopped|isn['’]t|aren['’]t) working|(?:is|are) failing)\b/i.test(
      request,
    )
  );
}

export function assessmentFor(
  args: Record<string, unknown>,
  plan: Investigation,
  reads: EvidenceRead[],
  prepared: boolean,
): Assessment | string {
  const { outcome, finding, alternative, evidence, remaining } = args;
  if (
    !outcomes.some((v) => v === outcome) ||
    typeof finding !== 'string' ||
    !finding.trim() ||
    finding.length > 500 ||
    typeof alternative !== 'string' ||
    !alternative.trim() ||
    alternative.length > 300 ||
    typeof remaining !== 'string' ||
    remaining.length > 300 ||
    !Array.isArray(evidence) ||
    evidence.length > 10 ||
    evidence.some((id) => typeof id !== 'string')
  )
    return 'Supply a finding, alternative tested, evidence IDs and remaining limitations.';
  const cited = reads.filter(
    (r) => evidence.includes(r.id) && r.replyIndex === plan.replyIndex,
  );
  if (cited.length !== evidence.length)
    return 'Use unique evidence IDs from this investigation turn. Recheck old evidence.';
  const limited = outcome === 'blocked' || outcome === 'inconclusive';
  if (limited && !remaining.trim())
    return 'Explain the blocker or exhausted leads in remaining.';
  if (plan.steps.some((s) => s.status === 'pending' || s.status === 'active'))
    return 'Follow open leads first. Mark unavailable checks skipped with reasons using update_plan.';
  if (!limited && !cited.some((r) => !r.empty))
    return 'Read and cite nonempty evidence before drawing a conclusion.';
  if (outcome === 'ready-for-approval' && !prepared)
    return 'Prepare the requested draft first.';
  if (outcome === 'resolved' && remaining.trim())
    return 'Verify the original outcome before claiming resolution.';
  const attempts = plan.attempts ?? [];
  if (
    plan.verification &&
    !limited &&
    !attempts.some(
      (a) => a.result === 'read' && evidence.includes(a.evidenceId),
    )
  )
    return 'Use fresh evidence from after the approved change to verify the outcome.';
  if (outcome === 'inconclusive' && !attempts.length && !cited.length)
    return 'Attempt a relevant read before stopping. If access or context is missing, report blocked.';
  const searches = attempts.filter((a) => a.result !== 'failed');
  const last = searches.at(-1);
  if (
    outcome !== 'blocked' &&
    last?.result === 'empty' &&
    /search|query|find_/i.test(last.tool) &&
    searches.filter(
      (a) =>
        a.connector === last.connector &&
        a.tool === last.tool &&
        a.result === 'empty',
    ).length === 1 &&
    (outcome === 'inconclusive' ||
      !cited.some((r) => !r.empty && r.connector !== last.connector))
  )
    return 'Try another query, identifier, time window or relevant source before stopping. If unavailable explain the blocker.';
  return {
    outcome: outcome as Assessment['outcome'],
    finding: finding.trim(),
    alternative: alternative.trim(),
    remaining: remaining.trim(),
    evidence: [...evidence],
  };
}

export function needsFollowup(
  chat: Conversation,
  index: number,
  required: boolean,
) {
  const plan = chat.investigation;
  if (
    chat.clarification?.replyIndex === index ||
    chat.resolutionReview?.replyIndex === index ||
    chat.playbookAction?.replyIndex === index
  )
    return false;
  if (!plan || plan.replyIndex !== index) return required;
  return !plan.assessment;
}
