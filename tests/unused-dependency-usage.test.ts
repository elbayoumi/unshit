import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

const json = (value: unknown): string => JSON.stringify(value, null, 2);

/** `file: name` of every unused-dependency finding in a throwaway project. */
async function unused(files: Record<string, string>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-usage-'));
  try {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content, 'utf8');
    }
    const scan = await runScan(dir, DEFAULT_CONFIG);
    return scan.findings.filter((f) => f.ruleId === 'deps/unused-dependency')
      .map((f) => `${f.file}: ${f.evidence}`).sort();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('an import counts for the nearest package that declares the dependency', async () => {
  assert.deepEqual(await unused({
    'package.json': json({ name: 'mono', dependencies: { 'hoisted-lib': '1', 'own-copy-lib': '1' } }),
    'apps/web/package.json': json({ name: 'web', dependencies: { 'own-copy-lib': '1' } }),
    'apps/web/src/a.ts': "import 'hoisted-lib';\nimport 'own-copy-lib';\n",
  }), ['package.json: own-copy-lib']);
});

test('a dependency a sibling imports without declaring it is used where it is declared', async () => {
  assert.deepEqual(await unused({
    'package.json': json({ name: 'mono' }),
    'packages/utils/package.json': json({ name: 'utils', dependencies: { 'phantom-lib': '1', 'dead-lib': '1' } }),
    'packages/utils/src/u.ts': 'export const u = 1;\n',
    'packages/core/package.json': json({ name: 'core' }),
    'packages/core/src/c.ts': "import 'phantom-lib';\n",
  }), ['packages/utils/package.json: dead-lib']);
});

test('a script runs a dependency through its binary', async () => {
  assert.deepEqual(await unused({
    'package.json': json({
      name: 'demo',
      scripts: { lint: 'dotenv -c -- biome check .', serve: 'acme-serve ./dist', note: 'echo acme-dead' },
      devDependencies: { '@biomejs/biome': '1', 'dotenv-cli': '1', '@acme/server': '1', 'acme-dead-tool': '1' },
    }),
    'node_modules/@acme/server/package.json': json({ name: '@acme/server', bin: { 'acme-serve': 'cli.js' } }),
    'src/a.ts': 'export const a = 1;\n',
  }), ['package.json: acme-dead-tool']);
});

test('a workspace script uses the copy declared at the root', async () => {
  assert.deepEqual(await unused({
    'package.json': json({ name: 'mono', devDependencies: { 'http-server': '1' } }),
    'apps/web/package.json': json({ name: 'web', scripts: { start: 'npx http-server build' } }),
    'apps/web/src/a.ts': 'export const a = 1;\n',
  }), []);
});

test('vitest flags, eslint short names, tslib and docusaurus use dependencies without naming them', async () => {
  assert.deepEqual(await unused({
    'package.json': json({
      name: 'demo',
      scripts: { test: 'vitest', coverage: 'yarn test --coverage', ui: 'yarn test --ui' },
      devDependencies: {
        '@vitest/ui': '1', '@vitest/coverage-v8': '1', '@acme/eslint-plugin': '1', '@other/eslint-plugin': '1',
        tslib: '1', '@rollup/plugin-typescript': '1', '@docusaurus/core': '1', '@mdx-js/react': '1',
      },
    }),
    '.eslintrc.json': json({ plugins: ['@acme'], extends: ['plugin:@acme/recommended'] }),
    'rollup.config.mjs': "import ts from '@rollup/plugin-typescript';\nimport '@docusaurus/core';\nexport default ts;\n",
    'src/a.ts': 'export const a = 1;\n',
  }), ['package.json: @other/eslint-plugin']);
});

test('a plugin named by a shared workspace config is used by the package that extends it', async () => {
  assert.deepEqual(await unused({
    'package.json': json({ name: 'mono' }),
    'packages/tw/package.json': json({ name: '@acme/tw', exports: { './postcss': './postcss.config.mjs' } }),
    'packages/tw/postcss.config.mjs': "export const config = { plugins: { 'acme-css-plugin': {} } };\n",
    'apps/web/package.json': json({ name: 'web', devDependencies: { 'acme-css-plugin': '1', '@acme/tw': '1' } }),
    'apps/web/postcss.config.mjs': "import { config } from '@acme/tw/postcss';\nexport default config;\n",
    'apps/web/src/a.ts': 'export const a = 1;\n',
  }), []);
});

test('a longer name, a comment or node:test is not a mention', async () => {
  assert.deepEqual(await unused({
    'package.json': json({
      name: 'demo',
      scripts: { start: 'pg-boss start', unit: 'node --test' },
      dependencies: { pg: '1', test: '1', cookie: '1', micro: '1' },
    }),
    'vite.config.ts': '// cookie banner\nexport default { cache: "micro-cache" };\n',
    'src/a.ts': "import { test as t } from 'node:test';\nexport const label = 'set a cookie for jpg files';\nexport default t;\n",
  }), ['package.json: cookie', 'package.json: micro', 'package.json: pg', 'package.json: test']);
});

test('a package importing its own name does not credit the packages that depend on it', async () => {
  assert.deepEqual(await unused({
    'package.json': json({ workspaces: ['packages/*'] }),
    'packages/ui/package.json': json({ name: '@acme/ui' }),
    'packages/ui/src/index.ts': "import { cn } from '@acme/ui/cn';\nexport const x = cn;\n",
    'packages/billing/package.json': json({ name: '@acme/billing', dependencies: { '@acme/ui': '1.0.0' } }),
    'packages/billing/src/index.ts': 'export const y = 1;\n',
  }), ['packages/billing/package.json: @acme/ui']);
});

test('a node_modules path in a script uses the copy of the package that declares it', async () => {
  assert.deepEqual(await unused({
    'package.json': json({ workspaces: ['packages/*'] }),
    'scripts/build-wasm.js': "const dir = '../node_modules/wasm-lib';\nmodule.exports = dir;\n",
    'packages/a/package.json': json({ name: 'a', dependencies: { 'wasm-lib': '1.0.0', 'other-lib': '1.0.0' } }),
    'packages/a/src/index.ts': 'export const x = 1;\n',
  }), ['packages/a/package.json: other-lib']);
});

test('a style compiler is used by the style files of its package', async () => {
  assert.deepEqual(await unused({
    'package.json': json({ workspaces: ['packages/*'] }),
    'packages/a/package.json': json({ name: 'a', devDependencies: { sass: '1.0.0', less: '1.0.0' } }),
    'packages/a/src/index.ts': 'export const x = 1;\n',
    'packages/a/src/theme.scss': '$c: red;\n',
    'packages/b/package.json': json({ name: 'b', devDependencies: { sass: '1.0.0' } }),
    'packages/b/src/index.ts': 'export const y = 1;\n',
  }), ['packages/a/package.json: less', 'packages/b/package.json: sass']);
});
