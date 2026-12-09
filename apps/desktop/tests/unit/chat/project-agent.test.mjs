import assert from 'node:assert/strict';
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { projectAgent } from '../../../src/main/features/chat/project-agent.ts';

async function fixture(t) {
  const home = await realpath(
    await mkdtemp(join(tmpdir(), 'supahelp-project-')),
  );
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'project');
  await mkdir(root);
  const file = join(root, 'README.md');
  await writeFile(file, 'Example heading\nproject needle\n');
  return { home, root, file };
}

const value = (reply) => {
  assert.equal(reply.isError, undefined, reply.content[0].text);
  return JSON.parse(reply.content[0].text);
};

test('searches and reads only permitted project files', async (t) => {
  const { root, home } = await fixture(t);
  await writeFile(join(root, '.env'), 'project needle');
  await mkdir(join(root, 'docs'));
  await writeFile(join(home, 'outside.txt'), 'project needle');
  await link(join(home, 'outside.txt'), join(root, 'alias.txt'));
  await symlink(home, join(root, 'outside'), 'junction');
  const signal = new AbortController().signal;
  const agent = projectAgent(root, () => signal);
  assert.deepEqual(
    value(await agent.call('search_project', { query: 'NEEDLE' }, signal))
      .matches,
    [{ path: 'README.md', line: 2, text: 'project needle' }],
  );
  assert.ok(
    value(await agent.call('search_project', {})).matches.some(
      ({ path }) => path === 'docs/',
    ),
  );
  assert.equal(
    (await agent.call('search_project', { directory: 'outside' })).isError,
    true,
  );
  assert.deepEqual(
    value(
      await agent.call('read_project_file', {
        path: 'README.md',
        start_line: 2,
      }),
    ).lines[0],
    { line: 2, text: 'project needle' },
  );
  for (const path of [
    '.env',
    '../outside.txt',
    'outside/outside.txt',
    'alias.txt',
    join(root, 'README.md'),
    'README.md:stream',
  ]) {
    assert.equal(
      (await agent.call('read_project_file', { path })).isError,
      true,
      path,
    );
  }
  assert.equal(
    agent.tools.some((tool) => tool.name === 'edit_project_file'),
    false,
  );
});

test('declines, rejects stale approvals, and applies the exact approved project edit', async (t) => {
  const { root, file } = await fixture(t);
  const controller = new AbortController();
  const request = {
    path: 'README.md',
    before: 'project needle',
    after: 'replacement $&',
  };
  const initial = await readFile(file, 'utf8');
  const agent = (approve) =>
    projectAgent(root, () => controller.signal, approve);
  const edit = (approve) =>
    agent(approve).call('edit_project_file', request, controller.signal);
  assert.deepEqual(value(await edit(async () => false)), {
    status: 'declined',
  });
  assert.equal(await readFile(file, 'utf8'), initial);

  const stale = await edit(async () => {
    await writeFile(file, initial + 'Changed outside Supahelp\n');
    return true;
  });
  assert.equal(stale.isError, true);
  assert.match(await readFile(file, 'utf8'), /Changed outside Supahelp/);
  assert.deepEqual(
    value(
      await edit(async (proposal) => {
        assert.deepEqual(proposal, { tool: 'Edit', ...request });
        return true;
      }),
    ),
    { status: 'edited', path: 'README.md' },
  );
  assert.match(await readFile(file, 'utf8'), /replacement \$&/);

  assert.deepEqual(
    value(
      await agent(async () => true).call('create_project_file', {
        path: 'new.txt',
        content: 'new file',
      }),
    ),
    { status: 'created', path: 'new.txt' },
  );
  const concurrent = await agent(async () => {
    await writeFile(join(root, 'raced.txt'), 'created elsewhere');
    return true;
  }).call('create_project_file', {
    path: 'raced.txt',
    content: 'proposed text',
  });
  assert.equal(concurrent.isError, true);
  assert.equal(
    await readFile(join(root, 'raced.txt'), 'utf8'),
    'created elsewhere',
  );

  controller.abort();
  assert.equal(
    (
      await agent(async () =>
        assert.fail('aborted turn requested approval'),
      ).call('create_project_file', { path: 'aborted.txt', content: 'aborted' })
    ).isError,
    true,
  );
});
