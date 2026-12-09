import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  link,
  lstat,
  open,
  opendir,
  realpath,
  rename,
  unlink,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { FileApproval } from '../../../contracts/chat.ts';
import type { AgentTools } from '../../integrations/connector-agent.ts';

export const PROJECT_TOOL_SERVER = 'supahelp-project';

const MAX_FILE_BYTES = 256 * 1024;
const MAX_CHANGE_CHARS = 4000;
const MAX_SEARCH_ENTRIES = 4000;
const MAX_SEARCH_BYTES = 8 * 1024 * 1024;
const MAX_MATCHES = 30;

const blockedName =
  /^(?:\.git|\.ssh|\.aws|\.kube|node_modules|secrets|\.env(?:rc|\..*)?|\.npmrc|\.netrc|\.git-credentials|\.supahelp-.*\.tmp|id_(?:rsa|ed25519).*|.*\.(?:pem|key|p12|pfx)|(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?)$/i;
const allowedPart = (part: string) =>
  !!part && !/[:\\\p{Cc}]|[. ]$/u.test(part) && !blockedName.test(part);

class ProjectError extends Error {}

const schema = (properties: Tool['inputSchema']['properties']) => ({
  type: 'object' as const,
  properties,
  required: Object.keys(properties ?? {}),
  additionalProperties: false,
});
const pathField = {
  type: 'string',
  description: 'File path relative to the selected project, with / separators.',
};
const textField = { type: 'string', maxLength: MAX_CHANGE_CHARS };
const readTools: Tool[] = [
  {
    name: 'search_project',
    description:
      'Find paths and text lines matching a literal query. Omit the query to browse file and folder names.',
    inputSchema: {
      ...schema({
        query: { type: 'string', maxLength: 200 },
        directory: {
          type: 'string',
          description: 'Optional project-relative directory.',
        },
      }),
      required: [],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'read_project_file',
    description: 'Read text from a project file, up to 100 lines at a time.',
    inputSchema: {
      ...schema({
        path: pathField,
        start_line: { type: 'integer', minimum: 1 },
      }),
      required: ['path'],
    },
    annotations: { readOnlyHint: true },
  },
];
const writeTools: Tool[] = [
  {
    name: 'edit_project_file',
    description:
      'Ask the user to approve replacing one unique exact string in a project file.',
    inputSchema: schema({
      path: pathField,
      before: textField,
      after: textField,
    }),
  },
  {
    name: 'create_project_file',
    description:
      'Ask the user to approve creating a text file in an existing project directory.',
    inputSchema: schema({ path: pathField, content: textField }),
  },
];
const result = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});
const pendingWrites = new Set<string>();

function projectPath(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > 1024 ||
    !value.split('/').every(allowedPart)
  )
    throw new ProjectError(
      'Use a permitted path relative to the selected project.',
    );
  return value;
}

function changeText(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > MAX_CHANGE_CHARS ||
    value.includes('\0')
  )
    throw new ProjectError(
      'Propose a text change of up to 4,000 characters per field.',
    );
  return value;
}

async function requireCanonical(path: string) {
  if ((await realpath(path)) !== path)
    throw new ProjectError(
      'Project paths must stay inside the selected folder and cannot use symlinks.',
    );
}

const sameFile = (
  a: { dev: number; ino: number },
  b: { dev: number; ino: number },
) => a.dev === b.dev && a.ino === b.ino;

async function readText(path: string, signal: AbortSignal) {
  await requireCanonical(path);
  const entry = await lstat(path);
  if (!entry.isFile() || entry.size > MAX_FILE_BYTES)
    throw new ProjectError('Choose a regular text file up to 256 KiB.');
  const handle = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || !sameFile(entry, info))
      throw new ProjectError('The file changed. Read it again.');
    await requireCanonical(path);
    const data = Buffer.alloc(MAX_FILE_BYTES + 1);
    let size = 0;
    while (size < data.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(
        data,
        size,
        data.length - size,
        size,
      );
      if (!bytesRead) break;
      size += bytesRead;
    }
    const bytes = data.subarray(0, size);
    if (size > MAX_FILE_BYTES || bytes.includes(0))
      throw new ProjectError('Choose a text file up to 256 KiB.');
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    await requireCanonical(path);
    if (!sameFile(info, await lstat(path)))
      throw new ProjectError('The file changed. Read it again.');
    signal.throwIfAborted();
    return { text, info };
  } finally {
    await handle.close();
  }
}

async function search(
  root: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) {
  const query = args.query ?? '';
  if (typeof query !== 'string' || query.length > 200)
    throw new ProjectError('Enter a search query of up to 200 characters.');
  const needle = query.trim().toLowerCase();
  const directories = [
    args.directory === undefined ? '' : projectPath(args.directory),
  ];
  const matches: { path: string; line?: number; text?: string }[] = [];
  let entries = 0;
  let bytes = 0;
  let skippedFiles = 0;
  while (directories.length) {
    signal.throwIfAborted();
    const directory = directories.pop()!;
    const absolute = join(root, directory);
    await requireCanonical(absolute);
    for await (const entry of await opendir(absolute)) {
      signal.throwIfAborted();
      if (++entries > MAX_SEARCH_ENTRIES) return { matches, limited: true };
      if (!allowedPart(entry.name)) continue;
      const path = directory ? directory + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (needle) directories.push(path);
        else matches.push({ path: path + '/' });
      }
      if (matches.length >= MAX_MATCHES) return { matches, limited: true };
      if (!entry.isFile()) continue;
      if (path.toLowerCase().includes(needle)) matches.push({ path });
      if (needle && bytes < MAX_SEARCH_BYTES && matches.length < MAX_MATCHES) {
        let text: string;
        try {
          const file = await readText(join(root, path), signal);
          text = file.text;
          bytes += file.info.size;
        } catch {
          signal.throwIfAborted();
          skippedFiles++;
          bytes += MAX_FILE_BYTES;
          continue;
        }
        const lines = text.split('\n');
        for (const [index, line] of lines.entries()) {
          if (!line.toLowerCase().includes(needle)) continue;
          const offset = Math.max(0, line.toLowerCase().indexOf(needle) - 60);
          matches.push({
            path,
            line: index + 1,
            text: line.slice(offset, offset + 240),
          });
          if (matches.length === MAX_MATCHES) break;
        }
      }
      if (matches.length >= MAX_MATCHES) return { matches, limited: true };
    }
  }
  return { matches, limited: bytes >= MAX_SEARCH_BYTES, skippedFiles };
}

