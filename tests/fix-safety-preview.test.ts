import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';

async function withTempProject(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-preview-test-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const target = join(dir, name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, 'utf8');
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (path.includes('.unshit')) continue;
    out[path.slice(dir.length + 1)] = await readFile(path, 'utf8');
  }
  return out;
}

const scanOf = (dir: string) => runScan(dir, DEFAULT_CONFIG);

const chain = {
  'package.json': JSON.stringify({ name: 'a', main: 'index.ts' }, null, 2),
  'index.ts': 'console.log(1);\n',
  'src/a.ts': "import { b } from './b.js';\nexport const a = b;\n",
  'src/b.ts': "import { c } from './c.js';\nexport const b = c;\n",
  'src/c.ts': 'export const c = 1;\n',
};

test('a dry run lists every deletion --apply makes, and writes nothing', async () => {
  await withTempProject(chain, async (dir) => {
    const before = await snapshot(dir);
    const dry = await runFix(await scanOf(dir), { apply: false, ai: false });
    assert.deepEqual(await snapshot(dir), before);
    assert.equal(dry.appliedCount, 0);
    assert.equal(dry.deletedCount, 0);

    const applied = await runFix(await scanOf(dir), { apply: true, ai: false });
    assert.ok(applied.deletions.length >= 3, `expected a cascade, got ${applied.deletions}`);
    assert.deepEqual(dry.deletions, applied.deletions);
    assert.equal(dry.diff, applied.diff);
  });
});

const stale = {
  'package.json': JSON.stringify({ name: 'a', main: 'index.ts' }, null, 2),
  'index.ts': "import { used } from './src/lib.js';\nconsole.log(used);\n",
  'src/lib.ts': 'export const used = 1;\nexport const dead = 2;\n',
  'src/gone.ts': 'export function gone() { return 1; }\n',
  'src/other.ts': 'export function other() { return 1; }\n',
};

for (const apply of [true, false]) {
  test(`files edited after the scan are neither patched nor deleted (apply=${apply})`, async () => {
    await withTempProject(stale, async (dir) => {
      const scan = await scanOf(dir);
      const lib = `${stale['src/lib.ts']}// my edit\n`;
      const gone = `${stale['src/gone.ts']}// my edit\n`;
      await writeFile(join(dir, 'src/lib.ts'), lib, 'utf8');
      await writeFile(join(dir, 'src/gone.ts'), gone, 'utf8');
      const result = await runFix(scan, { apply, ai: false });

      assert.equal(await readFile(join(dir, 'src/lib.ts'), 'utf8'), lib);
      assert.equal(await readFile(join(dir, 'src/gone.ts'), 'utf8'), gone);
      assert.ok(!result.deletions.includes('src/gone.ts'));
      assert.ok(result.deletions.includes('src/other.ts'), 'an untouched orphan is still removed');
      const reported = result.skipped.filter((s) => s.reason === 'file changed on disk since the scan');
      assert.deepEqual([...new Set(reported.map((s) => s.file))].sort(), ['src/gone.ts', 'src/lib.ts']);
    });
  });
}

test('a dry run matches --apply when only a manifest changed after the scan', async () => {
  const manifest = (dependencies: Record<string, string>) =>
    JSON.stringify({ name: 'a', main: 'index.js', dependencies }, null, 2);
  const files = {
    'package.json': manifest({ 'left-pad': '1.3.0' }),
    'index.js': "require('left-pad');\n",
  };
  await withTempProject(files, async (dir) => {
    const scan = await scanOf(dir);
    await writeFile(join(dir, 'package.json'), manifest({ 'left-pad': '1.3.0', chalk: '5.0.0' }), 'utf8');
    const dry = await runFix(scan, { apply: false, ai: false });
    const applied = await runFix(scan, { apply: true, ai: false });
    assert.equal(dry.diff, applied.diff);
    assert.deepEqual(dry.skipped, applied.skipped);
  });
});

test('an import added after the scan keeps its target, and a new file is left alone', async () => {
  await withTempProject(stale, async (dir) => {
    const scan = await scanOf(dir);
    await writeFile(join(dir, 'index.ts'), `${stale['index.ts']}import { gone } from './src/gone.js';\ngone();\n`, 'utf8');
    await writeFile(join(dir, 'src/fresh.ts'), 'export function fresh() { return 1; }\n', 'utf8');
    await runFix(scan, { apply: true, ai: false });
    await access(join(dir, 'src/gone.ts'));
    assert.equal(await readFile(join(dir, 'src/fresh.ts'), 'utf8'), 'export function fresh() { return 1; }\n');
  });
});

test('a file removed after the scan is not written back', async () => {
  await withTempProject(stale, async (dir) => {
    const scan = await scanOf(dir);
    await unlink(join(dir, 'src/lib.ts'));
    await runFix(scan, { apply: true, ai: false });
    await assert.rejects(access(join(dir, 'src/lib.ts')));
  });
});

const manifest = (value: unknown) => JSON.stringify(value, null, 2);
const workspace = {
  'package.json': manifest({ name: 'root', private: true, workspaces: ['apps/*', 'packages/*'] }),
  'apps/web/package.json': manifest({ name: 'web', main: 'index.ts', dependencies: { '@x/ui': '*' } }),
  'apps/web/index.ts': "import { button } from '@x/ui/button';\nconsole.log(button);\n",
  'packages/ui/package.json': manifest({ name: '@x/ui', main: 'src/index.ts' }),
  'packages/ui/src/index.ts': 'export const root = 1;\n',
  'packages/ui/button.ts': 'export const button = 1;\n',
};

async function linkWorkspacePackage(dir: string): Promise<void> {
  const scope = join(dir, 'apps/web/node_modules/@x');
  await mkdir(scope, { recursive: true });
  await symlink('../../../../packages/ui', join(scope, 'ui'), 'junction');
}

test('a dry run follows workspace package links into the preview copy', async () => {
  await withTempProject(workspace, async (temp) => {
    const dir = await realpath(temp);
    await linkWorkspacePackage(dir);
    const dry = await runFix(await scanOf(dir), { apply: false, ai: false });
    const applied = await runFix(await scanOf(dir), { apply: true, ai: false });
    assert.deepEqual(dry.deletions, applied.deletions);
    assert.deepEqual(dry.skipped, applied.skipped);
    assert.equal(dry.diff, applied.diff);
    await access(join(dir, 'packages/ui/button.ts'));
  });
});

test('a file imported through a package link survives when the root path is itself a link', async () => {
  await withTempProject(workspace, async (temp) => {
    const dir = await realpath(temp);
    await linkWorkspacePackage(dir);
    const alias = `${dir}-alias`;
    await symlink(dir, alias, 'junction');
    try {
      await runFix(await scanOf(alias), { apply: true, ai: false });
      await access(join(dir, 'packages/ui/button.ts'));
    } finally {
      await rm(alias);
    }
  });
});
