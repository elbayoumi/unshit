import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { gitReadOnly, resolveRef } from '../src/core/git-readonly.js';
import { reviewPullRequest } from '../src/core/pr-review.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, { cwd });
}

async function initRepo(dir: string): Promise<void> {
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'test@example.com']);
  await git(dir, ['config', 'user.name', 'Test']);
}

test('invalid refs are rejected', async () => {
  await assert.rejects(() => resolveRef('/tmp/does-not-matter', '-bad-ref'), /invalid git ref/);
});

test('reviewPullRequest rejects a dangerous base ref', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-pr-dangerous-ref-'));
  try {
    await initRepo(dir);
    await writeFile(join(dir, 'a.ts'), 'export const a = 1;\n', 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-qm', 'init']);
    const marker = join(dir, 'marker');
    const scan = await runScan(dir, DEFAULT_CONFIG);
    await assert.rejects(
      () => reviewPullRequest(dir, scan, { baseRef: `--output=${marker}` }),
      /invalid git ref/,
    );
    let created = false;
    try {
      await readFile(marker, 'utf8');
      created = true;
    } catch {
      created = false;
    }
    assert.equal(created, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('gitReadOnly runs git with safety flags', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-git-safe-'));
  try {
    await initRepo(dir);
    await writeFile(join(dir, 'a.ts'), 'export const a = 1;\n', 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-qm', 'init']);
    const result = await gitReadOnly(dir, ['status', '--porcelain']);
    assert.equal(typeof result.stdout, 'string');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('configured fsmonitor, external diff, and textconv helpers are not executed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-git-helpers-'));
  try {
    await initRepo(dir);
    await writeFile(join(dir, 'a.ts'), 'export const a = 1;\n', 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-qm', 'init']);

    const marker = join(dir, 'helper-ran');
    const script = join(dir, 'helper.sh');
    await writeFile(script, '#!/bin/sh\necho ran > "' + marker + '"\nexit 0\n', 'utf8');
    await chmod(script, 0o755);

    await git(dir, ['config', 'core.fsmonitor', script]);
    await git(dir, ['config', 'diff.external', script]);
    await git(dir, ['config', 'diff.unshit.textconv', script]);
    await writeFile(join(dir, '.gitattributes'), '* diff=unshit\n', 'utf8');

    await writeFile(join(dir, 'a.ts'), 'export const a = 2;\n', 'utf8');

    await gitReadOnly(dir, ['log', '--oneline']);
    await gitReadOnly(dir, ['diff', 'HEAD']);
    await gitReadOnly(dir, ['status', '--porcelain']);

    let ran = false;
    try {
      await readFile(marker, 'utf8');
      ran = true;
    } catch {
      ran = false;
    }
    assert.equal(ran, false, 'repository-configured helper was executed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('no deletion when git status fails', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-git-status-fail-'));
  try {
    await initRepo(dir);
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'main.ts'), "import { used } from './used';\nconsole.log(used);\n", 'utf8');
    await writeFile(join(dir, 'src', 'used.ts'), 'export const used = 1;\n', 'utf8');
    await writeFile(join(dir, 'src', 'orphan.ts'), 'const orphan = 2;\nconsole.log(orphan);\n', 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-qm', 'init']);

    const scan = await runScan(dir, DEFAULT_CONFIG);
    // Make `git status` fail while still inside a git repository.
    await rm(join(dir, '.git', 'index'));
    await mkdir(join(dir, '.git', 'index'));

    const summary = await runFix(scan, { apply: true, ai: false });
    assert.equal(summary.deletedCount, 0);
    assert.equal(summary.deletions.length, 0);
    assert.ok(summary.skipped.some((s: { reason: string }) => /could not be determined/i.test(s.reason)));
    const content = await readFile(join(dir, 'src', 'orphan.ts'), 'utf8');
    assert.match(content, /orphan/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
