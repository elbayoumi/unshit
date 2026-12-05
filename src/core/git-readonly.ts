import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';

const execFileAsync = promisify(execFile);

const GLOBAL_ARGS = [
  '--no-optional-locks',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.useBuiltinFSMonitor=false',
  '-c',
  'submodule.recurse=false',
  '-c',
  `core.hooksPath=${os.devNull}`,
  '-c',
  'log.showSignature=false',
];

function subcommandIndex(args: readonly string[]): number {
  let i = 0;
  while (i < args.length) {
    if (args[i] === '-c' || args[i] === '-C') {
      i += 2;
      continue;
    }
    if (args[i].startsWith('-')) {
      i += 1;
      continue;
    }
    return i;
  }
  return -1;
}

async function isInsideWorkTree(rootDir: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: rootDir, env });
    return stdout.trim() === 'true';
  } catch {
    return false;
  }
}

async function listRepoFilterDrivers(rootDir: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  let stdout = '';
  let status: number | undefined;
  let failed = false;
  try {
    const result = await execFileAsync(
      'git',
      ['config', '--show-scope', '--null', '--name-only', '--get-regexp', '^filter\\.'],
      { cwd: rootDir, env, maxBuffer: 32 * 1024 * 1024 },
    );
    stdout = result.stdout ?? '';
  } catch (err) {
    const e = err as { code?: unknown; status?: unknown; stdout?: string };
    status = typeof e.status === 'number' ? e.status : typeof e.code === 'number' ? e.code : undefined;
    if (status === 1) {
      stdout = e.stdout ?? '';
    } else {
      failed = true;
    }
  }
  if (failed) {
    if (await isInsideWorkTree(rootDir, env)) {
      const detail = status === undefined ? 'unknown error' : `exit code ${status}`;
      throw new Error(`unshit guard: unable to list git filter drivers: ${detail}`);
    }
    return [];
  }

  const drivers = new Set<string>();
  const parts = stdout.split('\0');
  let i = 0;
  while (i + 1 < parts.length) {
    const scope = parts[i] ?? '';
    const key = parts[i + 1] ?? '';
    i += 2;
    if (scope !== 'local' && scope !== 'worktree') continue;
    if (!key.startsWith('filter.')) continue;
    const rest = key.slice('filter.'.length);
    const lastDot = rest.lastIndexOf('.');
    const name = lastDot >= 0 ? rest.slice(0, lastDot) : rest;
    if (!name) continue;
    if (name.includes('=')) {
      throw new Error(`unshit guard: git filter driver name contains "=": ${name}`);
    }
    drivers.add(name);
  }
  return [...drivers];
}

export async function gitReadOnly(
  rootDir: string,
  args: readonly string[],
  options?: { maxBuffer?: number },
): Promise<{ stdout: string; stderr: string }> {
  const env = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' };

  const drivers = await listRepoFilterDrivers(rootDir, env);
  const filterOverrides: string[] = [];
  for (const name of drivers) {
    filterOverrides.push(
      '-c',
      `filter.${name}.clean=`,
      '-c',
      `filter.${name}.smudge=`,
      '-c',
      `filter.${name}.process=`,
      '-c',
      `filter.${name}.required=false`,
    );
  }

  const index = subcommandIndex(args);
  const command = index >= 0 ? args[index] : '';
  const append: string[] = [];
  if (command === 'diff' || command === 'log') {
    if (!args.includes('--no-ext-diff')) append.push('--no-ext-diff');
    if (!args.includes('--no-textconv')) append.push('--no-textconv');
    if (!args.includes('--ignore-submodules=all')) append.push('--ignore-submodules=all');
  } else if (command === 'status') {
    if (!args.includes('--ignore-submodules=all')) append.push('--ignore-submodules=all');
  }
  const safeArgs = [...args];
  if (append.length > 0) {
    if (index >= 0) safeArgs.splice(index + 1, 0, ...append);
    else safeArgs.push(...append);
  }
  const { stdout, stderr } = await execFileAsync(
    'git',
    [...GLOBAL_ARGS, ...filterOverrides, ...safeArgs],
    {
      cwd: rootDir,
      maxBuffer: options?.maxBuffer ?? 32 * 1024 * 1024,
      env,
    },
  );
  return { stdout: stdout ?? '', stderr: stderr ?? '' };
}

export async function resolveRef(rootDir: string, ref: string): Promise<string> {
  if (ref.startsWith('-')) {
    throw new Error(`invalid git ref: ${ref}`);
  }
  const { stdout } = await gitReadOnly(rootDir, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);
  const commit = stdout.trim();
  if (!commit) {
    throw new Error(`unable to resolve git ref: ${ref}`);
  }
  return commit;
}
