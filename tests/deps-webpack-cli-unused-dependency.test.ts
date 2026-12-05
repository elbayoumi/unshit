import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import type { Finding } from '../src/contracts.js';
import { runScan } from '../src/core/scanner.js';

const RULE = 'deps/unused-dependency';

async function withTempProject(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-webpack-cli-test-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function unusedDeps(dir: string): Promise<string[]> {
  const scan = await runScan(dir, { ...DEFAULT_CONFIG }, [], { noCache: true });
  return scan.findings.filter((f: Finding) => f.ruleId === RULE).map((f) => `${f.file}:${f.evidence}`).sort();
}

/* ------------------------------------------------------------------ *
 * Case A: `webpack-cli` ships the `webpack` binary.
 *
 * `webpack-cli` must NOT be reported unused when a script in the same
 * package runs the `webpack` command, even though the string
 * `webpack-cli` appears nowhere and no `node_modules` is present.
 * ------------------------------------------------------------------ */

test('A: `webpack-cli` is used when a script in the same package runs the `webpack` command', async () => {
  await withTempProject({
    'package.json': JSON.stringify({ name: 'root', private: true }),
    // exact reproduction: nested package, `webpack` in `bundle`, `npm run bundle` in `test`
    'nested/package.json': JSON.stringify(
      {
        name: 'nested',
        scripts: { bundle: 'webpack', test: 'npm run bundle && node t.js' },
        devDependencies: { webpack: '^5.0.0', 'webpack-cli': '^4.0.0' },
      },
      null,
      2,
    ),
    'nested/t.js': 'module.exports = {};\n',
  }, async (dir) => {
    const hits = await unusedDeps(dir);
    assert.ok(!hits.includes('nested/package.json:webpack-cli'), `webpack-cli flagged: ${hits.join(', ')}`);
    assert.ok(!hits.includes('nested/package.json:webpack'), `webpack flagged: ${hits.join(', ')}`);
  });
});

test('A: `webpack` command detection is shell-token exact in command position', async () => {
  const pkg = (scripts: Record<string, string>): string => JSON.stringify(
    { name: 'nested', scripts, devDependencies: { 'webpack-cli': '^4.0.0' } },
    null,
    2,
  );
  // Each script form below actually runs the `webpack` command.
  const positiveScripts: Array<Record<string, string>> = [
    { bundle: 'webpack' },
    { bundle: 'webpack --config webpack.config.js' },
    { bundle: 'webpack --watch' },
    { bundle: 'npm run bundle2', bundle2: 'webpack' },
    { bundle: 'node pre.js && webpack && node post.js' },
    { bundle: 'node pre.js || webpack' },
    { bundle: 'node pre.js; webpack' },
    { bundle: 'webpack --mode production | tee out.txt' },
    { bundle: '(webpack)' },
    { bundle: 'NODE_ENV=production webpack' },
    { bundle: 'npx webpack' },
    { bundle: 'npx --no-install webpack' },
    { bundle: 'npm exec webpack' },
    { bundle: 'npm x webpack' },
    { bundle: 'pnpm exec webpack' },
    { bundle: 'pnpm dlx webpack' },
    { bundle: 'yarn exec webpack' },
    { bundle: 'yarn dlx webpack' },
    { bundle: 'bunx webpack' },
    { bundle: 'cross-env NODE_ENV=production webpack' },
    { bundle: 'yarn webpack' },
    { bundle: 'pnpm webpack --watch' },
  ];
  for (const scripts of positiveScripts) {
    await withTempProject({
      'package.json': JSON.stringify({ name: 'root', private: true }),
      'nested/package.json': pkg(scripts),
      'nested/t.js': 'module.exports = {};\n',
    }, async (dir) => {
      const hits = await unusedDeps(dir);
      assert.ok(
        !hits.includes('nested/package.json:webpack-cli'),
        `webpack-cli flagged for scripts ${JSON.stringify(scripts)}: ${hits.join(', ')}`,
      );
    });
  }
});

test('A: `webpack-cli` is still reported when no script runs the `webpack` command', async () => {
  const pkg = (scripts: Record<string, string>): string => JSON.stringify(
    { name: 'nested', scripts, devDependencies: { 'webpack-cli': '^4.0.0' } },
    null,
    2,
  );
  // Hard negatives: none of these run the `webpack` command, none mention `webpack-cli`.
  const negativeScripts: Array<Record<string, string>> = [
    { test: 'node t.js' },
    { test: 'npm run bundle && node t.js', bundle: 'node build.js' },
    { test: 'node webpackish.js' }, // `webpack`-prefixed token is not `webpack`
    { test: 'node my-webpack.js' },
    { test: 'node webpack.config.js' }, // `webpack`-prefixed token is not `webpack`
    { test: 'echo webpack' }, // printing `webpack` does not run it
  ];
  for (const scripts of negativeScripts) {
    await withTempProject({
      'package.json': JSON.stringify({ name: 'root', private: true }),
      'nested/package.json': pkg(scripts),
      'nested/t.js': 'module.exports = {};\n',
    }, async (dir) => {
      const hits = await unusedDeps(dir);
      assert.ok(
        hits.includes('nested/package.json:webpack-cli'),
        `webpack-cli not flagged for scripts ${JSON.stringify(scripts)}: ${hits.join(', ')}`,
      );
    });
  }
});

test('A: `npm run webpack` / `npm webpack` running a script is not the `webpack` command', async () => {
  // `webpack` token appears, but nothing runs the `webpack` binary; `webpack-cli` stays unused.
  await withTempProject({
    'package.json': JSON.stringify({ name: 'root', private: true }),
    'nested/package.json': JSON.stringify(
      {
        name: 'nested',
        scripts: { build: 'npm run webpack', webpack: 'node build.js' },
        devDependencies: { 'webpack-cli': '^4.0.0' },
      },
      null,
      2,
    ),
    'nested/t.js': 'module.exports = {};\n',
  }, async (dir) => {
    const hits = await unusedDeps(dir);
    assert.ok(hits.includes('nested/package.json:webpack-cli'), `webpack-cli not flagged: ${hits.join(', ')}`);
  });
});

test('A: the webpack-cli rule leaves other script references untouched', async () => {
  await withTempProject({
    'package.json': JSON.stringify({
      name: 'root',
      private: true,
      scripts: {
        a: 'node --import=zz-loader a.js',
        b: 'node --require=zz-env/config a.js',
        c: './node_modules/.bin/zz-clean dist',
      },
      devDependencies: { 'zz-loader': '1.0.0', 'zz-env': '1.0.0', 'zz-clean': '1.0.0' },
    }),
    'a.js': 'module.exports = {};\n',
  }, async (dir) => {
    assert.deepEqual(await unusedDeps(dir), []);
  });
});
