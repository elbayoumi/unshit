import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

/** Resolves the nearest existing ancestor of `p` to a real path, appending any missing tail segments. */
function realPathOfExistingAncestor(p: string): string {
  let current = resolve(p);
  const missing: string[] = [];
  while (true) {
    try {
      const real = realpathSync(current);
      return resolve(real, ...missing.reverse());
    } catch (err) {
      // A symlink that cannot be resolved (dangling, or pointing at a missing
      // target) must be rejected instead of being treated as a plain missing file.
      try {
        const stat = lstatSync(current);
        if (stat.isSymbolicLink()) throw new Error(`UNRESOLVED_SYMLINK:${p}`);
      } catch (inner) {
        if (inner instanceof Error && inner.message.startsWith('UNRESOLVED_SYMLINK:')) throw inner;
      }
      const parent = dirname(current);
      if (parent === current) throw err instanceof Error ? err : new Error(String(err));
      missing.push(basename(current));
      current = parent;
    }
  }
}

export type SafeRelativePathResult = { path: string } | { error: string };

/**
 * Resolves a tool-supplied path to a root-relative POSIX path, rejecting anything
 * that escapes `rootDir` via absolute paths, `..` segments, or symlinks (file or
 * any parent directory) resolving outside the real root. New not-yet-existing
 * files are allowed as long as their nearest existing ancestor stays inside.
 */
export function safeRelativePathSync(rootDir: string, raw: string): SafeRelativePathResult {
  if (typeof raw !== 'string' || raw.trim() === '') return { error: 'Invalid path.' };
  if (raw.includes('\0')) return { error: `Invalid path: ${raw}.` };

  const normalizedInput = raw.replaceAll('\\', '/');
  if (normalizedInput.split('/').some((segment) => segment === '..')) {
    return { error: `Path escapes root: ${raw}.` };
  }

  let rootReal: string;
  try {
    rootReal = realpathSync(rootDir);
  } catch {
    return { error: `Root not found: ${rootDir}.` };
  }

  const candidateAbs = isAbsolute(normalizedInput)
    ? resolve(normalizedInput)
    : resolve(rootDir, normalizedInput);

  let candidateReal: string;
  try {
    candidateReal = realPathOfExistingAncestor(candidateAbs);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('UNRESOLVED_SYMLINK:')) {
      return { error: `Path outside root (unresolved symlink): ${raw}.` };
    }
    return { error: `Path not found or inaccessible: ${raw}.` };
  }

  const rel = relative(rootReal, candidateReal);
  if (rel === '') return { error: `Path resolves to root: ${raw}.` };
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { error: `Path outside root: ${raw}.` };
  }
  return { path: rel.split(sep).join('/') };
}

/** Turns a tool-supplied path into a root-relative POSIX path for lookups. */
export function mcpRelativePath(rootDir: string, raw: string): string {
  const result = safeRelativePathSync(rootDir, raw);
  return 'path' in result ? result.path : '';
}
