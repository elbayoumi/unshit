import { readdir, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { FileEntry } from '../../contracts.js';

/** Why a file must keep its exports and must not be deleted, keyed by project-relative path. */
export type FixProtection = Map<string, string>;

const GENERATED_PATH_RE = /(?:^|\/)(?:__generated__|generated)\/|\.(?:generated|gen)\.[cm]?[jt]sx?$/i;
const GENERATED_HEADER_RE = /@generated|auto-?generated|automatically generated|(?:generated|created) (?:file|by|code)|do not (?:edit|modify)|don'?t (?:edit|modify)/i;
const HEADER_LINES = 10;

const DOCKER_SKIP_DIRS = new Set(['node_modules', '.git', '.unshit', 'dist', 'build', '.next', 'coverage']);
const DOCKER_MAX_DEPTH = 3;
const DOCKERFILE_NAME_RE = /^(?:Dockerfile(?:\..+)?|.+\.Dockerfile)$/;

/** A file marked as machine-written, by path or by a comment in its first lines. */
export function generatedFileReason(file: Pick<FileEntry, 'relPath' | 'content'>): string | null {
  if (GENERATED_PATH_RE.test(file.relPath)) return 'generated file (edit its source and regenerate instead)';
  const head = file.content.split('\n', HEADER_LINES).join('\n');
  if (GENERATED_HEADER_RE.test(head)) return 'generated file (edit its source and regenerate instead)';
  return null;
}

function stripQuotes(token: string): string {
  return token.replace(/^["']|["']$/g, '');
}

/** Source operands of the `COPY`/`ADD` instructions in a Dockerfile. */
export function dockerCopySources(dockerfile: string): string[] {
  const joined = dockerfile.replace(/\\\r?\n/g, ' ');
  const sources: string[] = [];
  for (const line of joined.split(/\r?\n/)) {
    const match = /^\s*(?:COPY|ADD)\s+(.*)$/i.exec(line);
    if (!match) continue;
    let rest = match[1].trim();
    if (/--from=/i.test(rest)) continue;
    rest = rest.replace(/(?:^|\s)--[\w-]+(?:=\S+)?/g, ' ').trim();
    let tokens: string[];
    if (rest.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(rest);
        tokens = Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
      } catch {
        continue;
      }
    } else {
      tokens = rest.split(/\s+/).map(stripQuotes);
    }
    sources.push(...tokens.slice(0, -1));
  }
  return sources;
}

async function findDockerfiles(root: string, dir = '', depth = 0): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(root, dir), { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (depth < DOCKER_MAX_DEPTH && !DOCKER_SKIP_DIRS.has(entry.name)) {
        found.push(...await findDockerfiles(root, rel, depth + 1));
      }
    } else if (entry.isFile() && DOCKERFILE_NAME_RE.test(entry.name)) {
      found.push(rel);
    }
  }
  return found;
}

/**
 * Files a Dockerfile copies by exact name. The build copies them elsewhere and
 * renames or imports them there, so nothing in the scan can show they are used.
 * The build context is unknown, so the Dockerfile's folder and every parent up
 * to the project root are tried. Directories, globs and `.` are ignored.
 */
async function dockerCopiedFiles(root: string, files: Pick<FileEntry, 'relPath'>[]): Promise<Map<string, string>> {
  const known = new Set(files.map((f) => f.relPath));
  const copied = new Map<string, string>();
  for (const dockerfile of await findDockerfiles(root)) {
    let text: string;
    try {
      text = await readFile(join(root, dockerfile), 'utf8');
    } catch {
      continue;
    }
    const contexts: string[] = [];
    for (let dir = posix.dirname(dockerfile); ; dir = posix.dirname(dir)) {
      contexts.push(dir === '.' ? '' : dir);
      if (dir === '.' || dir === '/') break;
    }
    for (const source of dockerCopySources(text)) {
      if (/[*?[\]${}]/.test(source) || source === '.' || source === './') continue;
      const clean = source.replace(/^\.\//, '');
      for (const context of contexts) {
        const candidate = posix.normalize(context ? `${context}/${clean}` : clean);
        if (known.has(candidate)) copied.set(candidate, `copied by ${dockerfile}, so it is used where the build puts it`);
      }
    }
  }
  return copied;
}

/** Files the deterministic fixers must leave alone: generated output and files a Dockerfile copies. */
export async function fixProtection(root: string, files: Pick<FileEntry, 'relPath' | 'content'>[]): Promise<FixProtection> {
  const protectedFiles: FixProtection = await dockerCopiedFiles(root, files);
  for (const file of files) {
    if (protectedFiles.has(file.relPath)) continue;
    const reason = generatedFileReason(file);
    if (reason) protectedFiles.set(file.relPath, reason);
  }
  return protectedFiles;
}
