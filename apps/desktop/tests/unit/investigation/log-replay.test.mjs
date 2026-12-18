import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  controlledProvider,
  refundHarness,
} from '../../support/investigation-codex.mjs';
import { evaluateLogs } from '../../support/investigation-logs.mjs';

test('ordinary chat refines the search through MCP, follows the returned trace and reviews the cause', async (t) => {
  let pass = 0;
  const claude = controlledProvider(async (call) => {
    const chat = (name, args) => call('supahelp-chat', name, args);
    const search = (query) => call('sumo_logic', 'runLogSearch', { query });
    if (++pass === 1) {
      await chat('start_investigation', {
        requestType: 'other',
        goal: 'Explain the failed report',
      });
      await search('invoice');
      return;
    }
    await assert.rejects(search('invoice'), /different/);
    const hit = await search('org_42');
    const trace = JSON.parse(hit.content[0].text)[0].trace;
    const result = await search(trace);
    await chat('finish_investigation', {
      outcome: 'diagnosed',
      finding: 'Storage denied writes (403)',
      alternative: 'Worker accepted the job',
      remaining: '',
      evidence: [JSON.parse(result.content.at(-1).text).evidenceId],
    });
  });
  const h = await refundHarness({ claude });
  t.after(() => h.close());
  const result = await evaluateLogs(h, {
    provider: 'claude',
    model: 'fixture-model',
  });
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(pass, 2);
  assert.equal(result.queries, 3);
});
