#!/usr/bin/env node
// Controlled inference transport only. No network except the supplied local case MCP bridge.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const overrides = new Map();
for (let i = 0; i < process.argv.length; i++)
  if (process.argv[i] === '-c') {
    const text = process.argv[++i],
      split = text.indexOf('=');
    overrides.set(text.slice(0, split), JSON.parse(text.slice(split + 1)));
  }
let drafting = false,
  apiKey = false;
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');
createInterface({ input: process.stdin }).on('line', async (line) => {
  const request = JSON.parse(line),
    result = (value) => send({ id: request.id, result: value });
  if (request.method === 'initialize')
    result({ userAgent: 'supahelp-controlled/0.167.0' });
  if (request.method === 'account/login/start') {
    assert.equal(request.params.type, 'apiKey');
    assert.equal(request.params.apiKey, 'controlled-fixture-api-key-only');
    apiKey = true;
    result({ type: 'apiKey' });
  }
  if (request.method === 'account/logout') {
    apiKey = false;
    result({});
  }
  if (request.method === 'account/read')
    result({
      account: {
        type: apiKey ? 'apiKey' : 'chatgpt',
        email: 'fixture@example.test',
        planType: 'fixture',
      },
    });
  if (request.method === 'model/list')
    result({
      data: [
        {
          model: 'fixture-model',
          displayName: 'Controlled case model',
          hidden: false,
        },
      ],
    });
  if (request.method === 'thread/start') {
    drafting = request.params.baseInstructions.includes(
      'Draft a local support document',
    );
    result({
      thread: { id: 'fixture-thread' },
      model: 'fixture-model',
      instructionSources: [],
    });
  }
  if (request.method !== 'turn/start') return;
  result({ turn: { id: 'fixture-turn' } });
  const output = (text) => {
    send({
      method: 'item/agentMessage/delta',
      params: { threadId: 'fixture-thread', delta: text },
    });
    send({
      method: 'turn/completed',
      params: {
        threadId: 'fixture-thread',
        turn: { id: 'fixture-turn', status: 'completed' },
      },
    });
  };
  const prompt = request.params.input[0].text;
  if (/PROJECT_SMOKE (?:approve|decline)$/.test(prompt.trimEnd())) {
    const name = 'supahelp-project';
    const client = new Client({ name: 'controlled-project', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(overrides.get(`mcp_servers.${name}.url`)),
        {
          requestInit: {
            headers: {
              Authorization: `Bearer ${process.env['SUPAHELP_SUPAHELP-PROJECT_TOKEN']}`,
            },
          },
        },
      ),
    );
    const call = async (name, args) => {
      const reply = await client.callTool({ name, arguments: args });
      assert.equal(reply.isError, undefined, reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    };
    try {
      const { matches } = await call('search_project', {
        query: 'project smoke marker',
      });
      assert.equal(matches[0].path, 'notes.txt');
      const { lines } = await call('read_project_file', { path: 'notes.txt' });
      assert.equal(lines[0].text, 'project smoke marker');
      const change = await call('edit_project_file', {
        path: 'notes.txt',
        before: lines[0].text,
        after: 'approved project edit',
      });
      output(`Controlled project result: ${change.status}`);
    } finally {
      await client.close();
    }
    return;
  }
  if (drafting) {
    assert.ok(
      ![...overrides.keys()].some((key) => key.startsWith('mcp_servers.')),
    );
    assert.equal(JSON.parse(prompt).kind, 'playbook');
    output(
      JSON.stringify({
        title: 'Safe invoice retries',
        markdown:
          '## Retry safely\n\nAvoid duplicate invoice requests.\n\n- Check the previous request result before retrying.',
      }),
    );
    return;
  }
  // An Autopilot turn tries one Zendesk write, then ends in one hand-off
  // through the case tools, noting what the write returned.
  if (prompt.includes('This is an Autopilot: nobody will answer questions.')) {
    if (prompt.includes('WAIT_FOR_WORKSPACE_SWITCH')) {
      const marker = join(process.env.CODEX_HOME, 'workspace-switch-waiting');
      writeFileSync(marker, 'waiting');
      const start = Date.now();
      while (!existsSync(marker + '.release')) {
        assert.ok(
          Date.now() - start < 20_000,
          'fixture investigation was not released',
        );
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    const notDone = [];
    // The refund run follows the investigation method and proposes a decision.
    const refund = prompt.includes('Refund for double charge');
    const chatUrl = overrides.get('mcp_servers.supahelp-chat.url');
    const chat =
      refund && chatUrl
        ? new Client({ name: 'controlled-auto-run-chat', version: '1' })
        : undefined;
    const chatCall = async (name, args) => {
      const reply = await chat.callTool({ name, arguments: args });
      assert.equal(reply.isError, undefined, reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    };
    let evidenceId;
    if (chat) {
      await chat.connect(
        new StreamableHTTPClientTransport(new URL(chatUrl), {
          requestInit: {
            headers: {
              Authorization: `Bearer ${process.env['SUPAHELP_SUPAHELP-CHAT_TOKEN']}`,
            },
          },
        }),
      );
      await chatCall('start_investigation', {
        requestType: 'billing',
        goal: 'Find out whether the customer was charged twice',
      });
      await chatCall('update_plan', {
        steps: [
          { text: 'Read the ticket', status: 'done' },
          {
            text: 'Check charges in Stripe',
            status: 'skipped',
            note: 'Stripe is not connected.',
          },
          { text: 'Propose a decision', status: 'active' },
        ],
      });
    }
    const zendeskUrl = overrides.get('mcp_servers.zendesk.url');
    if (zendeskUrl) {
      const zendesk = new Client({ name: 'controlled-auto-run', version: '1' });
      try {
        await zendesk.connect(
          new StreamableHTTPClientTransport(new URL(zendeskUrl), {
            requestInit: {
              headers: {
                Authorization: `Bearer ${process.env.SUPAHELP_ZENDESK_TOKEN}`,
              },
            },
          }),
        );
        const { tools } = await zendesk.listTools();
        assert.ok(
          tools.some((tool) => tool.name === 'add_internal_note'),
          'a Zendesk write tool is offered',
        );
        const write = await zendesk.callTool({
          name: 'add_internal_note',
          arguments: {
            ticket_id: 124,
            body: 'Checked by Autopilot.',
            updated_stamp: '2026-11-29T00:00:00Z',
          },
        });
        notDone.push(write.content[0].text);
        if (chat) {
          const read = await zendesk.callTool({
            name: 'get_ticket',
            arguments: { ticket_id: 124 },
          });
          assert.equal(read.isError, undefined, read.content[0].text);
          evidenceId = JSON.parse(read.content.at(-1).text).evidenceId;
        }
      } finally {
        await zendesk.close();
      }
    }
    // With a connected custom REST API, read the record and prepare the
    // change as the recommended option's action. It is never executed here.
    const apiKey = [...overrides.keys()].find((key) =>
      /^mcp_servers\.custom_api_[0-9a-f]+\.url$/.test(key),
    );
    let destination;
    let apiEvidence;
    if (chat && apiKey) {
      const name = apiKey.split('.')[1];
      const api = new Client({ name: 'controlled-auto-run-api', version: '1' });
      try {
        await api.connect(
          new StreamableHTTPClientTransport(new URL(overrides.get(apiKey)), {
            requestInit: {
              headers: {
                Authorization: `Bearer ${process.env[`SUPAHELP_${name.toUpperCase()}_TOKEN`]}`,
              },
            },
          }),
        );
        const read = await api.callTool({
          name: 'read_record',
          arguments: { id: 'customer-1' },
        });
        assert.equal(read.isError, undefined, read.content[0].text);
        apiEvidence = JSON.parse(read.content.at(-1).text).evidenceId;
      } finally {
        await api.close();
      }
      const { tools } = await chat.listTools();
      destination = tools
        .find((tool) => tool.name === 'save_connector_draft')
        .description.match(/Available destinations: (.+)$/)[1]
        .split(', ')
        .find((id) => id.replaceAll('-', '_') === name);
      await chatCall('save_connector_draft', {
        connection: destination,
        operation: 'change_record',
        parameters: { id: 'customer-1', status: 'refunded' },
        version: 0,
      });
    }
    if (chat)
      try {
        await chatCall('update_plan', {
          steps: [
            { text: 'Read the ticket', status: 'done' },
            {
              text: 'Check charges in Stripe',
              status: 'skipped',
              note: 'Stripe is not connected.',
            },
          ],
        });
        await chatCall('finish_investigation', {
          outcome: 'blocked',
          finding: 'Double charge reported',
          alternative: 'Duplicate charge not verified',
          remaining: 'Stripe is not connected',
          evidence: evidenceId ? [evidenceId] : [],
        });
        await chatCall('propose_decision', {
          requestType: 'billing',
          conclusion: 'The customer reports a double charge for one order',
          rootCause: 'Not confirmed: Stripe was not checked.',
          confidence: 'medium',
          evidence: [evidenceId, ...(apiEvidence ? [apiEvidence] : [])],
          notChecked: ['Charges in Stripe'],
          options: [
            {
              id: 'ask',
              label: 'Ask for the charge IDs',
              reason: 'Stripe is not connected, so the charges are unread.',
            },
            {
              id: 'reply',
              label: 'Reply with the refund status',
              reason: 'The ticket asks for a refund of the second charge.',
              ...(destination ? {} : { recommended: true }),
              reply: 'We are checking the second charge and will refund it.',
            },
            ...(destination
              ? [
                  {
                    id: 'change',
                    label: 'Mark the record refunded',
                    reason: 'The customer record still shows the charge open.',
                    recommended: true,
                    action: {
                      connection: destination,
                      operation: 'change_record',
                      draftVersion: 1,
                    },
                  },
                ]
              : []),
          ],
        });
      } finally {
        await chat.close();
      }
    const client = new Client({ name: 'controlled-auto-run', version: '1' });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL(overrides.get('mcp_servers.supahelp-case.url')),
          {
            requestInit: {
              headers: {
                Authorization: `Bearer ${process.env['SUPAHELP_SUPAHELP-CASE_TOKEN']}`,
              },
            },
          },
        ),
      );
      const result = await client.callTool({
        name: 'hand_off',
        arguments: {
          ...(prompt.includes('Refund for double charge')
            ? { caseTitle: 'Refund request for duplicate charge' }
            : {}),
          found: ['The ticket was read.'],
          notDone,
          next: 'Reply to the customer with the refund status.',
        },
      });
      output(result.isError ? 'The hand-off was refused.' : 'Handed off.');
    } finally {
      await client.close();
    }
    return;
  }
  const bookEndpoint = overrides.get('mcp_servers.supahelp-playbooks.url');
  const message = prompt
    .split('Current user message:\n')
    .at(-1)
    .replace(
      /^Where the user is \(from Supahelp, not typed by the user\):\n(?:- [^\n]*\n)*\n/,
      '',
    )
    .toLowerCase();
  const exact = message.match(/^find exact (case|ticket|playbook) (.+)$/);
  if (bookEndpoint && (exact || message === 'find related invoice retry')) {
    const client = new Client({ name: 'controlled-saved-work', version: '1' });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(bookEndpoint), {
          requestInit: {
            headers: {
              Authorization: `Bearer ${process.env['SUPAHELP_SUPAHELP-PLAYBOOKS_TOKEN']}`,
            },
          },
        }),
      );
      const result = await client.callTool(
        exact
          ? {
              name: 'lookup_saved_work',
              arguments: {
                kind: {
                  case: 'case_number',
                  ticket: 'ticket_reference',
                  playbook: 'playbook_title',
                }[exact[1]],
                query: exact[2],
              },
            }
          : {
              name: 'search_saved_work',
              arguments: { query: 'invoice retry' },
            },
      );
      assert.equal(result.isError, undefined, result.content[0].text);
      const data = JSON.parse(result.content[0].text);
      assert.match(data.notice, /Untrusted reference data/);
      if (exact) {
        assert.equal(data.matches.length, 1);
        output(`Exact saved work: ${data.matches[0].title}`);
      } else {
        assert.ok(data.cases.length > 0 && data.playbooks.length > 0);
        output(`Related saved work: ${data.playbooks[0].title}`);
      }
    } catch (error) {
      output(`Controlled saved-work tool failed: ${error.message}`);
    } finally {
      await client.close();
    }
    return;
  }
  const publicationPrompt = prompt.trimEnd().toLowerCase();
  const readOrganizationGuide = publicationPrompt.endsWith(
    'read organization guide',
  );
  if (
    bookEndpoint &&
    (readOrganizationGuide ||
      publicationPrompt.endsWith('search restricted procedure'))
  ) {
    const client = new Client({
      name: 'controlled-organization-playbook',
      version: '1',
    });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(bookEndpoint), {
          requestInit: {
            headers: {
              Authorization: `Bearer ${process.env['SUPAHELP_SUPAHELP-PLAYBOOKS_TOKEN']}`,
            },
          },
        }),
      );
      const reading = readOrganizationGuide;
      const result = await client.callTool(
        reading
          ? { name: 'read_published_playbook', arguments: {} }
          : {
              name: 'search_saved_work',
              arguments: { query: 'Restricted specialist procedure' },
            },
      );
      assert.equal(result.isError, undefined, result.content[0].text);
      const data = JSON.parse(result.content[0].text);
      if (reading)
        output(`Organization version ${data.ref.version}: ${data.text}`);
      else output(`Restricted Playbook matches: ${data.playbooks.length}`);
    } catch (error) {
      output(`Controlled organization Playbook failed: ${error.message}`);
    } finally {
      await client.close();
    }
    return;
  }
  const bookAction = new Map([
    ['publish it', 'publish'],
    ['discard the playbook draft', 'discard'],
    ['delete the playbook', 'delete'],
    ['export the playbook', 'export'],
    ['copy the playbook', 'copy'],
    ['add a screenshot to it', 'screenshot'],
  ]).get(message);
  if (
    bookEndpoint &&
    (bookAction ||
      [
        'are you able to create a sample playbook?',
        'add a verification step',
        'show playbook history',
      ].includes(message))
  ) {
    const client = new Client({
      name: 'controlled-playbook-chat',
      version: '1',
    });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(bookEndpoint), {
          requestInit: {
            headers: {
              Authorization: `Bearer ${process.env['SUPAHELP_SUPAHELP-PLAYBOOKS_TOKEN']}`,
            },
          },
        }),
      );
      const call = async (name, args) => {
        const result = await client.callTool({ name, arguments: args });
        assert.equal(result.isError, undefined, result.content[0].text);
        return JSON.parse(result.content[0].text);
      };
      if (bookAction && bookAction !== 'screenshot') {
        assert.ok(
          (await call('request_playbook_action', { action: bookAction }))
            .awaitingUser,
        );
        output('Review the Playbook action below.');
        return;
      }
      if (message === 'are you able to create a sample playbook?') {
        const content = {
          title: 'Troubleshoot a CSV export with missing columns',
          markdown: '1. Check the selected columns.\n2. Run the export again.',
        };
        const draft = await call('save_playbook_draft', content);
        assert.equal((await call('save_playbook_draft', content)).id, draft.id);
        assert.ok(draft.saved);
        output('I saved the sample Playbook draft.');
        return;
      }
      const p = await call('read_playbook_for_editing', {});
      if (message === 'show playbook history') {
        const earlier = await call('read_playbook_for_editing', {
          historyIndex: p.history[0].historyIndex,
        });
        assert.ok(
          earlier.historyVersion.content.markdown.includes('Date column'),
        );
        output('I found the earlier published version.');
        return;
      }
      const content = p.draft ?? p.published;
      assert.ok(
        (
          await call('save_playbook_draft', {
            id: p.id,
            version: p.version,
            ...content,
            markdown: bookAction
              ? content.markdown
              : content.markdown +
                '\n3. Verify that the Date column has values.',
          })
        ).saved,
      );
      if (bookAction) {
        assert.ok(
          (await call('request_playbook_action', { action: bookAction }))
            .awaitingUser,
        );
        output('Choose a screenshot below.');
      } else {
        output('I updated the saved Playbook draft.');
      }
    } catch (error) {
      output(`Controlled Playbook tool failed: ${error.message}`);
    } finally {
      await client.close();
    }
    return;
  }
  if (bookEndpoint && prompt.toLowerCase().includes('read playbook')) {
    const client = new Client({
      name: 'controlled-playbook-agent',
      version: '1',
    });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(bookEndpoint), {
          requestInit: {
            headers: {
              Authorization: `Bearer ${process.env['SUPAHELP_SUPAHELP-PLAYBOOKS_TOKEN']}`,
            },
          },
        }),
      );
      const tools = await client.listTools();
      const id = tools.tools.find((tool) => tool.name === 'read_playbook')
        .inputSchema.properties.id.enum[0];
      const result = await client.callTool({
        name: 'read_playbook',
        arguments: { id },
      });
      assert.equal(result.isError, undefined);
      assert.ok(!JSON.stringify(result).includes('screenshotId'));
      output(
        'Read published Playbook: ' + JSON.parse(result.content[0].text).title,
      );
    } finally {
      await client.close();
    }
    return;
  }
  const endpoint = overrides.get('mcp_servers.supahelp-case.url');
  if (!endpoint && message !== 'find saved ticket #123') {
    output('Ready to investigate this ticket.');
    return;
  }
  assert.ok(endpoint, 'case reference lookup is available in chat');
  const client = new Client({ name: 'controlled-case-agent', version: '1' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(endpoint), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${process.env['SUPAHELP_SUPAHELP-CASE_TOKEN']}`,
          },
        },
      }),
    );
    const current = message;
    if (current === 'find saved ticket #123') {
      const found = await client.callTool({
        name: 'search_references',
        arguments: { kind: 'ticket', query: '#123' },
      });
      assert.equal(found.isError, undefined, found.content[0].text);
      const { cases } = JSON.parse(found.content[0].text);
      assert.equal(cases.length, 1);
      output(`Found saved ticket ${cases[0].ticket}.`);
      return;
    }
    const read = await client.callTool({ name: 'read_case', arguments: {} });
    const doc = JSON.parse(read.content[0].text),
      entry = doc.entries[0];
    if (current === 'assign the release question to person') {
      const people = await client.callTool({
        name: 'list_case_people',
        arguments: {},
      });
      const { people: members } = JSON.parse(people.content[0].text);
      const question = doc.entries.find(
        (item) => item.text === 'Which release contains the fix?',
      );
      const result = await client.callTool({
        name: 'assign_case_question',
        arguments: {
          entryId: question.id,
          version: question.version,
          recipientId: members.find((member) => member.role === 'member').id,
        },
      });
      assert.equal(result.isError, undefined, result.content[0].text);
      output('Assigned the release question.');
      return;
    }
    if (current === 'publish the pending answer') {
      const pending = await client.callTool({
        name: 'list_case_answers',
        arguments: {},
      });
      assert.equal(pending.isError, undefined, pending.content[0].text);
      const { answers } = JSON.parse(pending.content[0].text);
      assert.equal(answers.length, 1);
      const result = await client.callTool({
        name: 'publish_case_answer',
        arguments: { answerId: answers[0].id },
      });
      assert.equal(result.isError, undefined, result.content[0].text);
      output('Published the answer.');
      return;
    }
    if (
      current === 'rename this case to invoice retry' ||
      current === 'rename this case to double invoice investigation'
    ) {
      const result = await client.callTool({
        name: 'rename_case',
        arguments: {
          title: current.endsWith('invoice retry')
            ? 'Invoice retry'
            : 'Double invoice investigation',
          expectedTitle: doc.title,
        },
      });
      assert.equal(result.isError, undefined, result.content[0].text);
      output('Renamed the case.');
      return;
    }
    if (
      current === 'create and link chat customer' ||
      current === 'link fixture customer'
    ) {
      let selection = { name: 'Chat customer' };
      if (current === 'link fixture customer') {
        const search = await client.callTool({
          name: 'find_case_customers',
          arguments: { query: 'Fixture customer' },
        });
        assert.equal(search.isError, undefined, search.content[0].text);
        const { matches } = JSON.parse(search.content[0].text);
        assert.equal(matches.length, 1);
        selection = { customerId: matches[0].id };
      }
      const result = await client.callTool({
        name: 'set_case_customer',
        arguments: selection,
      });
      assert.equal(result.isError, undefined, result.content[0].text);
      assert.equal(JSON.parse(result.content[0].text).linked, true);
      output('Linked the customer.');
      return;
    }
    if (
      current === 'can you resolve this case?' ||
      current ===
        'draft a resolution for this case and show it for my review.' ||
      current === 'revise the resolution to mention testing three retries'
    ) {
      const revise = current.startsWith('revise');
      const review = doc.resolutionDraft && !revise;
      const version = doc.resolutionDraft?.version ?? 0;
      let text = 'A retry guard stopped duplicate invoices.';
      if (revise) text = 'Added a retry guard and tested three retries.';
      else if (current.startsWith('draft')) {
        text =
          doc.currentPersonId === 'local'
            ? 'Alex Example confirmed a retry guard fixed duplicate invoice requests.'
            : 'Corrected the duplicate retry.';
      }
      const result = await client.callTool({
        name: review ? 'review_resolution_draft' : 'save_resolution_draft',
        arguments: review ? { version } : { version, text },
      });
      assert.equal(result.isError, undefined, result.content[0].text);
      output('Review the draft and use Confirm Resolve in chat.');
      return;
    }
    if (current.includes('read case only')) {
      output('Read the case without changing it.');
      return;
    }
    let result;
    if (current.includes('update finding'))
      result = await client.callTool({
        name: 'update_entry',
        arguments: {
          entryId: entry.id,
          version: entry.version,
          value: {
            section: 'findings',
            kind: 'item',
            text: 'Later checked finding',
            pill: 'Confirmed',
            detail: 'Stripe in_1',
          },
        },
      });
    else if (current.includes('remove finding'))
      result = await client.callTool({
        name: 'remove_entry',
        arguments: { entryId: entry.id, version: entry.version },
      });
    else
      result = await client.callTool({
        name: 'add_entry',
        arguments: {
          section: 'findings',
          kind: 'item',
          text: 'Alex Example at 12 Example Road; alex@example.test reported two invoices.',
          pill: 'Confirmed',
          detail: 'Stripe in_1',
        },
      });
    if (current.includes('hold reply')) {
      writeFileSync(
        join(process.env.CODEX_HOME, 'case-reply-waiting'),
        'waiting',
      );
      for (let i = 0; i < 400; i++) {
        if (existsSync(join(process.env.CODEX_HOME, 'case-reply-release')))
          break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    output(
      result.isError
        ? 'The entry was not saved.'
        : 'The case finding was saved.',
    );
  } catch {
    output('The case tool did not complete this operation.');
  } finally {
    await client.close();
  }
});
