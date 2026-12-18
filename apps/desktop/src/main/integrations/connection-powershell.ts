import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { ProviderError } from './connection-oauth.ts';

const exec = promisify(execFile);

const scripts = {
  version: '$PSVersionTable.PSVersion.ToString()',
  get_service_status: `
    $inputData = ConvertFrom-Json $env:SUPAHELP_DIAGNOSTIC_INPUT
    Get-Service -Name $inputData.service | ForEach-Object {
      @{ service = $_.Name; status = $_.Status.ToString() }
    } | ConvertTo-Json -Compress`,
  search_events: `
    $inputData = ConvertFrom-Json $env:SUPAHELP_DIAGNOSTIC_INPUT
    $filter = @{ LogName = 'Application'; Level = @(1, 2, 3); StartTime = (Get-Date).AddHours(-$inputData.hours) }
    if ($null -ne $inputData.eventId) { $filter.Id = [int]$inputData.eventId }
    try {
      Get-WinEvent -FilterHashtable $filter -MaxEvents 51 -ErrorAction Stop | ForEach-Object {
        @{ eventId = $_.Id; time = $_.TimeCreated.ToUniversalTime().ToString('o'); level = $_.Level }
      } | ConvertTo-Json -Compress
    } catch {
      if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound,*') { throw }
    }`,
};
type Operation = keyof typeof scripts;
type Run = (
  operation: Operation,
  input: object,
  signal: AbortSignal,
) => Promise<string>;
const runPowerShell: Run = async (operation, input, signal) => {
  const root = process.env.SystemRoot;
  if (process.platform !== 'win32' || !root || !/^[a-z]:\\/i.test(root))
    throw new ProviderError('Windows PowerShell is available on Windows only.');
  const executable = win32.join(
    root,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const system32 = win32.join(root, 'System32');
  const script = `$ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    ${scripts[operation]}`;
  const { stdout } = await exec(
    executable,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    {
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 32768,
      signal,
      cwd: system32,
      env: {
        SystemRoot: root,
        Path: system32,
        PSModulePath: win32.join(
          system32,
          'WindowsPowerShell',
          'v1.0',
          'Modules',
        ),
        SUPAHELP_DIAGNOSTIC_INPUT: JSON.stringify(input),
      },
    },
  );
  return stdout.trim();
};

export function diagnosticInput(name: string, input: Record<string, unknown>) {
  if (
    name === 'get_service_status' &&
    typeof input.service === 'string' &&
    /^[a-z0-9_. $-]{1,128}$/i.test(input.service) &&
    input.service.trim()
  )
    return { service: input.service };
  if (name === 'search_events') {
    const { hours, eventId } = input;
    if (
      typeof hours === 'number' &&
      Number.isInteger(hours) &&
      hours >= 1 &&
      hours <= 48 &&
      (eventId === undefined ||
        (typeof eventId === 'number' &&
          Number.isInteger(eventId) &&
          eventId >= 0 &&
          eventId <= 65535))
    )
      return { hours, eventId };
  }
  throw new ProviderError('Invalid PowerShell diagnostic inputs.');
}

export class PowerShellConnection {
  private lifetime = new AbortController();
  private values: Record<string, string>;
  private run: Run;

  constructor(values: Record<string, string>, run = runPowerShell) {
    this.values = values;
    this.run = run;
  }

  private async execute(
    operation: Operation,
    input: object,
    signal?: AbortSignal,
  ) {
    const combined = signal
      ? AbortSignal.any([signal, this.lifetime.signal])
      : this.lifetime.signal;
    try {
      combined.throwIfAborted();
      const output = await this.run(operation, input, combined);
      combined.throwIfAborted();
      return output;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(
        operation === 'version'
          ? 'Windows PowerShell could not start on this device.'
          : 'Windows PowerShell could not complete the diagnostic. Check permissions and try a narrower search.',
      );
    }
  }

  async connect() {
    const version = await this.execute('version', {});
    if (!/^\d+(\.\d+){1,3}$/.test(version))
      throw new ProviderError('Could not identify Windows PowerShell.');
    return `Windows PowerShell ${version}`;
  }

  async listTools(): Promise<Tool[]> {
    const tools: Tool[] = [];
    if (this.values.services === 'Enabled')
      tools.push({
        name: 'get_service_status',
        description: 'Get the status of a named Windows service.',
        inputSchema: {
          type: 'object',
          properties: { service: { type: 'string', maxLength: 128 } },
          required: ['service'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
      });
    if (this.values.events === 'Enabled')
      tools.push({
        name: 'search_events',
        description:
          'Find warning and error events in the local Windows Application log. Returns event metadata.',
        inputSchema: {
          type: 'object',
          properties: {
            hours: { type: 'integer', minimum: 1, maximum: 48 },
            eventId: { type: 'integer', minimum: 0, maximum: 65535 },
          },
          required: ['hours'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
      });
    return tools;
  }

  async callTool(
    name: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    if (
      (name !== 'search_events' && name !== 'get_service_status') ||
      !(await this.listTools()).some((tool) => tool.name === name)
    )
      throw new ProviderError('This Windows diagnostic is disabled.');
    const output = await this.execute(
      name,
      diagnosticInput(name, input),
      signal,
    );
    const parsed = output ? JSON.parse(output) : [];
    const records = Array.isArray(parsed) ? parsed : [parsed];
    const rows = records
      .slice(0, 50)
      .map((row) =>
        name === 'search_events'
          ? { eventId: row.eventId, level: row.level, time: row.time }
          : { service: row.service, status: row.status },
      );
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({
            source:
              name === 'search_events'
                ? 'Windows Application log'
                : 'Windows services',
            retrievedAt: new Date().toISOString(),
            rows,
            truncated: records.length > 50,
          }),
        },
      ],
    };
  }

  finish() {}
  async close() {
    this.lifetime.abort();
  }
}
