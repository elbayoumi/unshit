import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';

type Files = Record<string, string>;

async function fixed(files: Files): Promise<{ read: (name: string) => Promise<string | null>; reported: string[]; skipped: string[]; close: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-export-safety-'));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  const scan = await runScan(dir, DEFAULT_CONFIG);
  const result = await runFix(scan, { apply: true, ai: false });
  return {
    read: (name) => readFile(join(dir, name), 'utf8').catch(() => null),
    reported: scan.findings.map((f) => `${f.ruleId} ${f.file} ${f.message}`),
    skipped: result.skipped.map((s) => `${s.file} ${s.reason}`),
    close: () => rm(dir, { recursive: true, force: true }),
  };
}

test('aliased type re-export through two barrels keeps its source name', async () => {
  const files = {
    'package.json': JSON.stringify({ private: true }),
    'src/main.ts': "import type { PublicShape } from './outer';\nconst value: PublicShape = { id: 1 }; console.log(value);\n",
    'src/outer.ts': "export { InnerShape as PublicShape } from './inner';\n",
    'src/inner.ts': "export type { Shape as InnerShape } from './model';\n",
    'src/model.ts': 'export type Shape = { id: number };\nexport const spare = 1;\n',
  };
  const result = await fixed(files);
  try {
    assert.equal(await result.read('src/model.ts'), 'export type Shape = { id: number };\nconst spare = 1;\n');
    assert.equal(await result.read('src/inner.ts'), files['src/inner.ts']);
    assert.equal(await result.read('src/outer.ts'), files['src/outer.ts']);
  } finally { await result.close(); }
});

test('an unreferenced export with no barrel still loses its export modifier', async () => {
  const result = await fixed({
    'package.json': JSON.stringify({ private: true }),
    'src/main.ts': 'console.log(1);\n',
    'src/spare.ts': 'export const spareValue = 1;\n',
  });
  try {
    assert.ok(result.reported.some((r) => r.includes('src/spare.ts')));
    assert.notEqual(await result.read('src/spare.ts'), 'export const spareValue = 1;\n');
  } finally { await result.close(); }
});

test('dynamic import promise chaining and passing a promise preserve all exports', async () => {
  const files = {
    'package.json': JSON.stringify({ private: true }),
    'src/main.ts': "const consume = (p: Promise<unknown>) => p; consume(import('./bundle').finally(() => {}));\n",
    'src/bundle.ts': 'export const alpha = 1;\nexport const beta = 2;\n',
  };
  const result = await fixed(files);
  try { assert.equal(await result.read('src/bundle.ts'), files['src/bundle.ts']); }
  finally { await result.close(); }
});

test('a separate unused export remains removable beside a dynamic import', async () => {
  const result = await fixed({
    'package.json': JSON.stringify({ private: true }),
    'src/main.ts': "import('./active').catch(() => {});\n",
    'src/active.ts': 'export const active = 1;\n',
    'src/unused.ts': 'export const unused = 2;\n',
  });
  try {
    assert.equal(await result.read('src/active.ts'), 'export const active = 1;\n');
    assert.notEqual(await result.read('src/unused.ts'), 'export const unused = 2;\n');
  } finally { await result.close(); }
});

test('private wildcard exports map build output to nested source files', async () => {
  const files = {
    'package.json': JSON.stringify({ private: true, exports: { './features/*': './dist/features/*.js' } }),
    'src/main.ts': 'console.log(1);\n',
    'src/features/cart.ts': 'export const checkout = 1;\n',
  };
  const result = await fixed(files);
  try {
    assert.equal(await result.read('src/features/cart.ts'), files['src/features/cart.ts']);
    assert.match(result.skipped.join('\n'), /src\/features\/cart\.ts.*exports/);
  } finally { await result.close(); }
});

test('a nonmatching file remains removable beside a wildcard export', async () => {
  const result = await fixed({
    'package.json': JSON.stringify({ private: true, exports: { './features/*': './dist/features/*.js' } }),
    'src/main.ts': 'console.log(1);\n',
    'src/features/live.ts': 'export const live = 1;\n',
    'src/internal/unused.ts': 'export const unused = 2;\n',
  });
  try {
    assert.equal(await result.read('src/features/live.ts'), 'export const live = 1;\n');
    assert.notEqual(await result.read('src/internal/unused.ts'), 'export const unused = 2;\n');
  } finally { await result.close(); }
});

