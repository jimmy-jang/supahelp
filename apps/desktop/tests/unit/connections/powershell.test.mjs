import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  diagnosticInput,
  PowerShellConnection,
} from '../../../src/main/integrations/connection-powershell.ts';

test('PowerShell diagnostics accept bounded data and reject shell strings and wildcards', () => {
  assert.equal(
    diagnosticInput('get_service_status', { service: 'Spooler' }).service,
    'Spooler',
  );
  assert.throws(() =>
    diagnosticInput('get_service_status', { service: 'Spooler*' }),
  );
  assert.throws(() =>
    diagnosticInput('get_service_status', { service: 'Spooler; whoami' }),
  );
  assert.throws(() => diagnosticInput('search_events', { hours: 49 }));
  assert.throws(() => diagnosticInput('run_command', { command: 'whoami' }));
});

test('PowerShell event results omit free-form messages and honor disabled tools', async () => {
  const run = async () =>
    JSON.stringify([
      {
        eventId: 1000,
        time: '2026-12-17T12:00:00Z',
        level: 2,
        Message: 'secret=abc',
      },
    ]);
  const connection = new PowerShellConnection({ events: 'Enabled' }, run);
  const result = await connection.callTool('search_events', { hours: 24 });
  assert.match(result.content[0].text, /1000/);
  assert.doesNotMatch(result.content[0].text, /secret|Message/);
  await assert.rejects(
    connection.callTool('get_service_status', { service: 'Spooler' }),
  );
});
