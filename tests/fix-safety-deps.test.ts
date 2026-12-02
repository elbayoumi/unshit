import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';

type Files = Record<string, string>;

async function applyFix(files: Files): Promise<{
  read: (name: string) => Promise<string | null>;
  reported: string[];
  skipped: string[];
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-fix-safety-deps-'));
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

// ---------------------------------------------------------------------------
// 1. Tool and deployment config files
// ---------------------------------------------------------------------------

test('keeps a dependency referenced in wrangler.toml, while removing an unused dependency', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'cf-worker',
      private: true,
      dependencies: {
        '@cloudflare/kv-asset-handler': '0.3.0',
        'unused-package': '1.0.0',
      },
    }, null, 2),
    'wrangler.toml': 'name = "worker"\nmain = "src/index.ts"\n# Config referencing KV handler\nkv_asset_handler = "@cloudflare/kv-asset-handler"\n',
    'src/index.ts': 'export default { fetch() { return new Response("ok"); } };\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.dependencies['@cloudflare/kv-asset-handler'], '0.3.0', 'kept tool dependency');
    assert.equal(pkg.dependencies['unused-package'], undefined, 'removed truly unused dependency');
    assert.ok(result.reported.some((r) => r.includes('unused-package')), 'reported unused-package');
  });
});

test('keeps a dependency used in a Dockerfile, while removing genuinely unused dependencies', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'srv',
      private: true,
      devDependencies: {
        prisma: '5.0.0',
        'dead-tool': '1.0.0',
      },
    }, null, 2),
    'Dockerfile': 'FROM node:22\nWORKDIR /app\nCOPY . .\nRUN npx prisma generate\nCMD ["node", "dist/index.js"]\n',
    'src/index.ts': 'console.log("ready");\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.devDependencies.prisma, '5.0.0', 'kept Dockerfile tool');
    assert.equal(pkg.devDependencies['dead-tool'], undefined, 'removed dead tool');
    assert.ok(result.reported.some((r) => r.includes('dead-tool')), 'reported dead-tool');
  });
});

test('keeps a dependency invoked in a Procfile, while removing dead dependencies', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'app',
      private: true,
      dependencies: {
        tsx: '4.0.0',
        'dead-lib': '1.0.0',
      },
    }, null, 2),
    'Procfile': 'web: npx tsx src/server.ts\n',
    'src/server.ts': 'console.log("running");\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.dependencies.tsx, '4.0.0', 'kept Procfile runner');
    assert.equal(pkg.dependencies['dead-lib'], undefined, 'removed dead-lib');
  });
});

test('keeps a dependency configured in .gitlab-ci.yml or .circleci/config.yml', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'ci-app',
      private: true,
      devDependencies: {
        '@sentry/cli': '2.0.0',
        'circleci-tool': '1.0.0',
        'completely-unused': '1.0.0',
      },
    }, null, 2),
    '.gitlab-ci.yml': 'stages:\n  - release\nrelease:\n  script:\n    - npx @sentry/cli releases new $CI_COMMIT_SHA\n',
    '.circleci/config.yml': 'version: 2.1\njobs:\n  test:\n    steps:\n      - run: npx circleci-tool check\n',
    'src/index.ts': 'console.log(1);\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.devDependencies['@sentry/cli'], '2.0.0', 'kept gitlab-ci tool');
    assert.equal(pkg.devDependencies['circleci-tool'], '1.0.0', 'kept circleci tool');
    assert.equal(pkg.devDependencies['completely-unused'], undefined, 'removed unused');
  });
});

test('lock files do NOT prevent removal of unused dependencies', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'app',
      private: true,
      dependencies: {
        'dead-dep': '1.0.0',
      },
    }, null, 2),
    'package-lock.json': JSON.stringify({
      name: 'app',
      lockfileVersion: 3,
      packages: {
        'node_modules/dead-dep': { version: '1.0.0' },
      },
    }, null, 2),
    'pnpm-lock.yaml': 'lockfileVersion: 5.4\nspecifiers:\n  dead-dep: 1.0.0\n',
    'yarn.lock': 'dead-dep@1.0.0:\n  version "1.0.0"\n',
    'bun.lock': '{"lockfileVersion":1,"packages":{"dead-dep":["dead-dep@1.0.0",{}]}}',
    'src/index.ts': 'console.log("hello");\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.dependencies['dead-dep'], undefined, 'dead-dep must be removed despite lockfiles');
    assert.ok(result.reported.some((r) => r.includes('dead-dep')), 'reported dead-dep');
  });
});