test('Next convention exports are preserved at both root and src', async () => {
  const files = {
    'package.json': JSON.stringify({ private: true, dependencies: { next: '16.0.0' } }),
    'proxy.ts': 'export function proxy() {}\nexport const config = { matcher: [] };\n',
    'src/instrumentation-client.ts': 'export const onRouterTransitionStart = () => {};\n',
  };
  const result = await fixed(files);
  try {
    assert.equal(await result.read('proxy.ts'), files['proxy.ts']);
    assert.equal(await result.read('src/instrumentation-client.ts'), files['src/instrumentation-client.ts']);
  } finally { await result.close(); }
});

test('a convention shaped file outside Next remains removable', async () => {
  const result = await fixed({
    'package.json': JSON.stringify({ private: true }),
    'src/main.ts': 'console.log(1);\n',
    'src/proxy.ts': 'export function proxy() {}\n',
  });
  try {
    assert.ok(result.reported.some((r) => r.includes('src/proxy.ts')));
    assert.notEqual(await result.read('src/proxy.ts'), 'export function proxy() {}\n');
  } finally { await result.close(); }
});

test('an unrelated unused file in a Next project remains removable', async () => {
  const result = await fixed({
    'package.json': JSON.stringify({ private: true, dependencies: { next: '16.0.0' } }),
    'src/proxy.ts': 'export function proxy() {}\n',
    'src/unreferenced.ts': 'export const legacy = 1;\n',
  });
  try {
    assert.equal(await result.read('src/proxy.ts'), 'export function proxy() {}\n');
    assert.ok(result.reported.some((r) => r.includes('src/unreferenced.ts')));
    assert.notEqual(await result.read('src/unreferenced.ts'), 'export const legacy = 1;\n');
  } finally { await result.close(); }
});

test('a star re-export alone does not stop dead exports from being fixed', async () => {
  const result = await fixed({
    'package.json': JSON.stringify({ private: true }),
    'src/main.ts': "import { used } from './barrel';\nconsole.log(used);\n",
    'src/barrel.ts': "export * from './model';\n",
    'src/model.ts': 'export const used = 1;\nexport const dead = 2;\n',
  });
  try {
    assert.equal(await result.read('src/model.ts'), 'export const used = 1;\nconst dead = 2;\n');
  } finally { await result.close(); }
});

test('a name re-exported through a star barrel keeps its declaration exported', async () => {
  const files = {
    'package.json': JSON.stringify({ private: true }),
    'src/main.ts': "import { live } from './outer';\nconsole.log(live);\n",
    'src/outer.ts': "export { kept } from './middle';\nexport const live = 1;\n",
    'src/middle.ts': "export * from './model';\n",
    'src/model.ts': 'export const kept = 1;\n',
  };
  const result = await fixed(files);
  try {
    assert.equal(await result.read('src/model.ts'), files['src/model.ts']);
  } finally { await result.close(); }
});

test('Next convention files are preserved inside a monorepo app', async () => {
  const files = {
    'package.json': JSON.stringify({ private: true, workspaces: ['apps/*'] }),
    'apps/web/package.json': JSON.stringify({ name: 'web', private: true, dependencies: { next: '16.0.0' } }),
    'apps/web/proxy.ts': 'export function proxy() {}\n',
    'apps/web/src/instrumentation.ts': 'export function register() {}\n',
    'apps/api/package.json': JSON.stringify({ name: 'api', private: true }),
    'apps/api/src/main.ts': 'console.log(1);\n',
    'apps/api/src/proxy.ts': 'export function proxy() {}\n',
  };
  const result = await fixed(files);
  try {
    assert.equal(await result.read('apps/web/proxy.ts'), files['apps/web/proxy.ts']);
    assert.equal(await result.read('apps/web/src/instrumentation.ts'), files['apps/web/src/instrumentation.ts']);
    assert.notEqual(await result.read('apps/api/src/proxy.ts'), files['apps/api/src/proxy.ts']);
  } finally { await result.close(); }
});

const PRIVATE = JSON.stringify({ private: true });

// Every way TypeScript can name a module without an `import ... from` declaration.
const MODULE_REFERENCES: Record<string, string> = {
  'import-equals': "import dep = require('./dep');\nconsole.log(dep.value);\n",
  'type-only import-equals': "import type dep = require('./dep');\nconst a: dep.Shape | null = null; console.log(a);\n",
  'exported import-equals': "export import dep = require('./dep');\n",
  'import type': "const a: import('./dep').Shape | null = null; console.log(a);\n",
  'typeof import': "const a: typeof import('./dep') | null = null; console.log(a);\n",
  'reference path': '/// <reference path="./dep.ts" />\nconsole.log(1);\n',
  'bare reference path': '/// <reference path="dep.ts" />\nconsole.log(1);\n',
};

