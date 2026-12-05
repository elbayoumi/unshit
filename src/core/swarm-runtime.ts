import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Finding } from '../contracts.js';
import type { ScanResult } from './scanner.js';

const execFileAsync = promisify(execFile);

export function runWithInput(
  file: string,
  args: string[],
  cwd: string,
  input: string,
  timeout = 120_000,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd });
    let stdout = '';
    let stderr = '';
    child.stdin.write(input);
    child.stdin.end();
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('timeout'));
    }, timeout);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(Object.assign(new Error(stderr || `exit ${code}`), { code, stdout, stderr }));
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

export interface SwarmWorkerResult {
  index: number;
  relPath: string;
  worktree: string;
  status: 'ok' | 'failed';
  ok: boolean;
  reason?: string;
  patchHash?: string;
  diffLines?: number;
  changedFiles?: string[];
}

export interface SwarmFixSummary {
  runId: string;
  baseSha: string;
  workers: SwarmWorkerResult[];
  applied: string[];
  appliedCount: number;
  dryRun: boolean;
  journalPath: string;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function countLines(text: string): number {
  if (text === '') return 0;
  return text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
}

export async function git(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync('git', args, {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  return { stdout: stdout ?? '', stderr: stderr ?? '' };
}

export async function runVerify(cwd: string, verifyCommand?: string, allowVerify: boolean = false): Promise<boolean> {
  if (!verifyCommand) return true;
  if (allowVerify !== true) return false; // default deny
  try {
    await execFileAsync('sh', ['-c', verifyCommand], { cwd, timeout: 120_000 });
    return true;
  } catch {
    return false;
  }
}

async function symlinkNodeModules(rootDir: string, wtPath: string): Promise<void> {
  const src = join(rootDir, 'node_modules');
  const dest = join(wtPath, 'node_modules');
  try {
    await access(src);
  } catch {
    return;
  }
  try {
    await access(dest);
    return;
  } catch {
    /* not present */
  }
  try {
    await symlink(src, dest, 'dir');
  } catch {
    /* ignore */
  }
}

/**
 * Where agent worktrees live: a per-user cache directory keyed by the project path. Outside the
 * project, so an agent cannot reach your files by walking up or trimming its own directory. It is
 * not a sandbox: the worktree's `.git` file still names the repository.
 */
export function worktreeRoot(rootDir: string): string {
  const cache = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return join(cache, 'unshit', 'wt', sha256(resolve(rootDir)).slice(0, 16));
}

/** Current location first, then `.unshit/wt`, where releases up to 0.10.2 put them. */
function worktreeDirs(rootDir: string): string[] {
  return [worktreeRoot(rootDir), join(rootDir, '.unshit', 'wt')];
}

/** Create a clean detached worktree at `wtPath`, with node_modules linked when available. */
export async function createWorktree(rootDir: string, wtPath: string, baseSha: string): Promise<void> {
  await rm(wtPath, { recursive: true, force: true }).catch(() => {});
  await git(['worktree', 'remove', '--force', wtPath], rootDir).catch(() => {});
  await mkdir(dirname(wtPath), { recursive: true, mode: 0o700 });
  await git(['worktree', 'add', '--detach', wtPath, baseSha], rootDir);
  await symlinkNodeModules(rootDir, wtPath);
}

/** Agent CLIs read a piped stdin to EOF before working; leaving it open makes them wait until the timeout. */
async function runWithClosedStdin(command: string, args: string[], cwd: string): Promise<void> {
  // opencode takes its project directory from PWD, not from the process cwd; an inherited PWD
  // would send its edits to the user's own tree instead of the worktree.
  const running = execFileAsync(command, args, { cwd, env: { ...process.env, PWD: cwd }, timeout: 180_000 });
  running.child.stdin?.end();
  await running;
}

/** Content hash of every path git reports as changed or untracked, outside `.unshit/`. */
export async function snapshotTree(rootDir: string): Promise<Map<string, string>> {
  const { stdout: top } = await git(['rev-parse', '--show-toplevel'], rootDir);
  const { stdout } = await git(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'], rootDir);
  const entries = new Map<string, string>();
  for (const record of stdout.split('\0')) {
    const path = record.slice(3);
    if (!path || path.split('/').includes('.unshit')) continue;
    const content = await readFile(join(top.trim(), path)).catch(() => null);
    entries.set(path, `${record.slice(0, 2)}:${content ? createHash('sha256').update(content).digest('hex') : 'gone'}`);
  }
  return entries;
}

/**
 * Paths that changed in the user's tree since `before`. The agent runs with auto-approval and is
 * not sandboxed: it can leave its worktree through an absolute path.
 */
export async function changedSince(rootDir: string, before: Map<string, string>): Promise<string[]> {
  const after = await snapshotTree(rootDir);
  return [...new Set([...before.keys(), ...after.keys()])].filter((p) => before.get(p) !== after.get(p)).sort();
}

export function escapedMessage(paths: string[]): string {
  return `Files in your tree changed while the AI agent was running: ${paths.join(', ')}. Nothing more was landed. The agent may have edited outside its worktree; review these files with git diff and git status.`;
}

export async function runAiRunner(
  config: ScanResult['config'],
  cwd: string,
  relPath: string,
  findings: Finding[],
): Promise<boolean> {
  const summary = findings
    .slice(0, 12)
    .map((f) => `- [${f.ruleId}] line ${f.span.line}: ${f.message}`)
    .join('\n');
  const prompt = [
    `Fix ONLY the following unshit findings in ${relPath}. Keep behavior identical and do not add 'any', '@ts-ignore', or inline i18n ternaries.`,
    summary,
  ].join('\n');

  try {
    if (config.aiRunner === 'claude') {
      await runWithClosedStdin('claude', ['-p', prompt, '--allowedTools', 'Edit', 'Read'], cwd);
    } else {
      const args = ['run', '--dir', cwd];
      if (config.aiModel) args.push('-m', config.aiModel);
      args.push('--auto', prompt);
      await runWithClosedStdin('opencode', args, cwd);
    }
    return true;
  } catch {
    return false;
  }
}

/** Remove every agent worktree of this project and return how many there were. */
export async function cleanupWorktrees(rootDir: string): Promise<number> {
  let removed = 0;
  for (const wtDir of worktreeDirs(rootDir)) {
    const entries = await readdir(wtDir).catch(() => [] as string[]);
    for (const name of entries) {
      const p = join(wtDir, name);
      await git(['worktree', 'remove', '--force', p], rootDir).catch(() => {});
      await rm(p, { recursive: true, force: true }).catch(() => {});
      removed += 1;
    }
    await rm(wtDir, { recursive: true, force: true }).catch(() => {});
  }
  await git(['worktree', 'prune'], rootDir).catch(() => {});
  return removed;
}

export async function fillPatchHash(
  result: SwarmWorkerResult,
  wtPath: string,
  resetLinesOnError: boolean,
): Promise<void> {
  if (result.patchHash) return;
  try {
    const { stdout } = await git(['diff'], wtPath);
    result.patchHash = sha256(stdout);
    result.diffLines = countLines(stdout);
  } catch {
    result.patchHash = sha256('');
    if (resetLinesOnError) result.diffLines = 0;
  }
}

export async function abortSwarmFix(rootDir: string): Promise<number> {
  const removed = await cleanupWorktrees(rootDir);
  await rm(join(rootDir, '.unshit', LOCK_FILE), { force: true }).catch(() => {});
  await rm(join(rootDir, '.unshit', EVICT_DIR), { recursive: true, force: true }).catch(() => {});
  return removed;
}

const LOCK_FILE = 'lock';
const EVICT_DIR = 'lock.evict';

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Takes the single-writer lock `.unshit/lock`. A lock left by a process that no longer exists
 * (killed mid-run) is cleared; a lock held by a live process refuses the run and says how to recover.
 */
async function createLock(lockPath: string): Promise<boolean> {
  try {
    await writeFile(lockPath, `${process.pid}\n`, { flag: 'wx' });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
    return false;
  }
}

async function lockHolder(lockPath: string): Promise<number | undefined> {
  const pid = Number.parseInt(await readFile(lockPath, 'utf8').catch(() => ''), 10);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

/**
 * Replace a lock whose process is gone. Only the run that creates the eviction directory may
 * remove it, and it re-reads the lock there, so a second run cannot delete the first one's new lock.
 */
async function replaceStaleLock(unshitDir: string, lockPath: string): Promise<boolean> {
  const evicting = join(unshitDir, EVICT_DIR);
  try {
    await mkdir(evicting);
  } catch {
    return false;
  }
  try {
    const pid = await lockHolder(lockPath);
    if (pid === undefined || processAlive(pid)) return false;
    await rm(lockPath, { force: true });
    return await createLock(lockPath);
  } finally {
    await rm(evicting, { recursive: true, force: true });
  }
}

export async function acquireFixLock(rootDir: string): Promise<void> {
  const unshitDir = join(rootDir, '.unshit');
  const lockPath = join(unshitDir, LOCK_FILE);
  await mkdir(unshitDir, { recursive: true });
  if (await createLock(lockPath)) return;
  if (await replaceStaleLock(unshitDir, lockPath)) return;
  const pid = await lockHolder(lockPath);
  throw new Error(`Swarm fix already running: lockfile exists (${pid === undefined ? 'unknown pid' : `pid ${pid}`}). If that run was killed, clean up with \`unshit fix --abort\`.`);
}

export async function releaseFixLock(rootDir: string): Promise<void> {
  await rm(join(rootDir, '.unshit', LOCK_FILE), { force: true }).catch(() => {});
}
