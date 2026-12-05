import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import type { UnshitConfig } from '../src/contracts.js';
import { runScan } from '../src/core/scanner.js';

const RULE = 'deps/unused-dependency';

async function scanProject(
  files: Record<string, string>,
  config: Partial<UnshitConfig> = {},
): Promise<{ unused: string[]; scanned: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-deps-r19-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const scan = await runScan(dir, { ...DEFAULT_CONFIG, ...config }, [], { noCache: true });
    return {
      unused: scan.findings.filter((f) => f.ruleId === RULE).map((f) => `${f.file}:${f.evidence}`).sort(),
      scanned: scan.files.map((f) => f.relPath).sort(),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function pkg(deps: Record<string, string>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ name: 'demo', dependencies: deps, ...extra }, null, 2);
}

/* ---------------------------- usage-only sources ---------------------------- */

test('an import in a .vue script block counts as use; a commented-out one does not', async () => {
  const { unused, scanned } = await scanProject({
    'package.json': pkg({ 'vue-qrcode': '1.0.0', 'left-pad': '1.0.0' }),
    'src/main.ts': 'export const a = 1;\n',
    'src/App.vue': [
      '<template><div>left-pad</div></template>',
      '<script setup lang="ts">',
      "import QrCode from 'vue-qrcode';",
      "// import pad from 'left-pad';",
      'export default { QrCode };',
      '</script>',
    ].join('\n'),
  }, { include: ['.ts'] });
  assert.deepEqual(unused, ['package.json:left-pad']);
  assert.deepEqual(scanned, ['src/main.ts'], '.vue files stay out of the scanned sources');
});

test('imports in Svelte scripts and Astro frontmatter count as use', async () => {
  const { unused } = await scanProject({
    'package.json': pkg({ 'svelte-dep': '1.0.0', 'astro-dep': '1.0.0', 'unused-dep': '1.0.0' }),
    'src/main.ts': 'export const a = 1;\n',
    'src/Widget.svelte': "<script>\n  import x from 'svelte-dep';\n</script>\n<p>{x}</p>\n",
    'src/pages/index.astro': "---\nimport y from 'astro-dep';\n---\n<p>{y}</p>\n",
  });
  assert.deepEqual(unused, ['package.json:unused-dep']);
});

test('a require() in a file ending with a sourceMappingURL comment counts as use', async () => {
  const { unused, scanned } = await scanProject({
    'package.json': pkg({ 'dev-null': '1.0.0', 'never-used': '1.0.0' }),
    'src/main.ts': 'export const a = 1;\n',
    'lib/client.js': "'use strict';\nconst devnull = require('dev-null');\nmodule.exports = devnull;\n//# sourceMappingURL=client.js.map\n",
  });
  assert.deepEqual(unused, ['package.json:never-used']);
  assert.deepEqual(scanned, ['src/main.ts'], 'compiled bundles stay out of the scanned sources');
});

/* ---------------------------- storage exclude ---------------------------- */

test('the default storage exclude covers only the root storage/ directory', async () => {
  const { unused, scanned } = await scanProject({
    'package.json': pkg({ '@aws-sdk/client-s3': '3.0.0' }),
    'src/lib/storage/s3.ts': "import { S3Client } from '@aws-sdk/client-s3';\nexport const c = new S3Client({});\n",
    'storage/framework/cache.js': 'export const cached = 1;\n',
  });
  assert.deepEqual(unused, []);
  assert.deepEqual(scanned, ['src/lib/storage/s3.ts']);
});

test('a user-configured bare exclude still matches the name at any depth', async () => {
  const { scanned } = await scanProject({
    'package.json': pkg({}),
    'src/lib/storage/s3.ts': 'export const c = 1;\n',
    'src/main.ts': 'export const a = 1;\n',
  }, { exclude: ['node_modules', 'storage'] });
  assert.deepEqual(scanned, ['src/main.ts']);
});