test('a package mentioned ONLY in comments of a config file is not protected', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'app',
      private: true,
      dependencies: {
        'dead-dep': '1.0.0',
      },
    }, null, 2),
    'netlify.toml': '# Formerly used plugin:\n# package = "dead-dep"\n[[headers]]\n  for = "/*"\n',
    'src/index.ts': 'console.log(1);\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.dependencies['dead-dep'], undefined, 'comment mentions must not protect package');
  });
});

// ---------------------------------------------------------------------------
// 2. Component files (usageSources: .svelte, .astro, .vue)
// ---------------------------------------------------------------------------

test('keeps dependencies imported in .svelte and .astro files', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'site',
      private: true,
      dependencies: {
        clsx: '2.0.0',
        canvasConfetti: '1.0.0',
        'unused-in-components': '1.0.0',
      },
    }, null, 2),
    'src/Button.svelte': '<script>\n  import clsx from "clsx";\n  export let active = false;\n</script>\n<button class={clsx({ active })} />\n',
    'src/Hero.astro': '---\nimport confetti from "canvasConfetti";\n---\n<button onclick="confetti()">Party</button>\n',
    'src/main.ts': 'console.log("app");\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.dependencies.clsx, '2.0.0', 'kept svelte import');
    assert.equal(pkg.dependencies.canvasConfetti, '1.0.0', 'kept astro import');
    assert.equal(pkg.dependencies['unused-in-components'], undefined, 'removed unused');
  });
});

// ---------------------------------------------------------------------------
// 3. Audited fixer safety checks
// ---------------------------------------------------------------------------

test('keeps dependencies referenced by triple-slash directives (/// <reference types="..." />)', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'app',
      private: true,
      devDependencies: {
        'vitest-globals': '1.0.0',
        'unused-types': '1.0.0',
      },
    }, null, 2),
    'src/env.d.ts': '/// <reference types="vitest-globals" />\nexport {};\n',
    'src/index.ts': 'console.log(1);\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.devDependencies['vitest-globals'], '1.0.0', 'kept triple-slash referenced type package');
    assert.equal(pkg.devDependencies['unused-types'], undefined, 'removed unused type package');
  });
});

test('keeps a tool package when its dedicated config file exists even if the file content is empty', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'app',
      private: true,
      devDependencies: {
        xo: '0.50.0',
        'unused-linter': '1.0.0',
      },
    }, null, 2),
    'xo.config.js': 'export default {};\n',
    'src/index.ts': 'console.log(1);\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.devDependencies.xo, '0.50.0', 'kept xo due to xo.config.js');
    assert.equal(pkg.devDependencies['unused-linter'], undefined, 'removed unused linter');
  });
});

test('keeps a package whose binary name differs from the package name and is run in scripts', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'app',
      private: true,
      scripts: {
        release: 'changeset publish',
      },
      devDependencies: {
        '@changesets/cli': '2.27.0',
        'unused-cli': '1.0.0',
      },
    }, null, 2),
    'src/index.ts': 'console.log(1);\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.devDependencies['@changesets/cli'], '2.27.0', 'kept @changesets/cli because changeset binary is run');
    assert.equal(pkg.devDependencies['unused-cli'], undefined, 'removed unused-cli');
  });
});

test('keeps a package configured by top-level key alias in package.json', async () => {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'app',
      private: true,
      remarkConfig: {
        plugins: ['remark-preset-lint-recommended'],
      },
      devDependencies: {
        'remark-cli': '11.0.0',
        'unused-remark-thing': '1.0.0',
      },
    }, null, 2),
    'src/index.ts': 'console.log(1);\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.devDependencies['remark-cli'], '11.0.0', 'kept remark-cli because remarkConfig is present');
    assert.equal(pkg.devDependencies['unused-remark-thing'], undefined, 'removed unused package');
  });
});

// ---------------------------------------------------------------------------
// 4. Mentions that are not use must not protect a package
// ---------------------------------------------------------------------------

