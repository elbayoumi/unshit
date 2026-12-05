// Cases found by running the published CLI on public repositories without installed dependencies.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

async function scan(files: Record<string, string>, rule = 'deps/unused-dependency'): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-deps-oss-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const result = await runScan(dir, { ...DEFAULT_CONFIG }, [], { noCache: true });
    return result.findings.filter((f) => f.ruleId === rule).map((f) => f.evidence ?? '').sort();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const pkg = (deps: Record<string, string>, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ name: 'demo', devDependencies: deps, ...extra }, null, 2);

const MAIN = { 'src/main.ts': 'export const a = 1;\n' };

test('a script running a known binary uses its package without node_modules', async () => {
  const unused = await scan({
    ...MAIN,
    'package.json': pkg({ '@svgr/cli': '1', 'never-used': '1' }, { scripts: { icons: 'svgr ./assets --out-dir src/svg' } }),
  });
  assert.deepEqual(unused, ['never-used']);
});

test('a binary run by a workflow or composite action uses its package', async () => {
  for (const file of ['.github/workflows/ci.yml', '.github/actions/perf/action.yml']) {
    const unused = await scan({
      ...MAIN,
      'package.json': pkg({ '@typescript/native-preview': '1', 'never-used': '1' }),
      [file]: 'steps:\n  - run: |\n      bun tsgo -p tsconfig.json | cat\n',
    });
    assert.deepEqual(unused, ['never-used'], file);
  }
});

test('a quoted run value still runs its binary', async () => {
  for (const run of ["'bun tsgo -p tsconfig.json'", '"tsgo --noEmit" # types']) {
    const unused = await scan({
      ...MAIN,
      'package.json': pkg({ '@typescript/native-preview': '1' }),
      '.github/workflows/ci.yml': `steps:\n  - run: ${run}\n`,
    });
    assert.deepEqual(unused, [], run);
  }
});

test('a workflow step merely named after a binary does not use its package', async () => {
  const unused = await scan({
    ...MAIN,
    'package.json': pkg({ '@typescript/native-preview': '1' }),
    '.github/workflows/ci.yml': 'steps:\n  - name: compare tsgo timings\n    run: echo tsgo\n',
  });
  assert.deepEqual(unused, ['@typescript/native-preview']);
});

test('a shared config named by a tool key in package.json is used; an override entry is not', async () => {
  const unused = await scan({
    ...MAIN,
    'package.json': pkg(
      { '@acme/prettier-config': '1', 'never-used': '1' },
      { prettier: '@acme/prettier-config', pnpm: { overrides: { 'never-used': '2' } } },
    ),
  });
  assert.deepEqual(unused, ['never-used']);
});

test('an import from a config file in a dot directory counts as use', async () => {
  const unused = await scan({
    ...MAIN,
    'package.json': pkg({ '@acme/i18n-cli': '1', 'never-used': '1' }),
    '.acme/config.ts': "import { defineConfig } from '@acme/i18n-cli';\n// import 'never-used';\nexport default defineConfig({});\n",
  });
  assert.deepEqual(unused, ['never-used']);
});

test('workbox-window is used when the app imports a vite-plugin-pwa register module', async () => {
  const files = { 'package.json': pkg({ 'workbox-window': '1' }) };
  assert.deepEqual(await scan({ ...files, 'src/main.ts': "import { registerSW } from 'virtual:pwa-register';\nregisterSW();\n" }), []);
  assert.deepEqual(await scan({ ...files, ...MAIN }), ['workbox-window']);
});

test('virtual: modules are not unlisted packages', async () => {
  const unlisted = await scan({
    'package.json': pkg({}),
    'src/main.ts': "import 'virtual:pwa-register';\nimport 'left-pad';\n",
  }, 'deps/unlisted-dependency');
  assert.deepEqual(unlisted, ["import 'left-pad'"]);
});

test('Docusaurus virtual modules are skipped only inside a Docusaurus site', async () => {
  const source = [
    "import Link from '@docusaurus/Link';",
    "import Layout from '@theme/Layout';",
    "import Original from '@theme-original/MDXComponents';",
    "import common from '@docusaurus/theme-common';",
    'export default [Link, Layout, Original, common];',
  ].join('\n');
  const inside = await scan({
    'package.json': pkg({ '@docusaurus/core': '1' }),
    'docusaurus.config.js': 'module.exports = {};\n',
    'src/page.tsx': source,
  }, 'deps/unlisted-dependency');
  assert.deepEqual(inside, ["import '@docusaurus/theme-common'"]);
  const outside = await scan({ 'package.json': pkg({}), 'src/page.tsx': source }, 'deps/unlisted-dependency');
  assert.equal(outside.length, 4);
});
