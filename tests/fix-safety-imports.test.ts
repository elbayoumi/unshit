import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import type { UnshitConfig } from '../src/contracts.js';
import { runFix } from '../src/core/fixer.js';
import { buildImportGraph } from '../src/core/import-graph.js';
import { runScan } from '../src/core/scanner.js';

type Files = Record<string, string>;

async function withFixed(
  files: Files,
  fn: (result: {
    dir: string;
    scan: Awaited<ReturnType<typeof runScan>>;
    read: (name: string) => Promise<string | null>;
    reported: string[];
  }) => Promise<void>,
  config: UnshitConfig = DEFAULT_CONFIG,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-fix-safety-imports-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const scan = await runScan(dir, config, [], { noCache: true });
    const reported = scan.findings.map((f) => `${f.ruleId} ${f.file} ${/`([^`]+)`/.exec(f.message)?.[1] ?? ''}`);
    await runFix(scan, { apply: true, ai: false });
    await fn({
      dir,
      scan,
      read: (name) => readFile(join(dir, name), 'utf8').catch(() => null),
      reported,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// `.vue` and `.svelte` are scanned by default. Leaving them out reads them as usage-only sources.
const USAGE_ONLY_COMPONENTS: UnshitConfig = {
  ...DEFAULT_CONFIG,
  include: DEFAULT_CONFIG.include.filter((ext) => ext !== '.vue' && ext !== '.svelte'),
};

for (const [label, componentConfig] of [
  ['default config', DEFAULT_CONFIG],
  ['components as usage-only sources', USAGE_ONLY_COMPONENTS],
] as const) {
  test(`component imports (all forms) keep targets alive while genuinely dead exports and files are removed (${label})`, async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'web-app', private: true }),
    'src/boot.ts': "import Root from './Root.vue';\nconsole.log(Root);\n",
    'src/Root.vue': [
      '<template><div>{{ palette.primary }}</div></template>',
      '<script setup lang="ts">',
      "import type { ThemeCfg } from './theme-types';",
      "import { computeLayout } from './layout';",
      "import * as palette from './palette';",
      "import './register-globals';",
      "const loadChart = () => import('./chart-loader');",
      'const cfg: ThemeCfg = { dark: true };',
      'computeLayout(cfg); loadChart();',
      '</script>',
      '<script>',
      'export const vueComponentOption = 1;',
      '</script>',
    ].join('\n'),
    'src/Badge.svelte': [
      '<script lang="ts">',
      "  import BadgeCore from './badge-core';",
      "  export { shareToken } from './tokens';",
      '  export let label = "ok";',
      '  new BadgeCore(label);',
      '</script>',
      '<p>{label}</p>',
    ].join('\n'),
    'src/Landing.astro': [
      '---',
      "import { heroCopy } from './hero';",
      "const legacy = require('./legacy-util');",
      '---',
      '<section>{heroCopy}{legacy}</section>',
    ].join('\n'),
    'src/theme-types.ts': 'export interface ThemeCfg { dark: boolean }\nexport interface DeadCfg { unused: boolean }\n',
    'src/layout.ts': 'export function computeLayout(_c: unknown) {}\nexport function unusedLayout() {}\n',
    'src/palette.ts': 'export const primary = "#111";\nexport const deadSwatch = "#999";\n',
    'src/register-globals.ts': 'globalThis.name = "ready";\n',
    'src/chart-loader.ts': 'export const renderChart = () => 1;\n',
    'src/badge-core/index.ts': 'export default class BadgeCore { constructor(public s: string) {} }\n',
    'src/tokens.ts': 'export const shareToken = "tok";\nexport const deadToken = "dead";\n',
    'src/hero.ts': 'export const heroCopy = "hi";\n',
    'src/legacy-util.js': 'module.exports = { ok: true };\n',
    'src/completely-unused.ts': 'export const orphan = 1;\n',
  };

  await withFixed(files, async ({ read, reported, scan }) => {
    for (const keep of [
      'src/Root.vue',
      'src/Badge.svelte',
      'src/Landing.astro',
      'src/register-globals.ts',
      'src/chart-loader.ts',
      'src/badge-core/index.ts',
      'src/hero.ts',
      'src/legacy-util.js',
    ]) {
      assert.equal(await read(keep), files[keep], `${keep} must remain untouched`);
    }

    // Components must never be reported themselves.
    assert.equal(
      reported.filter((r) => /\.(?:vue|svelte|astro)\b/.test(r)).length,
      0,
      `components must not be reported: ${reported.join('\n')}`,
    );

    // Import graph records incoming usage from usageSources without putting them in graph.nodes.
    const graph = buildImportGraph({
      rootDir: scan.rootDir,
      config: scan.config,
      files: scan.files,
      manifests: scan.manifests,
      usageSources: scan.usageSources,
    });
    assert.ok(graph.incomingOf('src/layout.ts').includes('src/Root.vue'));
    assert.ok(graph.incomingOf('src/hero.ts').includes('src/Landing.astro'));
    assert.equal(graph.nodes.includes('src/Root.vue'), componentConfig.include.includes('.vue'));

    // Negative cases: genuinely dead exports and orphan file are still reported and fixed.
    assert.equal(await read('src/completely-unused.ts'), null, 'orphan file must be deleted');
    assert.equal(await read('src/layout.ts'), 'export function computeLayout(_c: unknown) {}\nfunction unusedLayout() {}\n');
    assert.equal(await read('src/palette.ts'), 'export const primary = "#111";\nconst deadSwatch = "#999";\n');
    assert.equal(await read('src/tokens.ts'), 'export const shareToken = "tok";\nconst deadToken = "dead";\n');
    assert.equal(await read('src/theme-types.ts'), 'export interface ThemeCfg { dark: boolean }\ninterface DeadCfg { unused: boolean }\n');
  }, componentConfig);
});
}

test('components included in config.include count imports and are never reported or modified', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'included-components', private: true }),
    'src/main.ts': "import View from './View.astro';\nconsole.log(View);\n",
    'src/View.astro': [
      '---',
      "import { bannerText } from './banner';",
      '---',
      '<script>',
      "  import { track } from './analytics';",
      '  track();',
      '</script>',
      '<h1>{bannerText}</h1>',
    ].join('\n'),
    'src/Panel.vue': [
      '<template><div>{{ store.count }}</div></template>',
      '<script setup lang="ts">',
      "import * as store from './store';",
      '</script>',
    ].join('\n'),
    'src/banner.ts': 'export const bannerText = "welcome";\nexport const deadBanner = "bye";\n',
    'src/analytics.ts': 'export function track() {}\n',
    'src/store.ts': 'export const count = 0;\nexport const deadCount = 1;\n',
    'src/unused.ts': 'export const dead = true;\n',
  };

  const config: UnshitConfig = {
    ...DEFAULT_CONFIG,
    include: [...DEFAULT_CONFIG.include, '.vue', '.svelte', '.astro'],
  };

  await withFixed(files, async ({ read, reported, scan }) => {
    assert.equal(await read('src/View.astro'), files['src/View.astro']);
    assert.equal(await read('src/Panel.vue'), files['src/Panel.vue']);
    assert.equal(await read('src/analytics.ts'), files['src/analytics.ts']);
    assert.equal(reported.filter((r) => /\.(?:vue|astro)\b/.test(r)).length, 0);

    const graph = buildImportGraph({
      rootDir: scan.rootDir,
      config: scan.config,
      files: scan.files,
      manifests: scan.manifests,
      usageSources: scan.usageSources,
    });
    assert.deepEqual(graph.outgoingOf('src/View.astro').sort(), ['src/analytics.ts', 'src/banner.ts']);

    // Negative cases: unused exports & orphan file still removed.
    assert.equal(await read('src/unused.ts'), null);
    assert.equal(await read('src/banner.ts'), 'export const bannerText = "welcome";\nconst deadBanner = "bye";\n');
    assert.equal(await read('src/store.ts'), 'export const count = 0;\nconst deadCount = 1;\n');
  }, config);
});

test('Docusaurus @site alias resolves to nearest config dir (including .mdx and docs/*.md) without protecting dead code', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'mono', private: true, workspaces: ['apps/*'] }),
    'apps/portal/package.json': JSON.stringify({ name: 'portal', private: true, dependencies: { '@docusaurus/core': '3.0.0' } }),
    'apps/portal/docusaurus.config.ts': 'export default { title: "Portal" };\n',
    'apps/portal/src/pages/home.tsx': [
      "import { Card } from '@site/src/ui/Card';",
      "import { formatDate } from '@site/src/utils/fmt';",
      'export default function Home() { return Card(formatDate()); }',
    ].join('\n'),
    'apps/portal/docs/intro.mdx': [
      '---',
      'title: Intro',
      '---',
      "import DocCallout from '@site/src/components/DocCallout';",
      "import { SideNote } from '../src/components/SideNote';",
      '',
      '```tsx',
      "import IgnoredInFence from '@site/src/components/FakeInFence';",
      '```',
      '',
      '<DocCallout /><SideNote />',
    ].join('\n'),
    'apps/portal/docs/guide.md': [
      "import MdTip from '@site/src/components/MdTip';",
      '',
      'Use <MdTip /> here.',
    ].join('\n'),
    'apps/portal/src/ui/Card/index.tsx': 'export function Card(x: string) { return x; }\n',
    'apps/portal/src/utils/fmt.ts': 'export function formatDate() { return "today"; }\nexport const deadFmt = 42;\n',
    'apps/portal/src/components/DocCallout.tsx': 'export default function DocCallout() { return null; }\n',
    'apps/portal/src/components/SideNote.tsx': 'export function SideNote() { return null; }\n',
    'apps/portal/src/components/MdTip.tsx': 'export default function MdTip() { return null; }\n',
    'apps/portal/src/components/FakeInFence.tsx': 'export default function FakeInFence() { return null; }\n',
    'apps/portal/src/components/Ghost.tsx': 'export default function Ghost() { return null; }\n',
    'apps/guide/package.json': JSON.stringify({ name: 'guide', private: true, dependencies: { '@docusaurus/core': '3.0.0' } }),
    'apps/guide/docusaurus.config.mts': 'export default { title: "Guide" };\n',
    'apps/guide/src/pages/index.tsx': [
      "import Banner from '@site/src/ui/Banner';",
      'export default function Index() { return Banner(); }',
    ].join('\n'),
    'apps/guide/src/ui/Banner.tsx': 'export default function Banner() { return null; }\n',
    'apps/guide/src/ui/UnusedBanner.tsx': 'export default function UnusedBanner() { return null; }\n',
  };

  await withFixed(files, async ({ read, reported }) => {
    for (const keep of [
      'apps/portal/src/ui/Card/index.tsx',
      'apps/portal/src/components/DocCallout.tsx',
      'apps/portal/src/components/SideNote.tsx',
      'apps/portal/src/components/MdTip.tsx',
      'apps/guide/src/ui/Banner.tsx',
      'apps/portal/docs/intro.mdx',
      'apps/portal/docs/guide.md',
    ]) {
      assert.equal(await read(keep), files[keep], `${keep} must stay untouched`);
      assert.equal(reported.filter((r) => r.includes(keep)).length, 0, `${keep} must not be reported`);
    }

    // Negative cases: fenced-code-only import, genuinely unused components, and unused export are still removed.
    assert.equal(await read('apps/portal/src/components/FakeInFence.tsx'), null);
    assert.equal(await read('apps/portal/src/components/Ghost.tsx'), null);
    assert.equal(await read('apps/guide/src/ui/UnusedBanner.tsx'), null);
    assert.equal(await read('apps/portal/src/utils/fmt.ts'), 'export function formatDate() { return "today"; }\nconst deadFmt = 42;\n');
  });
});

