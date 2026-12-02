import {
  sourceKey,
  type AutoRunApi,
  type AutoRunSettings,
  type AutoRunSource,
  type SourceOption,
} from '../../../contracts/auto-run.ts';

// Pure helpers for Settings → Auto run and its Add source pages.

// checkedAutoRunSettings refuses more.
export const MAX_SOURCES = 20;

export type SourceKind = AutoRunSource['kind'];

// The tools Add source lists (docs/mockups/auto-run-sources-v2.html), in
// group order. `kind` marks the supported ones; the rest show "Soon".
export const SOURCE_GROUPS = [
  { id: 'helpdesk', title: 'Helpdesk' },
  { id: 'chat', title: 'Team chat' },
  { id: 'email', title: 'Email' },
  { id: 'issues', title: 'Issue tracking' },
  { id: 'crm', title: 'Customer records' },
] as const;
export type SourceTool = {
  id: string;
  abbr: string;
  name: string;
  group: (typeof SOURCE_GROUPS)[number]['id'];
  summary: string;
  kind?: SourceKind;
  unit?: string;
};
export const SOURCE_TOOLS: SourceTool[] = [
  {
    id: 'zendesk',
    abbr: 'ZD',
    name: 'Zendesk',
    group: 'helpdesk',
    summary: 'New tickets in the chosen views become cases.',
    kind: 'zendesk-view',
    unit: 'view',
  },
  {
    id: 'intercom',
    abbr: 'IC',
    name: 'Intercom',
    group: 'helpdesk',
    summary: 'New conversations in an inbox.',
  },
  {
    id: 'freshdesk',
    abbr: 'FD',
    name: 'Freshdesk',
    group: 'helpdesk',
    summary: 'New tickets in a view.',
  },
  {
    id: 'helpscout',
    abbr: 'HS',
    name: 'Help Scout',
    group: 'helpdesk',
    summary: 'New conversations in a mailbox.',
  },
  {
    id: 'slack',
    abbr: 'SL',
    name: 'Slack',
    group: 'chat',
    summary: 'New top-level messages in the chosen channels become cases.',
    kind: 'slack-channel',
    unit: 'channel',
  },
  {
    id: 'teams',
    abbr: 'MT',
    name: 'Microsoft Teams',
    group: 'chat',
    summary: 'New posts in a channel.',
  },
  {
    id: 'gmail',
    abbr: 'GM',
    name: 'Gmail',
    group: 'email',
    summary: 'New email in the chosen labels becomes cases.',
    kind: 'gmail-label',
    unit: 'label',
  },
  {
    id: 'outlook',
    abbr: 'OL',
    name: 'Outlook',
    group: 'email',
    summary: 'New email in the chosen folders becomes cases.',
    kind: 'outlook-folder',
    unit: 'folder',
  },
  {
    id: 'linear',
    abbr: 'LN',
    name: 'Linear',
    group: 'issues',
    summary: 'New issues in a team.',
  },
  {
    id: 'salesforce',
    abbr: 'SF',
    name: 'Salesforce',
    group: 'crm',
    summary: 'New cases in a queue.',
  },
];
export const toolOf = (kind: SourceKind) =>
  SOURCE_TOOLS.find((tool) => tool.kind === kind)!;

// "1 view", "3 channels".
export const units = (n: number, unit: string) =>
  `${n} ${unit}${n === 1 ? '' : 's'}`;

// The first three names, then how many more.
export const namesLine = (names: string[]) =>
  names.slice(0, 3).join(', ') +
  (names.length > 3 ? ` and ${names.length - 3} more` : '');

// Slack names are stored without '#'. Without the channel scopes the name is
// the ID, shown as it is.
export const sourceName = (source: AutoRunSource) =>
  source.kind === 'slack-channel' && source.name !== source.id
    ? `#${source.name}`
    : source.name;

// Options as rows, plus saved sources the options no longer list, so each
// saved one can always be removed. Added comes from the settings, so a Remove
// shows without listing again.
export const sourceRows = (
  options: SourceOption[],
  settings: AutoRunSettings,
  kind: SourceKind,
) => {
  const saved = new Set(settings.sources.map(sourceKey));
  const rows = options.map(({ source, detail }) => ({
    key: sourceKey(source),
    source,
    name: sourceName(source),
    detail,
    added: saved.has(sourceKey(source)),
  }));
  const listed = new Set(rows.map((row) => row.key));
  for (const source of settings.sources)
    if (source.kind === kind && !listed.has(sourceKey(source)))
      rows.push({
        key: sourceKey(source),
        source,
        name: sourceName(source),
        detail: '',
        added: true,
      });
  return rows;
};
export type SourceRow = ReturnType<typeof sourceRows>[number];

export const filterRows = (
  rows: SourceRow[],
  query: string,
  only: 'all' | 'added',
) => {
  const q = query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (only === 'all' || row.added) && row.name.toLowerCase().includes(q),
  );
};

// Listing codes that need their own words and, for a reconnect, a link.
export const OPTION_ERRORS: Record<string, string> = {
  'zendesk-reconnect': 'Reconnect Zendesk to list views.',
  'zendesk-views-forbidden':
    'The Zendesk role on this connection cannot list views. A Zendesk admin can grant access to views.',
  'zendesk-views-unavailable':
    'Zendesk views are not available yet. Supahelp is waiting for Zendesk to allow access to them. Your Zendesk connection still works in chats.',
};

// A listing error in words. A team's pages name no "you" or "your".
export const optionError = (code: string, team: boolean) => {
  const text = OPTION_ERRORS[code] ?? code;
  return team
    ? text.replace('Your Zendesk connection', 'The Zendesk connection')
    : text;
};
export const sourcesHeading = (team: boolean) =>
  team ? 'Sources' : 'Your sources';

// Main's codes as text; everything else already is text.
const SAVE_ERRORS: Record<string, string> = {
  'settings-changed':
    'These settings changed before this was saved. They have been reloaded; make the change again.',
  'duplicate-source': 'That source is already added.',
  'invalid-input': 'Auto run could not save these settings.',
};

// Sends the whole settings at the version they were loaded at.
export async function saveSettings(
  api: Pick<AutoRunApi, 'saveAutoRun'>,
  loaded: AutoRunSettings,
  change: Partial<Pick<AutoRunSettings, 'model' | 'sources'>>,
) {
  const reply = await api.saveAutoRun({ ...loaded, ...change });
  return reply.ok
    ? reply
    : { ok: false as const, error: SAVE_ERRORS[reply.error] ?? reply.error };
}