export function projectAgent(
  root: string,
  activeTurn: () => AbortSignal,
  approve?: (request: Omit<FileApproval, 'requestId'>) => Promise<boolean>,
): AgentTools {
  return {
    tools: approve ? [...readTools, ...writeTools] : readTools,
    async call(name, args, requestSignal) {
      try {
        const turn = activeTurn();
        const signal = requestSignal
          ? AbortSignal.any([turn, requestSignal])
          : turn;
        signal.throwIfAborted();
        await requireCanonical(root);
        if (name === 'search_project')
          return result(await search(root, args, signal));
        const path = projectPath(args.path);
        const target = join(root, path);
        if (name === 'read_project_file') {
          const start = args.start_line ?? 1;
          if (
            typeof start !== 'number' ||
            !Number.isSafeInteger(start) ||
            start < 1
          )
            throw new ProjectError('Choose a positive starting line.');
          const { text } = await readText(target, signal);
          const lines = text.split('\n');
          return result({
            path,
            lines: lines.slice(start - 1, start + 99).map((line, index) => ({
              line: start + index,
              text: line.slice(0, 2400),
              ...(line.length > 2400 && { truncated: true }),
            })),
            totalLines: lines.length,
          });
        }
        if (
          !approve ||
          (name !== 'edit_project_file' && name !== 'create_project_file')
        )
          throw new ProjectError('This project action is unavailable.');
        const key =
          process.platform === 'linux' ? target : target.toLowerCase();
        if (pendingWrites.has(key))
          throw new ProjectError(
            'There is already a pending change to this file.',
          );
        pendingWrites.add(key);
        try {
          const parent = dirname(target);
          await requireCanonical(parent);
          const originalParent = await lstat(parent);
          const original =
            name === 'edit_project_file'
              ? await readText(target, signal)
              : undefined;
          const before = original ? changeText(args.before) : undefined;
          const after = changeText(original ? args.after : args.content);
          let next = after;
          if (original && before !== undefined) {
            await access(target, constants.W_OK);
            const offset = before ? original.text.indexOf(before) : -1;
            if (
              offset === -1 ||
              original.text.indexOf(before, offset + 1) !== -1 ||
              before === after
            )
              throw new ProjectError(
                'Provide a unique exact string and a different replacement.',
              );
            next =
              original.text.slice(0, offset) +
              after +
              original.text.slice(offset + before.length);
            if (Buffer.byteLength(next) > MAX_FILE_BYTES)
              throw new ProjectError(
                'The result exceeds the 256 KiB text file limit.',
              );
          } else {
            const exists = await lstat(target).then(
              () => true,
              (error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT') throw error;
                return false;
              },
            );
            if (exists)
              throw new ProjectError(
                'That file already exists. Read it and propose an edit.',
              );
          }
          signal.throwIfAborted();
          if (
            !(await approve({
              tool: original ? 'Edit' : 'Write',
              path,
              before,
              after,
            }))
          )
            return result({ status: 'declined' });
          signal.throwIfAborted();
          await requireCanonical(parent);
          if (!sameFile(originalParent, await lstat(parent)))
            throw new ProjectError(
              'The project folder changed. Review a new proposal.',
            );
          const temporary = join(parent, `.supahelp-${randomUUID()}.tmp`);
          const staged = await open(temporary, 'wx', 0o600);
          try {
            let stagedInfo;
            try {
              await staged.writeFile(next);
              if (original) await staged.chmod(original.info.mode & 0o777);
              stagedInfo = await staged.stat();
            } finally {
              await staged.close();
            }
            if (original) {
              const latest = await readText(target, signal);
              if (
                !sameFile(original.info, latest.info) ||
                original.text !== latest.text ||
                original.info.mode !== latest.info.mode
              )
                throw new ProjectError(
                  'The file changed while awaiting approval. Review a new proposal.',
                );
              await access(target, constants.W_OK);
            }
            await requireCanonical(parent);
            if (
              !sameFile(originalParent, await lstat(parent)) ||
              !sameFile(stagedInfo, await lstat(temporary))
            )
              throw new ProjectError(
                'The project folder changed. Review a new proposal.',
              );
            signal.throwIfAborted();
            if (original) await rename(temporary, target);
            else await link(temporary, target);
          } finally {
            await unlink(temporary).catch(() => {});
          }
          return result({ status: original ? 'edited' : 'created', path });
        } finally {
          pendingWrites.delete(key);
        }
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text:
                error instanceof ProjectError
                  ? error.message
                  : 'The project operation could not be completed.',
            },
          ],
        };
      }
    },
  };
}
