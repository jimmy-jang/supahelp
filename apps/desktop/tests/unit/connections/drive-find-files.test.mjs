import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiConnection } from '../../../src/main/integrations/connection-api.ts';
import { providerFor } from '../../../src/main/integrations/connection-providers.ts';

function drive(t, responses) {
  const queries = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.pathname, '/drive/v3/files');
    queries.push(url.searchParams.get('q'));
    const next = responses.shift() ?? [];
    if (next === 'error') throw new TypeError('fetch failed');
    return Response.json(Array.isArray(next) ? { files: next } : next);
  });
  const api = new ApiConnection(
    providerFor('google-drive'),
    {
      access: 'write',
      values: { clientId: 'fixture' },
      actions: [],
      tokens: { access_token: 'fixture-token', token_type: 'Bearer' },
    },
    async () => {},
    async () => {},
  );
  t.after(() => api.close());
  const find = async (args) =>
    JSON.parse((await api.callTool('find_files', args)).content[0].text);
  return { find, queries };
}

const file = (id, name) => ({
  id,
  name,
  mimeType: 'application/vnd.google-apps.document',
  webViewLink: `https://docs.google.com/document/d/${id}`,
});

test('Drive retries an empty search by word prefixes and ranks close names', async (t) => {
  const { find, queries } = drive(t, [
    [],
    [file('2', 'Release notes'), file('1', 'Refund Policy')],
  ]);
  const result = await find({ query: 'refnd pol' });
  assert.equal(queries.length, 2);
  assert.equal(
    queries[1],
    "trashed = false and (name contains 'ref' or name contains 'pol')",
  );
  assert.deepEqual(result.files, []);
  assert.equal(result.close[0].name, 'Refund Policy');
  assert.match(result.notice, /ask the user/);
});

test('Drive does not retry when the first search finds files', async (t) => {
  const { find, queries } = drive(t, [[file('1', 'Refund Policy')]]);
  const result = await find({ query: 'refund' });
  assert.equal(queries.length, 1);
  assert.equal(result.files[0].name, 'Refund Policy');
  assert.equal(result.close, undefined);
});

test('Drive does not retry an empty later page', async (t) => {
  const { find, queries } = drive(t, [[]]);
  await find({ query: 'refnd', pageToken: 'next' });
  assert.equal(queries.length, 1);
});

test('Drive prefix retry escapes apostrophes', async (t) => {
  const { find, queries } = drive(t, [[], []]);
  await find({ query: "O'Brien notes" });
  assert.equal(
    queries[1],
    "trashed = false and (name contains 'o\\'b' or name contains 'not')",
  );
});

test('Drive keeps the first result when the retry fails', async (t) => {
  const { find, queries } = drive(t, [[], 'error']);
  const result = await find({ query: 'refnd pol' });
  assert.equal(queries.length, 2);
  assert.deepEqual(result, { files: [] });
});

test('Drive does not retry an empty first page that has more pages', async (t) => {
  const { find, queries } = drive(t, [{ files: [], nextPageToken: 'more' }]);
  const result = await find({ query: 'refnd' });
  assert.equal(queries.length, 1);
  assert.equal(result.nextPageToken, 'more');
});
