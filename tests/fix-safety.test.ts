import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';

/** Cases where `fix --apply` used to leave a project that no longer builds. */

type Files = Record<string, string>;

async function applyFix(files: Files): Promise<{
  read: (name: string) => Promise<string | null>;
  reported: string[];
  skipped: string[];
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-fix-safety-'));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content, 'utf8');
  }
  const scan = await runScan(dir, DEFAULT_CONFIG);
  const reported = scan.findings.map((f) => `${f.ruleId} ${f.file} ${/`([^`]+)`/.exec(f.message)?.[1] ?? ''}`);
  const summary = await runFix(scan, { apply: true, ai: false });
  return {
    read: (name) => readFile(join(dir, name), 'utf8').catch(() => null),
    reported,
    skipped: summary.skipped.map((s) => `${s.ruleId} ${s.file} ${s.reason}`),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

async function withFixed(files: Files, fn: (result: Awaited<ReturnType<typeof applyFix>>) => Promise<void>): Promise<void> {
  const result = await applyFix(files);
  try {
    await fn(result);
  } finally {
    await result.cleanup();
  }
}

async function assertUntouched(result: Awaited<ReturnType<typeof applyFix>>, files: Files, names: string[]): Promise<void> {
  for (const name of names) assert.equal(await result.read(name), files[name], `${name} must stay as it was`);
}

test('keeps an export that a barrel file still re-exports by name', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'app', private: true }),
    'src/index.ts': "import { used } from './barrel';\nconsole.log(used);\n",
    'src/barrel.ts': "export { used, dead, other as renamed } from './actions';\n",
    'src/actions.ts': 'export const used = 1;\nexport const dead = 2;\nexport const other = 3;\n',
  };
  await withFixed(files, async (result) => {
    await assertUntouched(result, files, ['src/actions.ts', 'src/barrel.ts']);
    assert.ok(result.skipped.some((s) => s.includes('src/actions.ts') && s.includes('src/barrel.ts')), result.skipped.join('\n'));
  });
});

test('keeps an export that another file imports then re-exports through a local clause', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'app', private: true }),
    'src/index.ts': "import { used } from './barrel';\nconsole.log(used);\n",
    'src/barrel.ts': "import { used, dead } from './actions';\nexport { used, dead };\n",
    'src/actions.ts': 'export const used = 1;\nexport const dead = 2;\n',
  };
  await withFixed(files, async (result) => {
    await assertUntouched(result, files, ['src/actions.ts', 'src/barrel.ts']);
  });
});

test('counts imports from .vue, .svelte and .astro files', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'app', private: true, dependencies: { dayjs: '1.0.0' } }),
    'src/main.ts': "import App from './App.vue';\nconsole.log(App);\n",
    'src/App.vue': [
      '<template><div>{{ icons.bell }}</div></template>',
      '<script setup lang="ts">',
      "import { login } from './auth';",
      "import Notify from './notifications';",
      "import * as icons from './icons';",
      "import dayjs from 'dayjs';",
      'login(); new Notify(); dayjs();',
      '</script>',
      '',
    ].join('\n'),
    'src/Widget.svelte': "<script>\n  import { format } from './format';\n  format();\n</script>\n",
    'src/Page.astro': "---\nimport { title } from './title';\n---\n<h1>{title}</h1>\n",
    'src/auth.ts': 'export function login() {}\n',
    'src/notifications/index.js': 'export default class Notify {}\n',
    'src/icons.ts': 'export const bell = 1;\n',
    'src/format.ts': 'export function format() {}\n',
    'src/title.ts': "export const title = 'x';\n",
  };
  await withFixed(files, async (result) => {
    await assertUntouched(result, files, [
      'src/auth.ts', 'src/notifications/index.js', 'src/icons.ts', 'src/format.ts', 'src/title.ts', 'package.json',
    ]);
    assert.deepEqual(result.reported.filter((r) => /unused-(file|export)/.test(r)), []);
  });
});

test('keeps Next.js convention files and the exports the framework calls', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'app', private: true, dependencies: { next: '16.0.0' } }),
    'src/proxy.ts': 'export function proxy() {}\nexport const config = { matcher: [] };\n',
    'src/instrumentation.ts': 'export function register() {}\nexport const onRequestError = () => {};\n',
    'instrumentation-client.ts': 'export const onRouterTransitionStart = () => {};\n',
    'src/app/page.tsx': 'export default function Page() { return null; }\n',
  };
  await withFixed(files, async (result) => {
    await assertUntouched(result, files, ['src/proxy.ts', 'src/instrumentation.ts', 'instrumentation-client.ts']);
    assert.deepEqual(result.reported.filter((r) => /unused-(file|export)/.test(r)), []);
  });
});

test('treats every export as used when a dynamic import is consumed with .then', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'app', private: true }),
    'src/index.ts': [
      "import('./qr').then(({ make }) => make('x'));",
      "import('./lazy').catch(() => null);",
      '',
    ].join('\n'),
    'src/qr.ts': 'export const make = (value: string) => value;\n',
    'src/lazy.ts': 'export const lazy = 1;\n',
  };
  await withFixed(files, async (result) => {
    await assertUntouched(result, files, ['src/qr.ts', 'src/lazy.ts']);
  });
});

test('resolves the Docusaurus @site alias to the folder that holds the Docusaurus config', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'repo', private: true, workspaces: ['website'] }),
    'website/package.json': JSON.stringify({ name: 'website', private: true, dependencies: { '@docusaurus/core': '3.0.0' } }),
    'website/docusaurus.config.js': "export default { presets: [] };\n",
    'website/src/pages/index.tsx': "import Hi from '@site/src/components/Hi';\nexport default function Home() { return <Hi />; }\n",
    'website/src/components/Hi.tsx': 'export default function Hi() { return null; }\n',
  };
  await withFixed(files, async (result) => {
    await assertUntouched(result, files, ['website/src/components/Hi.tsx']);
    assert.deepEqual(result.reported.filter((r) => r.includes('website/src/components/Hi.tsx')), []);
  });
});

test('keeps a dependency that netlify.toml loads as a build plugin', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'app', private: true, devDependencies: { '@netlify/plugin-nextjs': '5.0.0' },
    }, null, 2),
    'netlify.toml': '[[plugins]]\n  package = "@netlify/plugin-nextjs"\n',
    'src/index.ts': 'console.log(1);\n',
  };
  await withFixed(files, async (result) => {
    await assertUntouched(result, files, ['package.json']);
  });
});

test('keeps exports that a wildcard "exports" subpath makes importable, even in a private package', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'lib', private: true,
      exports: { './*': { types: './dist/*.d.ts', default: './dist/*.js' } },
    }),
    'src/index.ts': 'console.log(1);\n',
    'src/traditional.ts': 'export function useStoreWithEqualityFn() {}\nexport type WithEqualityFn = () => void;\n',
  };
  await withFixed(files, async (result) => {
    await assertUntouched(result, files, ['src/traditional.ts']);
    assert.ok(result.skipped.some((s) => s.includes('src/traditional.ts') && s.includes('exports')), result.skipped.join('\n'));
  });
});

test('leaves files alone when a symlink is added after the scan', async () => {
  const { symlink } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'unshit-fix-link-'));
  try {
    const files: Files = {
      'package.json': JSON.stringify({ name: 'app', private: true }),
      'src/index.ts': "import { used } from './lib/a';\nconsole.log(used);\n",
      'src/lib/a.ts': 'export const used = 1;\nexport const dead = 2;\n',
    };
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    await symlink(join(dir, 'src/lib'), join(dir, 'alias'), 'dir');
    const summary = await runFix(scan, { apply: true, ai: false });
    assert.equal(await readFile(join(dir, 'src/lib/a.ts'), 'utf8'), files['src/lib/a.ts']);
    assert.ok(summary.skipped.some((s) => s.file === 'src/lib/a.ts'), JSON.stringify(summary.skipped));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