test('a leading slash anchors a user exclude to the root', async () => {
  const { scanned } = await scanProject({
    'package.json': pkg({}),
    'gen/a.ts': 'export const a = 1;\n',
    'src/gen/b.ts': 'export const b = 1;\n',
  }, { exclude: ['node_modules', '/gen'] });
  assert.deepEqual(scanned, ['src/gen/b.ts']);
});

/* ---------------------------- peer dependencies ---------------------------- */

function installed(name: string, manifest: Record<string, unknown>, entry?: [string, string]): Record<string, string> {
  const out: Record<string, string> = {
    [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', ...manifest }),
  };
  if (entry) out[`node_modules/${name}/${entry[0]}`] = entry[1];
  return out;
}

test('a required peer of a used dependency counts as use', async () => {
  const { unused } = await scanProject({
    'package.json': pkg({ 'qr-vue': '1.0.0', qrcode: '1.0.0', 'left-pad': '1.0.0' }),
    'src/main.ts': "import Qr from 'qr-vue';\nexport const q = Qr;\n",
    ...installed('qr-vue', { peerDependencies: { qrcode: '^1.0.0' } }),
  });
  assert.deepEqual(unused, ['package.json:left-pad']);
});

test('a peer of an unused dependency is not credited, and nothing is credited without node_modules', async () => {
  const withInstall = await scanProject({
    'package.json': pkg({ 'qr-vue': '1.0.0', qrcode: '1.0.0' }),
    'src/main.ts': 'export const a = 1;\n',
    ...installed('qr-vue', { peerDependencies: { qrcode: '^1.0.0' } }),
  });
  assert.deepEqual(withInstall.unused, ['package.json:qr-vue', 'package.json:qrcode']);
  const noInstall = await scanProject({
    'package.json': pkg({ 'qr-vue': '1.0.0', qrcode: '1.0.0' }),
    'src/main.ts': "import Qr from 'qr-vue';\nexport const q = Qr;\n",
  });
  assert.deepEqual(noInstall.unused, ['package.json:qrcode']);
});

test('an optional peer needs evidence: an import in the entry file or matching style files', async () => {
  const optional = { optional: true };
  const { unused } = await scanProject({
    'package.json': pkg({ bundler: '1.0.0', minifier: '1.0.0', validator: '1.0.0', 'sass-embedded': '1.0.0', less: '1.0.0' }),
    'src/main.ts': "import b from 'bundler';\nexport const x = b;\n",
    'src/theme.scss': '$c: red;\n',
    ...installed('bundler', {
      module: 'dist/index.js',
      main: 'dist/index.cjs',
      peerDependencies: { minifier: '*', validator: '*', 'sass-embedded': '*', less: '*' },
      peerDependenciesMeta: { minifier: optional, validator: optional, 'sass-embedded': optional, less: optional },
    }, ['dist/index.js', "import { v } from 'validator/schema';\nexport default v;\n"]),
  });
  assert.deepEqual(unused, ['package.json:less', 'package.json:minifier']);
});

test('peer credit cascades and covers @types packages', async () => {
  const { unused } = await scanProject({
    'package.json': pkg({ 'ui-kit': '1.0.0', 'react-dom': '18.0.0', '@types/react-dom': '18.0.0', 'kit-core': '1.0.0', 'kit-icons': '1.0.0' }),
    'src/main.ts': "import k from 'ui-kit';\nexport const x = k;\n",
    ...installed('ui-kit', { peerDependencies: { '@types/react-dom': '*', 'kit-core': '*' } }),
    ...installed('kit-core', { peerDependencies: { 'react-dom': '*' } }),
  });
  assert.deepEqual(unused, ['package.json:kit-icons']);
});

test('@types for a package credited only as a peer stays unused', async () => {
  const { unused } = await scanProject({
    'package.json': pkg({ framework: '1.0.0', 'react-dom': '18.0.0', '@types/react-dom': '18.0.0' }),
    'src/main.ts': "import f from 'framework';\nexport const x = f;\n",
    ...installed('framework', { peerDependencies: { 'react-dom': '*' } }),
  });
  assert.deepEqual(unused, ['package.json:@types/react-dom']);
});
