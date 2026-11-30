import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getChangedFiles } from '../src/core/changed-files.js';

const execFileAsync = promisify(execFile);
const BIN = resolve(fileURLToPath(new URL('../../bin/unshit.js', import.meta.url)));

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'unshit-guard-fail-')));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function git(dir: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, { cwd: dir });
}

async function initRepo(dir: string): Promise<void> {
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'test@example.com']);
  await git(dir, ['config', 'user.name', 'Test']);
}

async function guardExit(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const out = await execFileAsync(process.execPath, [BIN, 'guard', ...args, '--no-cache'], { cwd });
    return { code: 0, ...out };
  } catch (err) {
    const e = err as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

test('guard --changed fails instead of passing when the target does not exist', async () => {
  await withTempDir(async (dir) => {
    await initRepo(dir);
    const res = await guardExit(['./does-not-exist', '--changed'], dir);
    assert.equal(res.code, 3);
    assert.match(res.stderr, /is not a directory/);
    assert.doesNotMatch(res.stdout, /PASS/);
  });
});

test('guard --changed fails instead of passing outside a git work tree', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'a.ts'), 'export const a: any = 1;\n', 'utf8');
    const res = await guardExit(['.', '--changed'], dir);
    assert.equal(res.code, 3);
    assert.match(res.stderr, /unable to list changed files/);
    assert.doesNotMatch(res.stdout, /PASS/);
  });
});

test('getChangedFiles lists files in a repo that has no commit yet', async () => {
  await withTempDir(async (dir) => {
    await initRepo(dir);
    await writeFile(join(dir, 'a.ts'), 'export const a = 1;\n', 'utf8');
    assert.deepEqual([...(await getChangedFiles(dir))], ['a.ts']);
  });
});

test('getChangedFiles keeps non-ASCII names from committed changes verbatim', async () => {
  await withTempDir(async (dir) => {
    await initRepo(dir);
    await writeFile(join(dir, 'base.ts'), 'export const a = 1;\n', 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-qm', 'init']);
    await git(dir, ['branch', 'base']);
    await writeFile(join(dir, 'ملف.ts'), 'export const b = 2;\n', 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-qm', 'next']);
    const changed = await getChangedFiles(dir, 'base');
    assert.deepEqual([...changed].map((f) => f.normalize()), ['ملف.ts']);
  });
});

test('getChangedFiles strips the subdirectory prefix through a symlinked path', async () => {
  await withTempDir(async (dir) => {
    const repo = join(dir, 'repo');
    await mkdir(join(repo, 'pkg'), { recursive: true });
    await initRepo(repo);
    await writeFile(join(repo, 'pkg', 'a.ts'), 'export const a = 1;\n', 'utf8');
    await symlink(repo, join(dir, 'link'), 'dir');
    assert.deepEqual([...(await getChangedFiles(join(dir, 'link', 'pkg')))], ['a.ts']);
  });
});
