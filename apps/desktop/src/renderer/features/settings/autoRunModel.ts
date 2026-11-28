import {
  sourceKey,
  type AutoRunApi,
  type AutoRunSettings,
  type AutoRunSource,
  type SourceOption,
} from '../../../contracts/auto-run.ts';

// Pure helpers for Settings → Auto run and its Add source dialog.

// checkedAutoRunSettings refuses more.
export const MAX_SOURCES = 20;

// Slack names are stored without '#'. Without the channel scopes the name is
// the ID, shown as it is.
export const sourceName = (source: AutoRunSource) =>
  source.kind === 'slack-channel' && source.name !== source.id
    ? `#${source.name}`
    : source.name;

export const sourceRows = (
  options: SourceOption[],
  settings: AutoRunSettings,
) => {
  const saved = new Set(settings.sources.map(sourceKey));
  return options.map(({ source, detail, added }) => {
    const key = sourceKey(source);
    return {
      key,
      source,
      name: sourceName(source),
      detail,
      added: added || saved.has(key),
    };
  });
};

// Listing codes that need their own words and, for a reconnect, a link.
export const OPTION_ERRORS: Record<string, string> = {
  'zendesk-reconnect': 'Reconnect Zendesk to list views.',
  'zendesk-views-forbidden':
    'The Zendesk role on this connection cannot list views. A Zendesk admin can grant access to views.',
};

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
