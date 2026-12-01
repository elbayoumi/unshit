import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';

/* Breakages found by running `fix --apply` on copies of real projects. */

async function withTempProject(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-realworld-'));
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

async function plan(dir: string) {
  const scan = await runScan(dir, DEFAULT_CONFIG);
  return runFix(scan, { apply: false, ai: false });
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);

const flaggedDeps = async (dir: string): Promise<string[]> => {
  const scan = await runScan(dir, DEFAULT_CONFIG);
  return scan.findings
    .filter((f) => f.ruleId === 'deps/unused-dependency')
    .map((f) => /["'`]((?:@[\w.-]+\/)?[\w.-]+)["'`]/.exec(f.message)?.[1] ?? f.message)
    .sort();
};

// Which of two same-stem files a bundler loads depends on its extension order.
for (const spec of ['@site/src/components/Home', './components/Home']) {
  test(`neither of two files one specifier could mean is deleted (${spec})`, async () => {
    const root = spec.startsWith('@site/') ? '' : 'src/';
    await withTempProject({
      'package.json': json({ name: 'a', dependencies: { '@docusaurus/core': '2.2.0' } }),
      'docusaurus.config.js': 'module.exports = {};\n',
      [`${root || 'src/'}pages/index.tsx`]: `import Home from '${spec.startsWith('.') ? '../components/Home' : spec}';\nexport default Home;\n`,
      'src/components/Home/index.js': 'export default function Home() { return "real"; }\n',
      'src/components/Home/index.tsx': 'export default function Home() { return "template"; }\n',
      'src/components/Gone.tsx': 'export default function Gone() { return null; }\n',
    }, async (dir) => {
      const { deletions } = await plan(dir);
      assert.deepEqual(deletions, ['src/components/Gone.tsx']);
    });
  });
}

test('standalone scripts and test workspace files are not deleted', async () => {
  await withTempProject({
    'package.json': json({ name: 'a' }),
    'src/index.ts': 'export const a = 1;\n',
    'extra/shebang.js': '#!/usr/bin/env node\nconsole.log(1);\n',
    'extra/argv.js': 'const target = process.argv[2];\nconsole.log(target);\n',
    'extra/builtin-require.js': "const fs = require('fs');\nfs.writeFileSync('out.txt', 'x');\n",
    'extra/builtin-import.mjs': "import { rmSync } from 'node:fs';\nrmSync('tmp', { force: true });\n",
    'vitest.workspace.ts': 'export default ["packages/*/vitest.config.mts"];\n',
    'src/orphan.ts': 'const orphan = 2;\nconsole.log(orphan);\n',
  }, async (dir) => {
    const { deletions } = await plan(dir);
    assert.deepEqual(deletions, ['src/orphan.ts']);
  });
});

const depCases: { title: string; files: Record<string, string>; dev: Record<string, string>; kept: string[] }[] = [
  {
    title: '@prisma/client with a client generator in a schema',
    files: { 'prisma/schema.prisma': 'generator client {\n  provider = "prisma-client"\n  output = "../generated"\n}\n' },
    dev: { '@prisma/client': '7.0.0' },
    kept: ['@prisma/client'],
  },
  {
    title: 'size-limit plugins with a size-limit config',
    files: { '.size-limit.json': '[{ "path": "dist/index.js" }]\n' },
    dev: { '@size-limit/preset-big-lib': '9.0.0' },
    kept: ['@size-limit/preset-big-lib'],
  },
  {
    title: 'lint-staged with its own config file',
    files: { '.lintstagedrc.js': 'module.exports = {};\n' },
    dev: { 'lint-staged': '15.0.0' },
    kept: ['lint-staged'],
  },
  {
    title: '@react-email/ui next to react-email',
    files: {},
    dev: { 'react-email': '6.0.0', '@react-email/ui': '6.0.0' },
    kept: ['@react-email/ui', 'react-email'],
  },
];

for (const { title, files, dev, kept } of depCases) {
  const base = (devDependencies: Record<string, string>) => ({
    'package.json': json({ name: 'a', scripts: { dev: 'email dev', prepare: 'react-email dev' }, devDependencies }),
    'src/index.ts': 'export const a = 1;\n',
  });
  test(`keeps ${title}`, async () => {
    await withTempProject({ ...base({ ...dev, 'left-pad': '1.0.0' }), ...files }, async (dir) => {
      const flagged = await flaggedDeps(dir);
      assert.ok(flagged.includes('left-pad'), `control not flagged: ${flagged.join()}`);
      for (const name of kept) assert.ok(!flagged.includes(name), `${name} flagged`);
    });
  });
}

test('without the config or companion, the same packages are still unused', async () => {
  await withTempProject({
    'package.json': json({ name: 'a', devDependencies: {
      '@prisma/client': '7.0.0', '@size-limit/preset-big-lib': '9.0.0', '@react-email/ui': '6.0.0',
    } }),
    'src/index.ts': 'export const a = 1;\n',
    // A generator for another language does not need the JavaScript client.
    'prisma/schema.prisma': 'generator client {\n  provider = "prisma-client-py"\n}\n',
  }, async (dir) => {
    assert.deepEqual(await flaggedDeps(dir), ['@prisma/client', '@react-email/ui', '@size-limit/preset-big-lib']);
  });
});

test('@types/x stays while x is declared and stays, and goes with it', async () => {
  await withTempProject({
    'package.json': json({
      name: 'a',
      scripts: { start: 'react-dom' },
      dependencies: { 'react-dom': '19.0.0', 'left-pad': '1.0.0' },
      devDependencies: { '@types/react-dom': '19.0.0', '@types/left-pad': '1.0.0', '@types/orphaned': '1.0.0' },
    }),
    'src/index.ts': 'export const a = 1;\n',
  }, async (dir) => {
    const flagged = await flaggedDeps(dir);
    assert.ok(!flagged.includes('@types/react-dom'), flagged.join());
    assert.ok(flagged.includes('left-pad') && flagged.includes('@types/left-pad'), flagged.join());
  });
});

const gone = 'export function gone() { return 1; }\n';

for (const root of ['', 'src/']) {
  test(`files Next.js loads by name are kept (root "${root}")`, async () => {
    await withTempProject({
      'package.json': json({ name: 'a', dependencies: { 'left-pad': '1.0.0', next: '16.0.0', react: '19.0.0' } }),
      [`${root}app/page.tsx`]: 'export default function Page() { return null; }\n',
      [`${root}proxy.ts`]: 'export function proxy() {}\n',
      [`${root}instrumentation.ts`]: 'export function register() {}\n',
      [`${root}instrumentation-client.ts`]: 'export const onRouterTransitionStart = () => {};\n',
      'src/orphan.ts': gone,
    }, async (dir) => {
      assert.deepEqual((await plan(dir)).deletions, ['src/orphan.ts']);
      assert.deepEqual(await flaggedDeps(dir), ['left-pad']);
    });
  });
}

test('a Docusaurus site keeps its core package and React', async () => {
  await withTempProject({
    'package.json': json({ name: 'a', dependencies: { '@docusaurus/core': '3.0.0', 'left-pad': '1.0.0', react: '19.0.0', 'react-dom': '19.0.0' } }),
    'docusaurus.config.js': 'module.exports = {};\n',
    'src/pages/index.js': 'export default function Page() { return null; }\n',
  }, async (dir) => {
    assert.deepEqual(await flaggedDeps(dir), ['left-pad']);
  });
});

test('next is still unused in a project with nothing Next.js would load', async () => {
  await withTempProject({
    'package.json': json({ name: 'a', dependencies: { next: '16.0.0' } }),
    'src/index.ts': 'console.log(1);\n',
  }, async (dir) => {
    assert.deepEqual(await flaggedDeps(dir), ['next']);
  });
});
