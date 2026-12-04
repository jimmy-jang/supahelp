import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiConnection } from '../../../src/main/integrations/connection-api.ts';
import { OutlookConnection } from '../../../src/main/integrations/connection-api/outlook.ts';
import { providerFor } from '../../../src/main/integrations/connection-providers.ts';

const connected = (scope, values = {}) => ({
  access: 'read',
  values,
  actions: [],
  tokens: { access_token: 'fixture-access-token', scope },
});
const window = { after: 1_800_000_000_000, through: 1_800_000_060_000 };
const signal = AbortSignal.timeout(5000);
const noop = async () => {};
const json = (value) => Response.json(value);

function fixtureEnv(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
}

test('Gmail lists labels and reads incoming messages from the selected label only', async (t) => {
  fixtureEnv(t, {
    SUPAHELP_GMAIL_CLIENT_ID: 'fixture-app',
    SUPAHELP_GMAIL_DESKTOP_CLIENT_SECRET: 'fixture-secret',
  });
  const raw = new ApiConnection(
    providerFor('gmail'),
    connected('gmail.readonly'),
    noop,
    noop,
  );
  t.after(() => raw.close());
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://gmail.googleapis.com');
    assert.equal(init.method, 'GET');
    const base = '/gmail/v1/users/me';
    if (url.pathname === base + '/profile')
      return json({ emailAddress: 'support@example.test' });
    if (url.pathname === base + '/labels')
      return json({
        labels: [
          { id: 'INBOX', name: 'INBOX', type: 'system' },
          { id: 'SENT', name: 'SENT', type: 'system' },
          { id: 'Label_1', name: 'Requests', type: 'user' },
        ],
      });
    if (url.pathname === base + '/messages') {
      assert.deepEqual(url.searchParams.getAll('labelIds'), ['Label_1']);
      assert.equal(url.searchParams.get('pageToken'), 'page-1');
      assert.match(
        url.searchParams.get('q'),
        /after:1799999999 before:1800000061/,
      );
      return json({
        messages: [{ id: 'incoming' }, { id: 'sent' }, { id: 'moved' }],
        nextPageToken: 'page-2',
      });
    }
    const id = url.pathname.split('/').at(-1);
    if (url.searchParams.get('metadataHeaders') === 'From')
      return json({
        id,
        payload: {
          headers: [
            {
              name: 'From',
              value:
                id === 'incoming'
                  ? '"Example, Pat" <pat@example.test>'
                  : id === 'encoded'
                    ? '=?UTF-8?Q?Jos=C3=A9?= =?UTF-8?B?IEV4YW1wbGU=?= <jose@example.test>'
                    : 'sender@example.test',
            },
          ],
        },
      });
    if (url.searchParams.get('format') === 'metadata')
      return json({ threadId: 'thread' });
    return json({
      id,
      internalDate: String(window.after + 1),
      labelIds:
        id === 'incoming'
          ? ['Label_1']
          : id === 'sent'
            ? ['Label_1', 'SENT']
            : ['INBOX'],
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Subject', value: 'Customer question' }],
        body: { data: Buffer.from('Please help').toString('base64url') },
      },
    });
  });
  await raw.connect(false);
  const [target] = raw.mailTargets();
  assert.deepEqual(
    (await raw.mailFolders(signal)).map(({ name }) => name),
    ['Inbox', 'Requests'],
  );
  assert.deepEqual(
    await raw.mailPage(
      target,
      'Label_1',
      { ...window, page: 'page-1' },
      signal,
    ),
    {
      messages: [
        {
          id: 'incoming',
          receivedAt: window.after + 1,
          subject: 'Customer question',
          text: 'Please help',
        },
      ],
      next: 'page-2',
    },
  );
  assert.match(
    await raw.mailLink(target, 'incoming', signal),
    /^https:\/\/mail\.google\.com\/mail\/\?authuser=.*#all\/thread$/,
  );
  assert.deepEqual(await raw.mailSender(target, 'incoming', signal), {
    name: 'Example, Pat',
    email: 'pat@example.test',
  });
  assert.equal(
    (await raw.mailSender(target, 'encoded', signal)).name,
    'José Example',
  );
  assert.deepEqual(await raw.mailSender(target, 'address', signal), {
    name: 'sender@example.test',
    email: 'sender@example.test',
  });
  await assert.rejects(
    raw.mailSender({ ...target, key: 'different' }, 'incoming', signal),
    /Invalid Gmail message/,
  );
  await assert.rejects(
    raw.mailPage({ ...target, key: 'different' }, 'Label_1', window, signal),
    /Invalid Gmail source/,
  );
});

