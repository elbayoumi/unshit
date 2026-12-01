import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';
import { globToRegExp } from '../src/detectors/unused-file-refs.js';

const RULE = 'ts/unused-file';

async function hits(files: Record<string, string>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-unused-file-indirect-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    return scan.findings.filter((f) => f.ruleId === RULE).map((f) => f.file).sort();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const PKG = JSON.stringify({ name: 'app', private: true, scripts: { start: 'node src/main.js' } });
const MAIN = { 'package.json': PKG, 'src/main.js': 'console.log(1);\n' };

test('globToRegExp handles **, * and braces', () => {
  const re = globToRegExp('test/**/*.spec.{js,ts}')!;
  assert.ok(re.test('test/a/b/x.spec.ts'));
  assert.ok(re.test('test/x.spec.js'));
  assert.ok(!re.test('src/x.spec.ts'));
});

test('a glob in a runner script keeps the matched files', async () => {
  const r = await hits({
    ...MAIN,
    'tools/run-jobs.js': "import { glob } from 'node:fs/promises';\nfor await (const f of glob('jobs/**/*.js')) await import(f);\n",
    'package.json': JSON.stringify({ name: 'app', scripts: { start: 'node src/main.js', jobs: 'node tools/run-jobs.js' } }),
    'jobs/a.js': 'export {};\n',
    'jobs/deep/b.js': 'export {};\n',
  });
  assert.deepEqual(r, []);
});

test('a glob over mostly imported files protects nothing', async () => {
  const r = await hits({
    'package.json': JSON.stringify({ name: 'app', scripts: { start: 'node src/main.js', i18n: 'node tools/i18n.js' } }),
    'src/main.js': "import './a.js';\nimport './b.js';\nimport './c.js';\n",
    'src/a.js': 'export {};\n',
    'src/b.js': 'export {};\n',
    'src/c.js': 'export {};\n',
    'src/orphan.js': 'export {};\n',
    'tools/i18n.js': "const files = 'src/**/*.js';\nconsole.log(files);\n",
  });
  assert.deepEqual(r, ['src/orphan.js']);
});

test('globs under ignore keys and in checker configs protect nothing', async () => {
  const r = await hits({
    ...MAIN,
    'src/loader.js': "export const opts = { ignore: ['legacy/**/*.js'] };\n",
    'eslint.config.js': "export default [{ files: ['tools/**/*.js'] }];\n",
    'legacy/old.js': 'export {};\n',
    'tools/gen.js': 'export {};\n',
  });
  assert.ok(r.includes('legacy/old.js'), r.join(', '));
  assert.ok(r.includes('tools/gen.js'), r.join(', '));
});

test('a directory literal handed to a loader keeps its files (migrations)', async () => {
  const r = await hits({
    ...MAIN,
    'src/main.js': "import knex from 'knex';\nknex({}).migrate.latest({ directory: './db/migrations' });\n",
    'db/migrations/001-init.js': 'export function up() {}\n',
    'db/migrations/002-users.js': 'export function up() {}\n',
  });
  assert.deepEqual(r, []);
});

test('a `../..` literal names no directory and protects nothing', async () => {
  const r = await hits({
    ...MAIN,
    'src/deep/x.js': "export const root = '../..';\n",
    'src/main.js': "import './deep/x.js';\n",
    'orphan.js': 'export {};\n',
  });
  assert.deepEqual(r, ['orphan.js']);
});

test('`--import=./x.ts` and commands inside config strings keep their targets', async () => {
  const r = await hits({
    'package.json': JSON.stringify({ name: 'app', scripts: { test: 'node test/run.js', e2e: 'playwright test' } }),
    'test/run.js': "const args = ['--import=./test/setup.ts'];\nconsole.log(args);\n",
    'test/setup.ts': 'export {};\n',
    'playwright.config.ts': "export default { webServer: { command: `node extra/cleanup.js && npm start` } };\n",
    'extra/cleanup.js': 'console.log(1);\n',
  });
  assert.deepEqual(r, []);
});

test('Dockerfile `node` commands and COPY sources keep their targets', async () => {
  const r = await hits({
    ...MAIN,
    'Dockerfile': 'FROM node:22\nCOPY extra/warn.js /app/warn.js\nRUN node extra/build.js\nCMD ["node", "src/main.js"]\n',
    'extra/warn.js': 'console.log(1);\n',
    'extra/build.js': 'console.log(1);\n',
    'extra/unrelated.js': 'console.log(1);\n',
  });
  assert.deepEqual(r, ['extra/unrelated.js']);
});

test('tool configs at a package root and public/ files are conventions; nested configs are not', async () => {
  const r = await hits({
    ...MAIN,
    'babel.config.js': 'module.exports = {};\n',
    'public/service-worker.js': 'self.addEventListener("fetch", () => {});\n',
    'src/lib/foo.config.js': 'export default {};\n',
  });
  assert.deepEqual(r, ['src/lib/foo.config.js']);
});

test('Next.js instrumentation is an entry only when the package depends on next', async () => {
  const files = { 'src/main.js': 'console.log(1);\n', 'instrumentation.ts': 'export function register() {}\n' };
  const withNext = await hits({ ...files, 'package.json': JSON.stringify({ name: 'a', scripts: { start: 'node src/main.js' }, dependencies: { next: '15' } }) });
  assert.deepEqual(withNext, []);
  const without = await hits({ ...files, 'package.json': PKG });
  assert.deepEqual(without, ['instrumentation.ts']);
});

test('Docusaurus swizzled theme files are entries when the package depends on @docusaurus/core', async () => {
  const files = { 'src/main.js': 'console.log(1);\n', 'src/theme/MDXComponents.js': 'export default {};\n' };
  const withDocusaurus = await hits({ ...files, 'package.json': JSON.stringify({ name: 'a', scripts: { start: 'node src/main.js' }, dependencies: { '@docusaurus/core': '3' } }) });
  assert.deepEqual(withDocusaurus, []);
  const without = await hits({ ...files, 'package.json': PKG });
  assert.deepEqual(without, ['src/theme/MDXComponents.js']);
});

test('an extensionless relative path under a bundler `entry` key keeps its module', async () => {
  const r = await hits({
    'package.json': JSON.stringify({ name: 'app', scripts: { build: 'node scripts/build.js' } }),
    'scripts/build.js': "const config = {};\nconfig.entry = '../packages/lib/index-node';\nconsole.log(config, { label: '../packages/lib/other' });\n",
    'packages/lib/index-node.ts': 'export {};\n',
    'packages/lib/other.ts': 'export {};\n',
  });
  assert.deepEqual(r, ['packages/lib/other.ts']);
});
