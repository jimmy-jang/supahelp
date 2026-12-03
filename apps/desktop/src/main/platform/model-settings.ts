import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ModelSelection, ProviderId } from '../../contracts/chat';

export type ModelPreferences = {
  defaults: Partial<Record<ProviderId, ModelSelection>>;
  codexExecutable?: string;
};

export function isProvider(value: unknown): value is ProviderId {
  return value === 'claude' || value === 'chatgpt';
}

export function isModelSelection(value: unknown): value is ModelSelection {
  if (!value || typeof value !== 'object') return false;
  const selection = value as ModelSelection;
  return (
    isProvider(selection.provider) &&
    typeof selection.model === 'string' &&
    /^[a-zA-Z0-9._-]{1,120}$/.test(selection.model)
  );
}

export async function readModelPreferences(
  file: string,
): Promise<ModelPreferences> {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'));
    const defaults: ModelPreferences['defaults'] = {};
    const legacy = value.selected;
    if (isModelSelection(legacy) && legacy.model !== 'default')
      defaults[legacy.provider] = legacy;
    for (const provider of ['claude', 'chatgpt'] as const) {
      const selection = value.defaults?.[provider];
      if (
        isModelSelection(selection) &&
        selection.provider === provider &&
        selection.model !== 'default'
      )
        defaults[provider] = selection;
    }
    return {
      defaults,
      ...(typeof value.codexExecutable === 'string'
        ? { codexExecutable: value.codexExecutable }
        : {}),
    };
  } catch {
    return { defaults: {} };
  }
}

export async function writeModelPreferences(
  file: string,
  value: ModelPreferences,
) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}
