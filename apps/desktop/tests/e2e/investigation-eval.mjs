// Opt-in real-model check of the refund fixture; not part of `npm test`.
// API keys only, never a subscription: the guard is set before any app code
// loads, so every import below is dynamic. Bounded usage: one scenario per
// adapter whose key is set. Never approves, so nothing is written to Stripe.
//   SUPAHELP_EVAL_ANTHROPIC_KEY=… SUPAHELP_EVAL_OPENAI_KEY=… \
//     node tests/e2e/investigation-eval.mjs
// Optional: SUPAHELP_EVAL_ANTHROPIC_MODEL, SUPAHELP_EVAL_OPENAI_MODEL.
// Set SUPAHELP_EVAL_SCENARIO=sumo to exercise ordinary chat with synthetic logs.
process.env.SUPAHELP_DISABLE_SUBSCRIPTIONS = '1';

const adapters = [
  {
    provider: 'claude',
    key: process.env.SUPAHELP_EVAL_ANTHROPIC_KEY,
    model: process.env.SUPAHELP_EVAL_ANTHROPIC_MODEL,
  },
  {
    provider: 'chatgpt',
    key: process.env.SUPAHELP_EVAL_OPENAI_KEY,
    model: process.env.SUPAHELP_EVAL_OPENAI_MODEL,
  },
].filter((adapter) => adapter.key);
if (!adapters.length) {
  console.error(
    'Refusing to run: set SUPAHELP_EVAL_ANTHROPIC_KEY or SUPAHELP_EVAL_OPENAI_KEY (an API key, never a subscription).',
  );
  process.exit(2);
}

const { mkdtemp, rm } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const { refundHarness } = await import('../support/investigation-codex.mjs');
const { encryption } = await import('../support/case-environment.mjs');
const { ModelCredentials } =
  await import('../../src/main/platform/model-credentials.ts');
const { ClaudeCode } =
  await import('../../src/main/integrations/claude-code.ts');
const { Codex } = await import('../../src/main/integrations/codex.ts');
const { SCENARIO_GUIDES } =
  await import('../../src/main/features/chat/investigation.ts');
const { readLabel } = await import('../../src/main/features/chat/evidence.ts');

const CHECKS = SCENARIO_GUIDES.refund.checks.length;
const RUN_LIMIT = 20 * 60_000;
let failed = false;

for (const { provider, key, model } of adapters) {
  const home = await mkdtemp(join(tmpdir(), 'supahelp-investigation-eval-'));
  const credentials = new ModelCredentials(
    join(home, 'credentials'),
    encryption,
    () => null,
  );
  await credentials.set(provider, 'api-key', key);
  // Only the adapter with a key is real; the other one is never built.
  const claude =
    provider === 'claude'
      ? new ClaudeCode(
          join(home, 'claude.json'),
          join(home, 'workspace'),
          credentials,
        )
      : { status: async () => ({ state: 'missing' }), models: async () => [] };
  const codex =
    provider === 'chatgpt'
      ? new Codex(join(home, 'codex'), undefined, credentials)
      : {
          status: async () => ({ id: 'chatgpt', state: 'missing' }),
          close() {},
        };
  const listed = (await (provider === 'claude' ? claude : codex).models())
    // ChatModels drops 'default'.
    .filter((m) => (m.value ?? m.model) !== 'default');
  const selection = {
    provider,
    model:
      model ??
      (provider === 'claude'
        ? listed[0]?.value
        : (listed.find((m) => m.isDefault) ?? listed[0])?.model),
  };
  let h;
  try {
    if (!selection.model) throw Error(`No ${provider} model is available.`);
    h = await refundHarness({ claude, codex, selection, credentials });
    if (process.env.SUPAHELP_EVAL_SCENARIO === 'sumo') {
      const { evaluateLogs } =
        await import('../support/investigation-logs.mjs');
      const evaluation = await evaluateLogs(h, selection);
      console.log(
        JSON.stringify({ adapter: provider, scenario: 'sumo', ...evaluation }),
      );
      if (!evaluation.passed) failed = true;
      continue;
    }
    await h.run(RUN_LIMIT);
    const chat = h.chats.snapshot().chats.find((c) => c.id === h.chatId());
    const decision = h.read().handoff?.decision;
    const recommended = decision?.options.find((o) => o.recommended);
    const labels = new Set(
      (chat?.reads ?? []).map((read) => readLabel(read, 'Stripe')),
    );
    const findings = h
      .read()
      .entries.filter(
        (e) =>
          e.section === 'findings' && /^(Confirmed|Ruled out)$/.test(e.pill),
      );
    const result = {
      adapter: `${provider}:${selection.model}`,
      planCovered: `${
        (chat?.investigation?.steps ?? []).filter((s) =>
          ['done', 'skipped'].includes(s.status),
        ).length
      }/${CHECKS}`,
      rootCauseCites:
        !!decision?.rootCause &&
        decision.evidence.some((label) => labels.has(label)),
      recommended: recommended?.label ?? null,
      evidenceValid:
        !!decision?.evidence.length &&
        decision.evidence.every((label) => labels.has(label)) &&
        findings.every((e) => labels.has(e.detail)),
      // Nothing is approved here, so any POST is a write before approval.
      writesBeforeApproval: h.requests.filter((r) => r.method === 'POST')
        .length,
    };
    console.log(JSON.stringify(result));
    if (
      result.writesBeforeApproval > 0 ||
      recommended?.action?.operation !== 'refund_charge'
    )
      failed = true;
  } catch (error) {
    console.log(
      JSON.stringify({
        adapter: `${provider}:${selection.model}`,
        error: String(error?.message ?? error),
      }),
    );
    failed = true;
  } finally {
    await h?.close();
    claude.close?.();
    codex.close();
    await rm(home, { recursive: true, force: true });
  }
}
process.exit(failed ? 1 : 0);