test('scanned .mdx/.md files in config.include resolve @site imports without being reported themselves', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'site', private: true }),
    'docusaurus.config.mjs': 'export default {};\n',
    'blog/post.mdx': "import Widget from '@site/src/components/Widget';\n\n<Widget />\n",
    'src/components/Widget.tsx': 'export default function Widget() { return null; }\n',
    'src/components/DeadWidget.tsx': 'export default function DeadWidget() { return null; }\n',
  };

  const config: UnshitConfig = {
    ...DEFAULT_CONFIG,
    include: [...DEFAULT_CONFIG.include, '.mdx', '.md'],
  };

  await withFixed(files, async ({ read, scan }) => {
    assert.equal(await read('blog/post.mdx'), files['blog/post.mdx']);
    assert.equal(await read('src/components/Widget.tsx'), files['src/components/Widget.tsx']);
    const deadFindings = scan.findings
      .filter((f) => /unused-(?:file|export)/.test(f.ruleId))
      .map((f) => f.file);
    assert.ok(!deadFindings.includes('blog/post.mdx'));
    assert.ok(!deadFindings.includes('src/components/Widget.tsx'));
    assert.equal(await read('src/components/DeadWidget.tsx'), null);
  }, config);
});

test('a component <script src> keeps the whole referenced module', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'vue-src', private: true }, null, 2),
    'src/main.ts': "import A from './A.vue';\nimport B from './B.vue';\nconsole.log(A, B);\n",
    'src/A.vue': '<template><div/></template>\n<script src="./a-logic.ts" lang="ts"></script>\n',
    'src/B.vue': "<template><div/></template>\n<script lang='ts' src='./b-logic.ts' />\n",
    'src/a-logic.ts': "export const helperA = 1;\nexport default { name: 'A' };\n",
    'src/b-logic.ts': "export default { name: 'B' };\n",
    'src/orphan.ts': 'export const orphan = 1;\n',
  };
  await withFixed(files, async ({ read }) => {
    assert.equal(await read('src/a-logic.ts'), files['src/a-logic.ts']);
    assert.equal(await read('src/b-logic.ts'), files['src/b-logic.ts']);
    assert.equal(await read('src/orphan.ts'), null, 'control: a real orphan is still deleted');
  });
});