test('update-bot configs naming a package do not protect it', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'app', private: true, devDependencies: { 'left-pad': '1.0.0' } }, null, 2),
    'renovate.json': '{"packageRules":[{"matchPackageNames":["left-pad"],"enabled":false}]}',
    '.github/dependabot.yml': 'updates:\n  - ignore:\n      - dependency-name: left-pad\n',
    'src/index.ts': 'console.log(1);\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.devDependencies['left-pad'], undefined);
  });
});

test('another tool\'s config file sharing a word with a scoped name does not protect it', async () => {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'app', private: true, devDependencies: { '@acme/react': '1.0.0', '@acme/node': '1.0.0' } }, null, 2),
    'react-native.config.js': 'module.exports = {};\n',
    '.github/workflows/node.js.yml': 'jobs: {}\n',
    'src/index.ts': 'console.log(1);\n',
  };
  await withFixed(files, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!);
    assert.equal(pkg.devDependencies['@acme/react'], undefined);
    assert.equal(pkg.devDependencies['@acme/node'], undefined);
  });
});

// ---------------------------------------------------------------------------
// 5. Lockfiles are named, never edited
// ---------------------------------------------------------------------------

for (const apply of [false, true]) {
  test(`removing a dependency names the stale lockfile without editing it (apply: ${apply})`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unshit-fix-safety-lock-'));
    try {
      const manifest = JSON.stringify({ name: 'locked', private: true, dependencies: { 'left-pad': '1.3.0' } }, null, 2);
      const lock = 'lockfileVersion: \'9.0\'\n';
      await mkdir(join(dir, 'packages/app'), { recursive: true });
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'root', private: true }, null, 2), 'utf8');
      await writeFile(join(dir, 'pnpm-lock.yaml'), lock, 'utf8');
      await writeFile(join(dir, 'packages/app/package.json'), manifest, 'utf8');
      await writeFile(join(dir, 'packages/app/index.ts'), 'export {};\n', 'utf8');
      const summary = await runFix(await runScan(dir, DEFAULT_CONFIG), { apply, ai: false });
      assert.deepEqual(summary.notes, [
        apply
          ? '`pnpm-lock.yaml` is out of date after removing dependencies: run `pnpm install` and commit the updated lockfile.'
          : '`pnpm-lock.yaml` will be out of date after `--apply` removes dependencies: run `pnpm install` and commit the updated lockfile.',
      ]);
      assert.equal(await readFile(join(dir, 'pnpm-lock.yaml'), 'utf8'), lock);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test('no lockfile note when no dependency is removed or there is no lockfile', async () => {
  for (const dependencies of [{}, { 'left-pad': '1.3.0' }]) {
    const dir = await mkdtemp(join(tmpdir(), 'unshit-fix-safety-lock-'));
    try {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', private: true, dependencies }, null, 2), 'utf8');
      await writeFile(join(dir, 'index.ts'), 'export {};\n', 'utf8');
      const summary = await runFix(await runScan(dir, DEFAULT_CONFIG), { apply: false, ai: false });
      assert.deepEqual(summary.notes, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// Tools that load files and packages without naming them
// ---------------------------------------------------------------------------

const manifest = (fields: Record<string, unknown>): string => JSON.stringify({ name: 'x', private: true, ...fields }, null, 2);
const versions = (...names: string[]): Record<string, string> => Object.fromEntries(names.map((n) => [n, '1.0.0']));
const SOURCE: Files = { 'src/index.ts': 'console.log(1);\n' };

const KEPT: ReadonlyArray<{ title: string; deps: string[]; files: Files }> = [
  {
    title: 'ember-cli-build.js',
    deps: ['ember-cli'],
    files: { 'package.json': manifest({ devDependencies: versions('ember-cli', 'dead-tool'), scripts: { build: 'ember build' } }), 'ember-cli-build.js': 'module.exports = () => 1;\n', ...SOURCE },
  },
  {
    title: 'gatsby-node.ts and its exports',
    deps: ['gatsby'],
    files: { 'package.json': manifest({ dependencies: versions('gatsby', 'dead-tool') }), 'gatsby-node.ts': 'export const createPages = () => {};\n', ...SOURCE },
  },
  {
    title: 'karma.conf.js',
    deps: ['karma'],
    files: { 'package.json': manifest({ devDependencies: versions('karma', 'dead-tool'), scripts: { test: 'ng test' } }), 'karma.conf.js': 'module.exports = () => {};\n', ...SOURCE },
  },
  {
    title: 'a Next.js Pages Router page',
    deps: ['next', 'react', 'react-dom'],
    files: { 'package.json': manifest({ dependencies: versions('next', 'react', 'react-dom', 'dead-tool') }), 'pages/index.tsx': 'export default function Home() { return <div />; }\n' },
  },
  {
    title: 'a nested Next.js route handler',
    deps: ['next', 'react', 'react-dom'],
    files: { 'package.json': manifest({ dependencies: versions('next', 'react', 'react-dom', 'dead-tool') }), 'src/app/api/health/route.ts': 'export function GET() { return new Response(); }\n' },
  },
  {
    title: "the Docusaurus 'classic' preset",
    deps: ['@docusaurus/core', '@docusaurus/preset-classic'],
    files: { 'package.json': manifest({ dependencies: versions('@docusaurus/core', '@docusaurus/preset-classic', 'dead-tool') }), 'docusaurus.config.js': "module.exports = { presets: [['classic', {}]] };\n", ...SOURCE },
  },
  {
    title: 'the istanbul coverage provider',
    deps: ['@vitest/coverage-istanbul'],
    files: { 'package.json': manifest({ devDependencies: versions('vitest', '@vitest/coverage-istanbul', 'dead-tool'), scripts: { test: 'vitest run --coverage' } }), ...SOURCE },
  },
  {
    title: 'coverage enabled in the Vitest config',
    deps: ['@vitest/coverage-v8'],
    files: { 'package.json': manifest({ devDependencies: versions('vitest', '@vitest/coverage-v8', 'dead-tool'), scripts: { test: 'vitest run' } }), 'vitest.config.ts': 'export default { test: { coverage: { enabled: true } } };\n', ...SOURCE },
  },
  {
    title: 'a Prisma schema at the path package.json names',
    deps: ['@prisma/client'],
    files: { 'package.json': manifest({ dependencies: versions('@prisma/client', 'dead-tool'), prisma: { schema: 'db/schema.prisma' } }), 'db/schema.prisma': 'generator client {\n  provider = "prisma-client-js"\n}\n', ...SOURCE },
  },
  {
    title: '.swcrc',
    deps: ['@swc/core'],
    files: { 'package.json': manifest({ devDependencies: versions('@swc/core', 'dead-tool') }), '.swcrc': '{}\n', ...SOURCE },
  },
];

for (const { title, deps, files } of KEPT) {
  test(`fix keeps what ${title} needs, and still removes an unused dependency`, async () => {
    await withFixed(files, async (result) => {
      const pkg = JSON.parse((await result.read('package.json'))!) as Record<string, Record<string, string> | undefined>;
      const declared = { ...pkg.dependencies, ...pkg.devDependencies };
      for (const name of deps) assert.ok(name in declared, `kept ${name}`);
      assert.ok(!('dead-tool' in declared), 'removed the unused dependency');
      for (const [name, content] of Object.entries(files)) {
        if (name !== 'package.json') assert.equal(await result.read(name), content, `left ${name} untouched`);
      }
    });
  });
}

test('fix keeps instrumentation.ts when next is only a peer dependency', async () => {
  const hook = 'export function register() {}\n';
  await withFixed({ 'package.json': manifest({ peerDependencies: { next: '16.0.0' } }), 'instrumentation.ts': hook, ...SOURCE }, async (result) => {
    assert.equal(await result.read('instrumentation.ts'), hook);
  });
});

test('coverage providers and presets with nothing that loads them are still removed', async () => {
  const names = ['@vitest/coverage-istanbul', '@docusaurus/preset-classic', '@swc/core', '@prisma/client'];
  await withFixed({ 'package.json': manifest({ devDependencies: { vitest: '1.0.0', ...versions(...names) }, scripts: { test: 'vitest run' } }), ...SOURCE }, async (result) => {
    const pkg = JSON.parse((await result.read('package.json'))!) as { devDependencies: Record<string, string> };
    for (const name of names) assert.ok(!(name in pkg.devDependencies), `removed ${name}`);
  });
});

test('a schema full of blank lines does not stall the Prisma check', { timeout: 20000 }, async () => {
  const started = Date.now();
  await withFixed({ 'package.json': manifest({ dependencies: versions('@prisma/client') }), 'prisma/schema.prisma': '\n'.repeat(120_000), ...SOURCE }, async () => {});
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started}ms`);
});
