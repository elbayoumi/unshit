import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';

async function withTempProject(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-r1-'));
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

async function fix(dir: string, apply: boolean) {
  const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
  return runFix(scan, { apply, ai: false });
}

test('fix --apply keeps targets used through in-project file and directory symlinks', async () => {
  await withTempProject(
    {
      'package.json': '{"name":"x","private":true}',
      'tsconfig.json': '{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler","target":"es2022"},"include":["src","store"]}',
      'src/index.ts': "import { a } from './alias';\nimport { b } from './shared/b';\nconsole.log(a, b);\n",
      'src/real.ts': 'export const a = 1;\n',
      'store/b.ts': 'export const b = 2;\n',
    },
    async (dir) => {
      await symlink('real.ts', join(dir, 'src/alias.ts'));
      await symlink('../store', join(dir, 'src/shared'));
      await fix(dir, true);
      assert.ok(existsSync(join(dir, 'src/real.ts')));
      assert.ok(existsSync(join(dir, 'store/b.ts')));
    },
  );
});

test('fix --apply does not strip exports from a file a Dockerfile copies', async () => {
  await withTempProject(
    {
      'package.json': '{"name":"x","private":true,"dependencies":{"next":"15.0.0"}}',
      'Dockerfile': 'FROM node:22\nCOPY docker/proxy.ts ./src/proxy.ts\n',
      'docker/proxy.ts': 'export const config = { matcher: "/:path*" };\nexport function proxy() { return null; }\n',
    },
    async (dir) => {
      await fix(dir, true);
      const text = await readFile(join(dir, 'docker/proxy.ts'), 'utf8');
      assert.match(text, /export const config/);
      assert.match(text, /export function proxy/);
    },
  );
});

test('fix warns when the pass limit stops the loop before the tree converges', async () => {
  const files: Record<string, string> = { 'package.json': '{"name":"x","private":true}' };
  const n = 60;
  for (let i = 0; i < n; i++) {
    files[`src/f${i}.ts`] =
      i < n - 1 ? `import { v${i + 1} } from './f${i + 1}';\nexport const v${i} = v${i + 1};\n` : `export const v${i} = 1;\n`;
  }
  await withTempProject(files, async (dir) => {
    const dry = await fix(dir, false);
    assert.ok(dry.notes.some((note) => /pass limit/.test(note)), dry.notes.join('\n'));
    const applied = await fix(dir, true);
    assert.ok(applied.notes.some((note) => /pass limit/.test(note)));
    assert.equal(applied.passes, dry.passes);
  });
});