for (const [label, main] of Object.entries(MODULE_REFERENCES)) {
  test(`a file named only by ${label} is not deleted while a dead neighbour is`, async () => {
    const dep = 'export type Shape = { id: number };\nexport const value = 1;\n';
    const result = await fixed({
      'package.json': PRIVATE,
      'src/main.ts': main,
      'src/dep.ts': dep,
      'src/dead.ts': 'export const dead = 1;\n',
    });
    try {
      assert.notEqual(await result.read('src/dep.ts'), null);
      assert.equal(await result.read('src/dead.ts'), null);
    } finally { await result.close(); }
  });
}

test('a statement with several declarators keeps its export modifier', async () => {
  const shared = 'export const used = 1, unused = 2;\n';
  const dep = 'export const kept = 1, dead = 2;\n';
  const result = await fixed({
    'package.json': PRIVATE,
    'src/main.ts': "import { used } from './shared';\nimport { kept } from './barrel';\nconsole.log(used, kept);\n",
    'src/shared.ts': shared,
    'src/barrel.ts': "export { kept } from './dep';\n",
    'src/dep.ts': dep,
  });
  try {
    assert.equal(await result.read('src/shared.ts'), shared);
    assert.equal(await result.read('src/dep.ts'), dep);
    assert.ok(result.skipped.some((s) => s.includes('declares several names')));
  } finally { await result.close(); }
});

test('an explicit .js specifier keeps both the TypeScript file and its .js twin intact', async () => {
  const twin = 'export const val = 1;\n';
  const result = await fixed({
    'package.json': PRIVATE,
    'src/main.ts': "import { val } from './dual.js';\nconsole.log(val);\n",
    'src/dual.ts': twin,
    'src/dual.js': twin,
  });
  try {
    assert.equal(await result.read('src/dual.ts'), twin);
    assert.equal(await result.read('src/dual.js'), twin);
  } finally { await result.close(); }
});

test('modules a JavaScript file names only in JSDoc are neither deleted nor un-exported', async () => {
  const typed = 'export type Shape = { id: number };\n';
  const tagged = 'export type Tag = string;\n';
  const result = await fixed({
    'package.json': PRIVATE,
    'src/main.js': "/** @import { Tag } from './tagged' */\n/** @type {import('./typed').Shape} */\nconst x = { id: 1 };\nconsole.log(x);\n",
    'src/typed.ts': typed,
    'src/tagged.ts': tagged,
    'src/dead.ts': 'export const dead = 1;\n',
  });
  try {
    assert.equal(await result.read('src/typed.ts'), typed);
    assert.equal(await result.read('src/tagged.ts'), tagged);
    assert.equal(await result.read('src/dead.ts'), null);
  } finally { await result.close(); }
});

test('files a symlink in the project leads to are neither deleted nor un-exported', async () => {
  const linkedFile = 'export const a = 1;\nexport const b = 2;\n';
  const linkedDir = 'export const c = 3;\n';
  const dir = await mkdtemp(join(tmpdir(), 'unshit-export-link-'));
  try {
    const files: Files = {
      'package.json': PRIVATE,
      'src/index.ts': "import { a } from './a';\nimport { c } from './lib/c';\nconsole.log(a, c);\n",
      'store/a.ts': linkedFile,
      'store/lib/c.ts': linkedDir,
      'src/dead.ts': 'export const dead = 1;\n',
    };
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content);
    }
    await symlink(join(dir, 'store', 'a.ts'), join(dir, 'src/a.ts'));
    await symlink(join('..', 'store', 'lib'), join(dir, 'src/lib'), 'junction');
    const preview = await runFix(await runScan(dir, DEFAULT_CONFIG), { apply: false, ai: false });
    assert.deepEqual(preview.deletions, ['src/dead.ts']);
    await runFix(await runScan(dir, DEFAULT_CONFIG), { apply: true, ai: false });
    assert.equal(await readFile(join(dir, 'store/a.ts'), 'utf8'), linkedFile);
    assert.equal(await readFile(join(dir, 'store/lib/c.ts'), 'utf8'), linkedDir);
    await assert.rejects(readFile(join(dir, 'src/dead.ts'), 'utf8'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
