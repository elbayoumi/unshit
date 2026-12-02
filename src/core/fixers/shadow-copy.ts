import { constants, existsSync, readFileSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readdir, readlink, realpath, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isPathExcluded } from '../exclude.js';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

/** Version-control data and regenerated caches no fix reads. */
const NOT_COPIED = new Set(['.git', '.next', '.turbo', '.ssh', '.aws', '.gnupg']);


/** Files that hold credentials. No fix reads them, so they never leave the project. */
const SECRET_NAME = /^(\.env(\..+)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.+\.(pem|key|p12|pfx))$/i;
const ENV_TEMPLATE = /^\.env\.(example|sample|template|dist|defaults?)$/i;

export function isSecretFile(name: string): boolean {
  return SECRET_NAME.test(name) && !ENV_TEMPLATE.test(name);
}

const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024;

/** Largest copy a preview may make; `UNSHIT_PREVIEW_MAX_BYTES` overrides it. */
function maxBytes(): number {
  const value = Number(process.env.UNSHIT_PREVIEW_MAX_BYTES);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_BYTES;
}

/** The preview would copy more than the budget allows; it stops rather than fill the disk or cut the copy short. */
export class ShadowCopyTooLargeError extends Error {
  constructor(limit: number) {
    super(
      `fix preview needs a copy of the project larger than ${Math.round(limit / 1024 / 1024)} MB. ` +
        'Nothing was changed. Exclude build output or large data with `exclude` in the config, ' +
        'or raise the limit with UNSHIT_PREVIEW_MAX_BYTES.',
    );
    this.name = 'ShadowCopyTooLargeError';
  }
}

function isWorkspaceRoot(dir: string): boolean {
  if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return true;
  try {
    return Boolean(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).workspaces);
  } catch {
    return false;
  }
}

/**
 * The directory to copy: the enclosing workspace inside the same repository, so
 * that inherited configs still resolve, else the scanned directory itself.
 */
function copyBase(rootDir: string): string {
  let workspace: string | null = null;
  for (let dir = rootDir; ; dir = dirname(dir)) {
    if (!workspace && isWorkspaceRoot(dir)) workspace = dir;
    if (existsSync(join(dir, '.git'))) return workspace ?? rootDir;
    if (dirname(dir) === dir) return rootDir;
  }
}

/** `path` relative to `base` when it is project source: inside `base`, not installed. */
function sourcePath(base: string, path: string): string | null {
  const rel = relative(base, path);
  if (isAbsolute(rel)) return null;
  const parts = rel.split(sep);
  return parts[0] === '..' || parts.includes('node_modules') ? null : rel;
}

/**
 * Rebuilds a `node_modules` directory out of links. A linked workspace package
 * has to lead to its copy, or imports of it would resolve into the original and
 * the copied files would look unused; everything else links to the installed one.
 */
async function mirrorInstalled(source: string, target: string, base: string, shadowBase: string): Promise<void> {
  await mkdir(target, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory() && entry.name.startsWith('@')) {
      await mirrorInstalled(from, to, base, shadowBase);
      continue;
    }
    let destination = from;
    let isDirectory = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        const real = await realpath(from);
        const local = sourcePath(base, real);
        destination = local === null ? real : join(shadowBase, local);
        isDirectory = (await stat(real)).isDirectory();
      } catch {
        continue; // A dangling link resolves to nothing in the original either.
      }
    }
    // Windows links directories as junctions without privileges, but not files.
    await symlink(destination, to, isDirectory ? 'junction' : 'file').catch((err) => {
      if (isDirectory) throw err;
    });
  }
}

/**
 * `cp` keeps link text verbatim, so an absolute link into the project would
 * still lead to the original: point its copy at the copied file instead.
 */
async function relinkAbsolute(source: string, copy: string, base: string, shadowBase: string): Promise<void> {
  if (!isAbsolute(await readlink(source))) return;
  let local: string | null;
  let isDirectory: boolean;
  try {
    const real = await realpath(source);
    local = sourcePath(base, real);
    isDirectory = (await stat(real)).isDirectory();
  } catch {
    return; // A dangling link resolves to nothing in the original either.
  }
  if (local === null) return;
  await rm(copy, { force: true });
  await symlink(join(shadowBase, local), copy, isDirectory ? 'junction' : 'file');
}

/**
 * Runs `fn` on a throwaway copy of the project. Installed dependencies are
 * linked rather than copied, and no fix writes inside them.
 */
export async function withShadowCopy<T>(
  rootDir: string,
  fn: (shadowRoot: string) => Promise<T>,
  exclude: string[] = [],
): Promise<T> {
  const root = await realpath(rootDir);
  const base = copyBase(root);
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'unshit-preview-')));
  try {
    const target = join(temp, basename(base));
    const installed: string[] = [];
    const links: string[] = [];
    const limit = maxBytes();
    let copied = 0;
    await cp(base, target, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
      filter: async (source) => {
        if (source === base) return true;
        const name = basename(source);
        if (name === 'node_modules') {
          installed.push(source);
          return false;
        }
        if (NOT_COPIED.has(name)) return false;
        // The scan never reads excluded paths, so neither the copy nor its budget needs them.
        const underRoot = relative(root, source);
        if (!underRoot.startsWith('..') && isPathExcluded(underRoot, exclude)) return false;
        const stats = await lstat(source);
        if (stats.isFile()) {
          if (isSecretFile(name)) return false;
          copied += stats.size;
          if (copied > limit) throw new ShadowCopyTooLargeError(limit);
        }
        if (stats.isSymbolicLink()) links.push(source);
        return stats.isFile() || stats.isDirectory() || stats.isSymbolicLink();
      },
    });
    for (const source of links) await relinkAbsolute(source, join(target, relative(base, source)), base, target);
    for (const source of installed) {
      const copy = join(target, relative(base, source));
      if ((await lstat(source)).isDirectory()) await mirrorInstalled(source, copy, base, target);
      else await symlink(source, copy, 'junction');
    }
    return await fn(join(target, relative(base, root)));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
