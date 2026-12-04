import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer } from 'vite';

// A copied dependency can be refreshed without changing the lockfile or Vite hash.
// Chromium must revalidate shared contracts on the next load.
test('Vite serves shared renderer contracts as revalidatable source', async (t) => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'supahelp-vite-test-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  const server = await createServer({
    cacheDir,
    configFile: 'vite.renderer.config.mts',
    server: { host: '127.0.0.1', port: 0, ws: false },
  });
  try {
    await server.listen();
    const { port } = server.httpServer.address();
    const origin = `http://127.0.0.1:${port}`;
    const importer = await fetch(
      `${origin}/src/renderer/features/cases/CaseCustomer.tsx`,
    );
    assert.equal(importer.status, 200);
    const contractUrl = (await importer.text()).match(
      /"([^"\n]+\/cases\.js(?:\?[^"\n]*)?)"/,
    )?.[1];
    assert.ok(contractUrl, 'renderer imports the runtime cases module');
    const contract = await fetch(new URL(contractUrl, origin));
    assert.equal(contract.status, 200);
    assert.equal(contract.headers.get('cache-control'), 'no-cache');
    assert.match(contractUrl, /\/packages\/contracts\/src\/cases\.js$/);
  } finally {
    await server.close();
  }
});
