import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Inclusive line range (1-based) of a change in a file. */
export interface LineRange {
  start: number;
  end: number;
}

const DIFF_ARGS = [
  '-c',
  'core.quotepath=off',
  'diff',
  '--unified=0',
  '--no-color',
  '--no-ext-diff',
  '--relative',
  '--no-renames',
];

/** When running from a subdirectory, git status paths are relative to the repo root. */
async function getPathPrefix(rootDir: string): Promise<string> {
  try {
    // `--show-prefix` is resolved by git itself, so a symlinked rootDir cannot skew it.
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-prefix'], { cwd: rootDir });
    return stdout.replace(/\r?\n$/, '').replace(/\/$/, '');
  } catch {
    /* Not a git repo */
    return '';
  }
}

function normalizeChangedPath(raw: string): string | null {
  let path = raw.trim();
  if (path.startsWith('"') && path.endsWith('"')) {
    try {
      path = JSON.parse(path) as string;
    } catch {
      path = path.slice(1, -1);
    }
  }
  if (path === '/dev/null') return null;
  if (path.startsWith('b/')) path = path.slice(2);
  return path.replaceAll('\\', '/') || null;
}

function addChangedRange(map: Map<string, LineRange[]>, file: string, range: LineRange): void {
  const ranges = map.get(file);
  if (ranges) ranges.push(range);
  else map.set(file, [range]);
}

function normalizeChangedRanges(map: Map<string, LineRange[]>): Map<string, LineRange[]> {
  for (const [file, ranges] of map) {
    ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    const merged: LineRange[] = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
      else merged.push({ ...range });
    }
    map.set(file, merged);
  }
  return map;
}

/** Parses `@@ -a,b +c,d @@` hunks from a `git diff --unified=0` output. */
function parseDiffRanges(stdout: string, map: Map<string, LineRange[]>): void {
  let currentFile: string | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      currentFile = null;
      continue;
    }
    if (line.startsWith('+++ ')) {
      currentFile = normalizeChangedPath(line.slice(4));
      continue;
    }
    if (!currentFile) continue;
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    // `+c,0` is a pure deletion: there are no current-file lines to guard.
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) || start < 1 || count < 1) continue;
    addChangedRange(map, currentFile, { start, end: start + count - 1 });
  }
}

/** Lists untracked files, which have no diff hunks but are wholly in scope. */
async function getUntrackedFiles(rootDir: string, prefix: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: rootDir });
  const files: string[] = [];
  const entries = stdout.split('\0');
  let i = 0;
  while (i < entries.length) {
    const entry = entries[i] ?? '';
    i += 1;
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    let file = entry.slice(3);
    if (/[RC]/.test(status)) {
      // Skip the original-path entry that follows for renames/copies.
      i += 1;
    }
    if (!status.includes('?') || !file) continue;
    file = file.replaceAll('\\', '/');
    if (prefix) {
      const p = prefix + '/';
      if (file.startsWith(p)) file = file.slice(p.length);
    }
    if (file) files.push(file);
  }
  return files;
}

async function assertMergeBase(rootDir: string, baseRef: string): Promise<void> {
  if (baseRef === 'HEAD') return;
  try {
    await execFileAsync('git', ['merge-base', baseRef, 'HEAD'], { cwd: rootDir });
  } catch {
    throw new Error(`unshit guard: unable to compute merge base for base ref "${baseRef}" (shallow checkout?). Re-run with fetch-depth: 0.`);
  }
}

function gitFailure(what: string, err: unknown): Error {
  const stderr = (err as { stderr?: string }).stderr?.trim();
  const detail = stderr || (err instanceof Error ? err.message : String(err));
  return new Error(`unshit guard: ${what}: ${detail}`);
}

/** An empty change set must mean "nothing changed", never "git could not tell". */
async function assertWorkTree(rootDir: string): Promise<void> {
  const info = await stat(rootDir).catch(() => null);
  if (!info?.isDirectory()) {
    throw new Error(`unshit guard: target "${rootDir}" is not a directory`);
  }
  let inside: string;
  try {
    ({ stdout: inside } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: rootDir }));
  } catch (err) {
    throw gitFailure(`unable to list changed files in "${rootDir}"`, err);
  }
  if (inside.trim() !== 'true') {
    throw new Error(`unshit guard: target "${rootDir}" is not inside a git work tree`);
  }
}

async function hasHeadCommit(rootDir: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: rootDir });
    return true;
  } catch {
    return false;
  }
}

/**
 * Lists relative paths changed vs `baseRef` plus uncommitted working-tree changes.
 * Throws when git cannot produce that list.
 */
export async function getChangedFiles(rootDir: string, baseRef = 'HEAD'): Promise<Set<string>> {
  const changed = new Set<string>();
  const maxBuffer = 32 * 1024 * 1024;

  await assertWorkTree(rootDir);
  await assertMergeBase(rootDir, baseRef);

  // A fresh repo has no HEAD to diff against; `git status` below still lists everything.
  if (baseRef !== 'HEAD' || (await hasHeadCommit(rootDir))) {
    try {
      // -z keeps non-ASCII and whitespace-bearing names verbatim instead of quoting them.
      const { stdout } = await execFileAsync('git', ['diff', '--relative', '--name-only', '-z', `${baseRef}...HEAD`], { cwd: rootDir, maxBuffer });
      for (const file of stdout.split('\0')) {
        if (file) changed.add(file.replaceAll('\\', '/'));
      }
    } catch (err) {
      throw gitFailure(`git diff against "${baseRef}" failed`, err);
    }
  }

  const prefix = await getPathPrefix(rootDir);
  let status: string;
  try {
    ({ stdout: status } = await execFileAsync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: rootDir, maxBuffer }));
  } catch (err) {
    throw gitFailure('git status failed', err);
  }
  const entries = status.split('\0');
  let i = 0;
  while (i < entries.length) {
    const entry = entries[i] ?? '';
    i += 1;
    if (!entry || entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const file = entry.slice(3);
    if (/[RC]/.test(code)) {
      // Skip the original-path entry that follows for renames/copies.
      i += 1;
    }
    if (!file) continue;
    if (code.includes('D')) continue;
    let relFile = file.replaceAll('\\', '/');
    if (prefix) {
      const p = prefix + '/';
      if (relFile.startsWith(p)) relFile = relFile.slice(p.length);
    }
    changed.add(relFile);
  }
  return changed;
}

/**
 * Lists changed line ranges relative to `baseRef...HEAD` plus the working tree.
 * Untracked files are treated as wholly changed.
 */
export async function getChangedLineRanges(rootDir: string, baseRef = 'HEAD'): Promise<Map<string, LineRange[]>> {
  const ranges = new Map<string, LineRange[]>();
  await assertMergeBase(rootDir, baseRef);

  const targets: string[] = [];
  if (baseRef !== 'HEAD') targets.push(`${baseRef}...HEAD`);
  targets.push('HEAD');

  for (const target of targets) {
    try {
      const { stdout } = await execFileAsync('git', [...DIFF_ARGS, target, '--'], { cwd: rootDir, maxBuffer: 32 * 1024 * 1024 });
      parseDiffRanges(stdout, ranges);
    } catch {
      /* Not a git repo, unborn HEAD, or an unavailable base ref. */
    }
  }

  const prefix = await getPathPrefix(rootDir);
  try {
    for (const file of await getUntrackedFiles(rootDir, prefix)) {
      addChangedRange(ranges, file, { start: 1, end: Number.MAX_SAFE_INTEGER });
    }
  } catch {
    /* Not a git repo */
  }

  return normalizeChangedRanges(ranges);
}
