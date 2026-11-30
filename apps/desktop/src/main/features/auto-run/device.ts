import type { RunDevice } from '@supahelp/contracts/auto-run';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';

// The server's rule for a run device id.
const ID = /^[a-zA-Z0-9-]{1,64}$/;

/** The name a run shows for this computer; the server refuses a blank one. */
export function deviceName(name = hostname()) {
  return (
    name
      .replace(/\.local$/, '')
      .trim()
      .slice(0, 120) || 'Computer'
  );
}

/**
 * This install's run device: a random id kept in `file`, made once. Only the
 * install a team run is on may write its run status.
 */
export async function installDevice(
  file: string,
  name = deviceName(),
): Promise<RunDevice> {
  const read = async () => {
    // Only a missing file means no id; any other error keeps the id it holds.
    const id = (
      await readFile(file, 'utf8').catch((error: { code?: string }) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      })
    ).trim();
    return ID.test(id) ? id : undefined;
  };
  let id = await read();
  if (!id) {
    id = randomUUID();
    try {
      await writeFile(file, id, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error;
      // Made meanwhile; a file holding no valid id is replaced.
      const existing = await read();
      if (existing) id = existing;
      else await writeFile(file, id, { mode: 0o600 });
    }
  }
  return { id, name };
}
