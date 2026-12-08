#!/usr/bin/env node
// Controlled model runtime; it invokes the real MCP connection supplied by the app.
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const overrides = new Map();
for (let i = 0; i < process.argv.length; i++)
  if (process.argv[i] === '-c') {
    const text = process.argv[++i];
    const split = text.indexOf('=');
    overrides.set(text.slice(0, split), JSON.parse(text.slice(split + 1)));
  }
let fixtureApiMode = false;
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
createInterface({ input: process.stdin }).on('line', async (line) => {
  const request = JSON.parse(line);
  const result = (value) => send({ id: request.id, result: value });
  if (request.method === 'initialize')
    result({ userAgent: 'supahelp-test/0.167.0' });
  if (request.method === 'account/login/start') {
    fixtureApiMode = request.params.type === 'apiKey';
    result({});
  }
  if (request.method === 'account/read')
    result({
      account: {
        type: fixtureApiMode ? 'apiKey' : 'chatgpt',
        email: 'fixture@example.invalid',
        planType: 'test',
      },
    });
  if (request.method === 'model/list')
    result({
      data: [
        {
          model: 'fixture-model',
          displayName: 'Controlled test agent',
          hidden: false,
        },
      ],
    });
  if (request.method === 'thread/start')
    result({
      thread: { id: 'fixture-thread' },
      model: 'fixture-model',
      instructionSources: [],
    });
  if (request.method === 'turn/start') {
    result({ turn: { id: 'fixture-turn' } });
    const agent = new Client({ name: 'controlled-agent', version: '1.0.0' });
    try {
      const prompt = request.params.input
        .findLast((item) => item.type === 'text')
        ?.text.trim();
      const followUp = prompt?.endsWith('Continue without checking the ticket');
      const repeatRead = prompt?.endsWith('Check Zendesk ticket 123 again');
      if (followUp || repeatRead) {
        if (repeatRead) {
          await agent.connect(
            new StreamableHTTPClientTransport(
              new URL(overrides.get('mcp_servers.zendesk.url')),
              {
                requestInit: {
                  headers: {
                    Authorization: `Bearer ${process.env.SUPAHELP_ZENDESK_TOKEN}`,
                  },
                },
              },
            ),
          );
          const read = await agent.callTool({
            name: 'get_ticket',
            arguments: { ticket_id: 123 },
          });
          if (read.isError) throw Error('Fixture ticket read failed');
        }
        send({
          method: 'item/agentMessage/delta',
          params: {
            threadId: 'fixture-thread',
            delta: repeatRead
              ? 'Checked the ticket again.'
              : 'Continued without a ticket read.',
          },
        });
        send({
          method: 'turn/completed',
          params: {
            threadId: 'fixture-thread',
            turn: { id: 'fixture-turn', status: 'completed' },
          },
        });
        return;
      }
      const clarify = prompt?.endsWith(
        'Prepare a draft for Zendesk ticket 123',
      );
      const zendesk = clarify || prompt?.endsWith('Customer reply');
      const custom = request.params.input.some(
        (item) => item.type === 'text' && item.text.includes('custom API'),
      );
      const outlook = request.params.input.some(
        (item) => item.type === 'text' && item.text.includes('with Outlook'),
      );
      const outlookDraft = outlook && prompt?.startsWith('Draft');
      const linearDraft = prompt?.endsWith('Draft a Linear issue');
      const name =
        outlookDraft || linearDraft
          ? 'supahelp-chat'
          : outlook
            ? 'outlook'
            : custom
              ? 'custom_api'
              : zendesk
                ? 'supahelp-chat'
                : 'linear';
      await agent.connect(
        new StreamableHTTPClientTransport(
          new URL(overrides.get(`mcp_servers.${name}.url`)),
          {
            requestInit: {
              headers: {
                Authorization: `Bearer ${process.env[`SUPAHELP_${name.toUpperCase()}_TOKEN`]}`,
              },
            },
          },
        ),
      );
      await agent.listTools();
      if (linearDraft) {
        const saved = await agent.callTool({
          name: 'save_connector_draft',
          arguments: {
            connection: 'linear',
            operation: 'save_issue',
            parameters: {
              team: 'SUP',
              title: 'Investigate checkout',
              description:
                'Expected: order completes.\nObserved: checkout failed.',
              priority: 3,
            },
            version: 0,
          },
        });
        send({
          method: 'item/agentMessage/delta',
          params: { threadId: 'fixture-thread', delta: saved.content[0].text },
        });
        send({
          method: 'turn/completed',
          params: {
            threadId: 'fixture-thread',
            turn: { id: 'fixture-turn', status: 'completed' },
          },
        });
        return;
      }
      if (outlook) {
        const parameters = {
          mailbox: 'support@example.test',
          to: ['customer@example.test'],
          cc: ['colleague@example.test'],
          subject: 'Checkout update',
          body: 'Hello,\nWe are investigating checkout.',
        };
        const sent = await agent.callTool(
          outlookDraft
            ? {
                name: 'save_connector_draft',
                arguments: {
                  connection: 'outlook',
                  operation: 'send_mail',
                  parameters,
                  version: 0,
                },
              }
            : { name: 'send_mail', arguments: parameters },
          undefined,
          { timeout: 120000 },
        );
        send({
          method: 'item/agentMessage/delta',
          params: { threadId: 'fixture-thread', delta: sent.content[0].text },
        });
        send({
          method: 'turn/completed',
          params: {
            threadId: 'fixture-thread',
            turn: { id: 'fixture-turn', status: 'completed' },
          },
        });
        return;
      }
      if (!zendesk)
        await agent.callTool(
          custom
            ? { name: 'read_record', arguments: { id: 'customer-1' } }
            : { name: 'get_issue', arguments: { id: 'SUP-1' } },
        );
      if (zendesk && !clarify) {
        const read = new Client({
          name: 'zendesk-evidence-fixture',
          version: '1',
        });
        try {
          await read.connect(
            new StreamableHTTPClientTransport(
              new URL(overrides.get('mcp_servers.zendesk.url')),
              {
                requestInit: {
                  headers: {
                    Authorization: `Bearer ${process.env.SUPAHELP_ZENDESK_TOKEN}`,
                  },
                },
              },
            ),
          );
          await read.callTool({
            name: 'get_ticket',
            arguments: { ticket_id: 123 },
          });
        } finally {
          await read.close();
        }
      }
      const written = await agent.callTool(
        custom
          ? {
              name: 'change_record',
              arguments: { id: 'customer-1', status: 'investigating' },
            }
          : zendesk
            ? clarify
              ? {
                  name: 'ask_chat_choice',
                  arguments: {
                    question: 'Which draft should I create?',
                    options: [
                      {
                        label: 'Customer reply',
                        detail: 'Draft a public update for Zendesk ticket 123.',
                      },
                      {
                        label: 'Resolution draft',
                        detail: 'Record what fixed the case.',
                      },
                    ],
                  },
                }
              : {
                  name: 'save_zendesk_reply',
                  arguments: {
                    ticket_id: 123,
                    body: 'We are investigating checkout.',
                    version: 0,
                  },
                }
            : {
                name: 'create_issue',
                arguments: { title: 'Investigate checkout' },
              },
        undefined,
        { timeout: 120000 },
      );
      send({
        method: 'item/agentMessage/delta',
        params: {
          threadId: 'fixture-thread',
          delta: written.isError
            ? 'Linear did not complete the change.'
            : custom
              ? 'The custom API accepted the requested status.'
              : zendesk
                ? clarify
                  ? ''
                  : 'Saved the customer reply draft.'
                : 'Linear created the issue: Investigate checkout.',
        },
      });
      send({
        method: 'turn/completed',
        params: {
          threadId: 'fixture-thread',
          turn: { id: 'fixture-turn', status: 'completed' },
        },
      });
    } finally {
      await agent.close();
    }
  }
});
