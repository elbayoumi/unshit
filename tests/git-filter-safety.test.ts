import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';

import { getChangedFiles, getChangedLineRanges } from '../src/core/changed-files.js';
import { gitReadOnly } from '../src/core/git-readonly.js';

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, { cwd });
}

async function initRepo(dir: string): Promise<void> {
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'test@example.com']);
  await git(dir, ['config', 'user.name', 'Test']);
}

const BASE_CONTENT = 'export const value = 1;\n';
const MODIFIED_CONTENT = 'export const value = 2;\n';

function filterCommand(marker: string): string {
  return `/bin/sh -c 'echo ran > "${marker}" && cat'`;
}

async function buildFilterRepo(dir: string, marker: string, filterName = 'unshit'): Promise<void> {
  await initRepo(dir);
  await writeFile(join(dir, 'a.ts'), BASE_CONTENT, 'utf8');
  await writeFile(join(dir, '.gitattributes'), `* filter=${filterName}\n`, 'utf8');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-qm', 'init']);
  await git(dir, ['config', `filter.${filterName}.clean`, filterCommand(marker)]);
  await git(dir, ['config', `filter.${filterName}.smudge`, filterCommand(marker)]);
  await git(dir, ['config', `filter.${filterName}.process`, filterCommand(marker)]);
  await writeFile(join(dir, 'a.ts'), MODIFIED_CONTENT, 'utf8');
}

async function markerExists(marker: string): Promise<boolean> {
  try {
    await readFile(marker, 'utf8');
    return true;
  } catch {
    return false;
  }
}

test('read-only git calls do not run repo-configured filters', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-filter-safety-'));
  const marker = join(dir, 'marker');
  try {
    await buildFilterRepo(dir, marker);

    const changed = await getChangedFiles(dir);
    assert.deepEqual([...changed], ['a.ts']);

    const ranges = await getChangedLineRanges(dir);
    assert.deepEqual(ranges.get('a.ts'), [{ start: 1, end: 1 }]);

    await gitReadOnly(dir, ['archive', '--format=tar', 'HEAD']);

    assert.equal(await markerExists(marker), false, 'filter marker was created');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('filter defined through include.path is neutralised', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-filter-include-'));
  const marker = join(dir, 'marker');
  try {
    await initRepo(dir);
    await writeFile(join(dir, 'a.ts'), BASE_CONTENT, 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-qm', 'init']);
    await writeFile(join(dir, '.git', 'extra.cfg'), `[filter "incfilt"]\n    clean = ${filterCommand(marker)}\n    smudge = ${filterCommand(marker)}\n    process = ${filterCommand(marker)}\n`, 'utf8');
    await git(dir, ['config', 'include.path', 'extra.cfg']);
    await writeFile(join(dir, '.gitattributes'), '* filter=incfilt\n', 'utf8');
    await writeFile(join(dir, 'a.ts'), MODIFIED_CONTENT, 'utf8');

    await getChangedFiles(dir);
    await getChangedLineRanges(dir);
    await gitReadOnly(dir, ['archive', '--format=tar', 'HEAD']);

    assert.equal(await markerExists(marker), false, 'included filter marker was created');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('driver name containing "=" throws and runs no filter', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-filter-equals-'));
  const marker = join(dir, 'marker');
  try {
    await initRepo(dir);
    await writeFile(join(dir, 'a.ts'), BASE_CONTENT, 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-qm', 'init']);
    await git(dir, ['config', 'filter.a=b.clean', filterCommand(marker)]);
    await writeFile(join(dir, '.gitattributes'), '* filter=a=b\n', 'utf8');
    await writeFile(join(dir, 'a.ts'), MODIFIED_CONTENT, 'utf8');

    await assert.rejects(() => gitReadOnly(dir, ['status', '--porcelain']), /git filter driver name contains "="|unable to list git filter drivers/);
    assert.equal(await markerExists(marker), false, 'filter marker was created');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('driver defined only in global config stays active', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-filter-global-'));
  const globalConfig = join(dir, 'global.gitconfig');
  const marker = join(dir, 'marker');
  const previousGlobal = process.env.GIT_CONFIG_GLOBAL;
  const previousNosystem = process.env.GIT_CONFIG_NOSYSTEM;
  try {
    await initRepo(dir);
    await writeFile(join(dir, 'a.ts'), BASE_CONTENT, 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-qm', 'init']);
    await writeFile(globalConfig, `[filter "globalfilt"]\n    clean = ${filterCommand(marker)}\n    smudge = ${filterCommand(marker)}\n    process = ${filterCommand(marker)}\n`, 'utf8');
    await writeFile(join(dir, '.gitattributes'), '* filter=globalfilt\n', 'utf8');
    await writeFile(join(dir, 'a.ts'), MODIFIED_CONTENT, 'utf8');

    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    process.env.GIT_CONFIG_NOSYSTEM = '1';

    await gitReadOnly(dir, ['status', '--porcelain']);

    assert.equal(await markerExists(marker), true, 'global filter was neutralised');
  } finally {
    if (previousGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = previousGlobal;
    if (previousNosystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = previousNosystem;
    await rm(dir, { recursive: true, force: true });
  }
});

test('base ref starting with "-" is rejected without side effects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-filter-badref-'));
  const marker = join(dir, 'marker');
  try {
    await initRepo(dir);
    await writeFile(join(dir, 'a.ts'), BASE_CONTENT, 'utf8');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-qm', 'init']);
    await git(dir, ['config', 'filter.badref.clean', filterCommand(marker)]);
    await git(dir, ['config', 'filter.badref.smudge', filterCommand(marker)]);
    await git(dir, ['config', 'filter.badref.process', filterCommand(marker)]);
    await writeFile(join(dir, '.gitattributes'), '* filter=badref\n', 'utf8');
    await writeFile(join(dir, 'a.ts'), MODIFIED_CONTENT, 'utf8');

    await assert.rejects(() => getChangedFiles(dir, '--output=' + marker), /unable to compute merge base for base ref/);
    await assert.rejects(() => getChangedLineRanges(dir, '--output=' + marker), /unable to compute merge base for base ref/);
    await assert.rejects(() => getChangedFiles(dir, 'does-not-exist-ref'), /unable to compute merge base for base ref/);
    await assert.rejects(() => getChangedLineRanges(dir, 'does-not-exist-ref'), /unable to compute merge base for base ref/);

    assert.equal(await markerExists(marker), false, 'filter marker was created');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
