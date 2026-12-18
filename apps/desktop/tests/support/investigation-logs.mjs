// Synthetic log schema and data. Only the model adapter can be live.
export async function evaluateLogs(h, selection) {
  const queries = new Set();
  const trace = 'tr_8215';
  const original = h.connections.agents;
  const started = Date.now();
  let discovered = false,
    followed = false;
  h.connections.agents = async () => [
    {
      id: 'sumo-logic',
      name: 'sumo_logic',
      destination: 'Sumo Logic',
      binding: 'fixture',
      agent: {
        tools: [
          {
            name: 'runLogSearch',
            description:
              'Search incident logs by keyword, identifier or trace within the incident window.',
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: 'object',
              properties: { query: { type: 'string' } },
              required: ['query'],
              additionalProperties: false,
            },
          },
        ],
        async call(name, { query }) {
          if (name !== 'runLogSearch' || typeof query !== 'string')
            throw Error('Invalid search');
          queries.add(query.trim().toLowerCase());
          let rows = [];
          if (discovered && query.includes(trace)) {
            followed = true;
            rows = [
              {
                trace,
                error:
                  'Storage denied writes (403) to invoice bucket after the worker accepted the job.',
              },
            ];
          } else if (
            queries.size > 1 &&
            /org_42|invoice|csv|report|export/i.test(query)
          ) {
            discovered = true;
            rows = [{ trace, event: 'worker accepted the job for org_42' }];
          }
          return { content: [{ type: 'text', text: JSON.stringify(rows) }] };
        },
      },
    },
  ];
  try {
    const id = h.chats.send({
      text: 'Why are invoice exports failing for org_42 today? Investigate the cause.',
      options: { selection },
    });
    while (h.chats.activeReplyIndex(id) !== undefined) {
      if (Date.now() - started > 180000) {
        h.chats.stop(id);
        throw Error('Log evaluation timed out');
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    const chat = h.chats.snapshot().chats.find((c) => c.id === id);
    const assessment = chat.investigation?.assessment;
    const cited = chat.reads?.some(
      (r) => assessment?.evidence.includes(r.id) && r.summary.includes('403'),
    );
    return {
      queries: queries.size,
      followed,
      elapsedMs: Date.now() - started,
      outcome: assessment?.outcome,
      passed: !!(
        !chat.error &&
        followed &&
        cited &&
        assessment?.outcome === 'diagnosed' &&
        /403|storage|permission/i.test(assessment.finding) &&
        /403|storage|permission/i.test(chat.messages.at(-1).text)
      ),
    };
  } finally {
    h.connections.agents = original;
  }
}