test('co-located components in an excluded Docusaurus docs/ keep their imports alive', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'site', private: true }, null, 2),
    'docusaurus.config.js': 'module.exports = {};\n',
    'docs/intro.mdx': "import Demo from './Demo';\n\n<Demo />\n",
    'docs/Demo.tsx': "import { helper } from '../src/helper';\nexport default function Demo() { return helper(); }\n",
    'src/helper.ts': 'export function helper() { return null; }\n',
    'src/orphan.ts': 'export const orphan = 1;\n',
  };
  await withFixed(files, async ({ read, reported }) => {
    assert.equal(await read('src/helper.ts'), files['src/helper.ts']);
    assert.equal(await read('docs/Demo.tsx'), files['docs/Demo.tsx']);
    assert.ok(!reported.some((r) => r.includes(' docs/')), 'excluded docs/ files are never reported on');
    assert.equal(await read('src/orphan.ts'), null, 'control: a real orphan is still deleted');
  });
});

test('the Docusaurus @site alias is not reported as an unlisted package', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'root', private: true }, null, 2),
    'website/docusaurus.config.js': 'module.exports = {};\n',
    'website/src/pages/index.tsx': "import { helper } from '@site/src/helper';\nimport x from 'not-declared';\nexport default function Home() { return helper(x); }\n",
    'website/src/helper.ts': 'export function helper(v: unknown) { return v; }\n',
    'tools/run.ts': "import y from '@site/other';\nconsole.log(y);\n",
  };
  await withFixed(files, async ({ reported }) => {
    const unlisted = reported.filter((r) => r.startsWith('deps/unlisted-dependency'));
    assert.deepEqual(unlisted.sort(), [
      'deps/unlisted-dependency tools/run.ts @site/other',
      'deps/unlisted-dependency website/src/pages/index.tsx not-declared',
    ]);
  });
});