test('Outlook lists nested shared folders and keeps pagination and original links in the selected mailbox', async (t) => {
  fixtureEnv(t, { SUPAHELP_OUTLOOK_CLIENT_ID: 'fixture-app' });
  const address = 'support@example.test';
  const shared = '/v1.0/users/' + encodeURIComponent(address);
  const raw = new OutlookConnection(
    connected('Mail.Read Mail.Read.Shared User.Read', {
      sharedMailbox: address,
    }),
    noop,
    noop,
  );
  t.after(() => raw.close());
  const path = shared + '/mailFolders/nested/messages';
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://graph.microsoft.com');
    assert.equal(init.method, 'GET');
    if (url.pathname === '/v1.0/me')
      return json({ id: 'account-a', mail: 'me@example.test' });
    if (url.pathname.endsWith('/mailFolders/inbox'))
      return json({ id: 'inbox' });
    if (url.pathname === '/v1.0/me/mailFolders') return json({ value: [] });
    if (url.pathname === shared + '/mailFolders')
      return json({
        value: [{ id: 'parent', displayName: 'Support', childFolderCount: 1 }],
      });
    if (url.pathname === shared + '/mailFolders/parent/childFolders')
      return json({
        value: [{ id: 'nested', displayName: 'Requests', childFolderCount: 0 }],
      });
    if (url.pathname === path) {
      assert.match(new Headers(init.headers).get('prefer'), /ImmutableId/);
      if (url.searchParams.has('$skiptoken')) return json({ value: [] });
      assert.match(
        url.searchParams.get('$filter'),
        /receivedDateTime gt .* and receivedDateTime le /,
      );
      return json({
        value: [
          {
            id: 'incoming',
            subject: 'Request',
            receivedDateTime: new Date(window.after + 1).toISOString(),
          },
          { id: 'outgoing', from: { emailAddress: { address } } },
          { id: 'draft', isDraft: true },
        ],
        '@odata.nextLink': url.origin + path + '?$skiptoken=fixture',
      });
    }
    assert.equal(url.pathname, shared + '/messages/incoming');
    if (url.searchParams.get('$select') === 'id,from')
      return json({
        id: 'incoming',
        from: {
          emailAddress: { name: 'Pat Example', address: 'pat@example.test' },
        },
      });
    return url.searchParams.get('$select') === 'body'
      ? json({ body: { contentType: 'text', content: 'Could you help?' } })
      : json({ webLink: 'https://outlook.office.com/mail/inbox/id/incoming' });
  });
  await raw.connect(false);
  const [, target] = raw.mailTargets();
  assert.equal(target.address, address);
  const folders = await raw.mailFolders(signal);
  assert.deepEqual(
    folders.map((folder) => [folder.name, folder.target.key]),
    [
      ['Support', target.key],
      ['Support / Requests', target.key],
    ],
  );
  const first = await raw.mailPage(target, 'nested', window, signal);
  assert.deepEqual(first.messages, [
    {
      id: 'incoming',
      receivedAt: window.after + 1,
      subject: 'Request',
      text: 'Could you help?',
    },
  ]);
  assert.deepEqual(
    (
      await raw.mailPage(
        target,
        'nested',
        { ...window, page: first.next },
        signal,
      )
    ).messages,
    [],
  );
  await assert.rejects(
    raw.mailPage(
      target,
      'nested',
      {
        ...window,
        page: 'https://graph.microsoft.com/v1.0/me/messages?$skiptoken=other',
      },
      signal,
    ),
    /continuation outside the selected Outlook mailbox/,
  );
  assert.equal(
    await raw.mailLink(target, 'incoming', signal),
    'https://outlook.office.com/mail/inbox/id/incoming',
  );
  assert.deepEqual(await raw.mailSender(target, 'incoming', signal), {
    name: 'Pat Example',
    email: 'pat@example.test',
  });
});
