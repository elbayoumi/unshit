import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getChangedFiles, getChangedLineRanges } from '../src/core/changed-files.js';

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

test('a sibling change cannot put an unchanged package file of the same name in scope', async () => {
  await withTempDir(async (dir) => {
    await initRepo(dir);
    const pkg = join(dir, 'pkg');
    await mkdir(pkg);
    await writeFile(join(pkg, 'index.ts'), 'export const a: any = 1;\n');
    await git(dir, ['add', '.']);
    await git(dir, ['commit', '-qm', 'base']);
    await writeFile(join(dir, 'index.ts'), 'outside\n');
    assert.deepEqual([...await getChangedFiles(pkg)], []);
    assert.equal((await getChangedLineRanges(pkg)).size, 0);
    assert.equal((await guardExit([pkg, '--changed', '--lines'], dir)).code, 0);
  });
});

test('changed lines use final working-tree coordinates when local edits shift committed changes', async () => {
  await withTempDir(async (dir) => {
    await initRepo(dir);
    const file = join(dir, 'index.ts');
    const base = 'export const a = 1;\nexport const b = 2;\n';
    await writeFile(file, base);
    await git(dir, ['add', '.']);
    await git(dir, ['commit', '-qm', 'base']);
    await git(dir, ['branch', 'comparison']);
    const modified = base + 'export const c: any = 3;\n';
    await writeFile(file, modified);
    await git(dir, ['commit', '-qam', 'introduce finding']);
    await writeFile(file, '// note\n' + modified);
    assert.deepEqual((await getChangedLineRanges(dir, 'comparison')).get('index.ts'), [
      { start: 1, end: 1 }, { start: 4, end: 4 },
    ]);
    const res = await guardExit(['.', '--changed', '--lines', '--base', 'comparison'], dir);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /ts\/no-explicit-any\] index\.ts:4/);
    const pr = await execFileAsync(process.execPath, [BIN, 'pr', '.', '--base', 'comparison', '--format', 'json', '--no-cache'], { cwd: dir });
    assert.ok(JSON.parse(pr.stdout).findings.some((f: { ruleId: string; line: number }) =>
      f.ruleId === 'ts/no-explicit-any' && f.line === 4));
    await writeFile(file, base);
    assert.equal((await getChangedLineRanges(dir, 'comparison')).size, 0);
  });
});

test('line scope includes staged files before the first commit', async () => {
  await withTempDir(async (dir) => {
    await initRepo(dir);
    await writeFile(join(dir, 'index.ts'), 'export const a: any = 1;\n');
    await git(dir, ['add', '.']);
    assert.equal((await guardExit(['.', '--changed', '--lines'], dir)).code, 1);
  });
});

test('guard --lines reports a Git patch read failure as an incomplete check', async () => {
  await withTempDir(async (dir) => {
    await initRepo(dir);
    await writeFile(join(dir, 'index.ts'), 'export const a = 1;\n');
    await git(dir, ['add', '.']);
    await git(dir, ['commit', '-qm', 'base']);
    await writeFile(join(dir, 'index.ts'), 'export const a: any = 1;\n');
    await git(dir, ['config', 'diff.orderFile', 'missing-order-file']);
    const res = await guardExit(['.', '--changed', '--lines'], dir);
    assert.equal(res.code, 3);
    assert.doesNotMatch(res.stdout, /PASS/);
  });
});

test('guard compares committed changes to the same base with canonical and explicit-path legacy syntax', async () => {
  await withTempDir(async (dir) => {
    await initRepo(dir);
    const file = join(dir, 'index.ts');
    await writeFile(file, 'export const item = 1;\n');
    await git(dir, ['add', '.']);
    await git(dir, ['commit', '-qm', 'base']);
    await git(dir, ['branch', 'comparison']);
    await writeFile(file, 'export const item: any = 1;\n');
    await git(dir, ['commit', '-qam', 'introduce finding']);

    const canonical = await guardExit(['.', '--changed', '--base', 'comparison'], dir);
    const legacy = await guardExit(['.', '--changed', 'comparison'], dir);
    assert.equal(canonical.code, 1);
    assert.match(canonical.stderr, /ts\/no-explicit-any/);
    assert.deepEqual(legacy, canonical);

    // No base: use HEAD and retain compatibility for targets after flags.
    const current = await guardExit(['--changed', '.'], dir);
    assert.equal(current.code, 0);
    assert.match(current.stdout, /changed: 0 files/);
  });
});

test('guard rejects malformed or conflicting scope options before scanning', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'unshit.config.json'), 'corrupt JSON\n');
    const cases: Array<[string[], RegExp]> = [
      [['.', '--changed', '--base'], /--base requires a value/],
      [['.', '--changed', '--base', ''], /--base requires a value/],
      [['.', '--lines'], /require --changed/],
      [['.', '--base', 'HEAD'], /require --changed/],
      [['.', '--changed', '--base', 'HEAD', '--base', 'HEAD'], /must not be repeated/],
      [['.', '--changed', 'main', '--base', 'HEAD'], /not both/],
      [['.', '--changed', '--lines', 'main'], /one target path/],
      [['.', '--changed', '--lines-only'], /unknown argument/],
    ];
    for (const [args, reason] of cases) {
      const result = await guardExit(args, dir);
      assert.equal(result.code, 2, args.join(' '));
      assert.match(result.stderr, reason);
      assert.equal(result.stdout, '');
    }
  });
});

test('guard line scope preserves a real b/ path despite repository diff.noPrefix', async () => {
  await withTempDir(async (dir) => {
    await initRepo(dir);
    await git(dir, ['config', 'diff.noprefix', 'true']);
    await mkdir(join(dir, 'b'));
    const file = join(dir, 'b', 'index.ts');
    await writeFile(file, 'export const item = 1;\n');
    await git(dir, ['add', '.']);
    await git(dir, ['commit', '-qm', 'base']);
    await writeFile(file, 'export const item: any = 1;\n');

    assert.deepEqual((await getChangedLineRanges(dir)).get('b/index.ts'), [{ start: 1, end: 1 }]);
    const result = await guardExit(['.', '--changed', '--lines'], dir);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /ts\/no-explicit-any\] b\/index\.ts:1/);
  });
});
