import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';
import { collectPathLiteralRefTargets } from '../src/detectors/path-literals.js';
import { planUnusedExportFixes } from '../src/core/fixers/unused-export.js';
import type { DetectorContext, Finding } from '../src/contracts.js';

const EXPORT_RULES = new Set(['ts/unused-export', 'ts/unused-type-export']);

async function withTempProject(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-pathexport-r17-'));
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

async function exportHits(dir: string, file: string): Promise<string[]> {
  const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
  return scan.findings.filter((f) => EXPORT_RULES.has(f.ruleId) && f.file === file).map((f) => `${f.ruleId}:${f.message}`);
}

/* ------------------------------------------------------------------ *
 * Positive case: a file handed by explicit relative path literal to a
 * call has consumers we cannot see; nothing in it is asserted dead.
 * ------------------------------------------------------------------ */

test('hono-like repro: default export of a file loaded by path string is not reported', async () => {
  await withTempProject({
    'package.json': JSON.stringify({ name: 'demo' }),
    'runtime-tests/workerd/index.ts': [
      "const app = { fetch() { return new Response('ok'); } };",
      'export default app;',
      'export const named = 1;',
      'export type Worker = { fetch(): unknown };',
      '',
    ].join('\n'),
    'runtime-tests/workerd/index.test.ts': [
      "import { unstable_dev } from 'wrangler';",
      'const worker = await unstable_dev(\'./runtime-tests/workerd/index.ts\', { port: 8787 });',
      'console.log(worker);',
      '',
    ].join('\n'),
  }, async (dir) => {
    assert.deepEqual(await exportHits(dir, 'runtime-tests/workerd/index.ts'), []);
  });
});

test('path literal resolves relative to the referencing file directory', async () => {
  await withTempProject({
    'src/loader.ts': "export const l = load('./worker.ts');\n",
    'src/worker.ts': 'export default 1;\nexport const extra = 2;\n',
    'src/main.ts': "import { l } from './loader.js';\nconsole.log(l);\n",
  }, async (dir) => {
    assert.deepEqual(await exportHits(dir, 'src/worker.ts'), []);
  });
});

test('parent-relative (../) path literal is honoured', async () => {
  await withTempProject({
    'src/tests/loader.test.ts': "const w = load('../worker.ts');\nconsole.log(w);\n",
    'src/worker.ts': 'export default 1;\n',
  }, async (dir) => {
    assert.deepEqual(await exportHits(dir, 'src/worker.ts'), []);
  });
});

/* ------------------------------------------------------------------ *
 * Negative cases: nothing is protected without an explicit, resolvable
 * relative code-path literal inside a call.
 * ------------------------------------------------------------------ */

test('negative: non-literal argument is not a path reference', async () => {
  await withTempProject({
    'src/loader.ts': [
      "const name = './worker.ts';",
      'const worker = load(name);',
      "const other = load('./worker' + '.ts');",
      "const computed = load(`./worker.${'ts'}`);",
      'const dyn = load(name + suffix);',
      'export const used = [worker, other, computed, dyn];',
      "const suffix = '.ts';",
      '',
    ].join('\n'),
    'src/worker.ts': 'export default 1;\n',
    'src/main.ts': "import { used } from './loader.js';\nconsole.log(used);\n",
  }, async (dir) => {
    const hits = await exportHits(dir, 'src/worker.ts');
    assert.ok(hits.some((h) => h.startsWith('ts/unused-export')), `default should be reported: ${hits}`);
  });
});

test('negative: template substitution literal is not a path reference', async () => {
  await withTempProject({
    'src/loader.ts': [
      "const stem = 'worker';",
      'const worker = load(`./${stem}.ts`);',
      'export const used = worker;',
      '',
    ].join('\n'),
    'src/worker.ts': 'export default 1;\n',
    'src/main.ts': "import { used } from './loader.js';\nconsole.log(used);\n",
  }, async (dir) => {
    const hits = await exportHits(dir, 'src/worker.ts');
    assert.ok(hits.some((h) => h.startsWith('ts/unused-export')), `default should be reported: ${hits}`);
  });
});

test('negative: literal only assigned to a variable is data, not a reference', async () => {
  await withTempProject({
    'src/loader.ts': [
      "const workerPath = './worker.ts';",
      'export const p = workerPath;',
      '',
    ].join('\n'),
    'src/worker.ts': 'export default 1;\n',
    'src/main.ts': "import { p } from './loader.js';\nconsole.log(p);\n",
  }, async (dir) => {
    const hits = await exportHits(dir, 'src/worker.ts');
    assert.ok(hits.some((h) => h.startsWith('ts/unused-export')), `default should be reported: ${hits}`);
  });
});

test('negative: unresolved path protects nothing', async () => {
  await withTempProject({
    'src/loader.ts': "const w = load('./does-not-exist.ts');\nexport const used = w;\n",
    'src/worker.ts': 'export default 1;\n',
    'src/main.ts': "import { used } from './loader.js';\nconsole.log(used);\n",
  }, async (dir) => {
    const hits = await exportHits(dir, 'src/worker.ts');
    assert.ok(hits.some((h) => h.startsWith('ts/unused-export')), `default should be reported: ${hits}`);
  });
});

test('negative: string without ./ or ../ prefix is not a path reference', async () => {
  await withTempProject({
    'src/loader.ts': "const w = load('worker.ts');\nexport const used = w;\n",
    'src/worker.ts': 'export default 1;\n',
    'src/main.ts': "import { used } from './loader.js';\nconsole.log(used);\n",
  }, async (dir) => {
    const hits = await exportHits(dir, 'src/worker.ts');
    assert.ok(hits.some((h) => h.startsWith('ts/unused-export')), `default should be reported: ${hits}`);
  });
});

test('negative: extensionless ./ string is not a path reference', async () => {
  await withTempProject({
    'src/loader.ts': "const w = load('./worker');\nexport const used = w;\n",
    'src/worker.ts': 'export default 1;\n',
    'src/main.ts': "import { used } from './loader.js';\nconsole.log(used);\n",
  }, async (dir) => {
    const hits = await exportHits(dir, 'src/worker.ts');
    assert.ok(hits.some((h) => h.startsWith('ts/unused-export')), `default should be reported: ${hits}`);
  });
});

test('negative: ordinary unused default export still reported', async () => {
  await withTempProject({
    'src/worker.ts': 'export default function nope() { return 1; }\n',
    'src/main.ts': 'export const ok = 1;\n',
    'package.json': JSON.stringify({ name: 'demo' }),
  }, async (dir) => {
    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    const hits = scan.findings.filter((f) => f.ruleId === 'ts/unused-export' && f.file === 'src/worker.ts');
    assert.equal(hits.length, 1);
    assert.match(hits[0]!.message, /Default export/);
  });
});

/* ------------------------------------------------------------------ *
 * ONE shared implementation between unused-file and unused-export.
 * ------------------------------------------------------------------ */

test('shared collectPathLiteralRefTargets drives both detectors identically', async () => {
  const files = {
    'package.json': JSON.stringify({ name: 'demo' }),
    'src/worker.ts': 'export default 1;\n',
    'src/loader.ts': "const w = load('./worker.ts');\nexport const used = w;\n",
    'src/main.ts': "import { used } from './loader.js';\nconsole.log(used);\n",
  };
  await withTempProject(files, async (dir) => {
    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    // unused-file sees no finding for the path-literal target...
    assert.ok(!scan.findings.some((f) => f.ruleId === 'ts/unused-file' && f.file === 'src/worker.ts'));
    // ...and neither does unused-export.
    assert.ok(!scan.findings.some((f) => f.ruleId === 'ts/unused-export' && f.file === 'src/worker.ts'));
    // The shared collector resolves the same target.
    const ctx: DetectorContext = { rootDir: dir, config: DEFAULT_CONFIG, files: scan.files, manifests: scan.manifests };
    assert.ok(collectPathLiteralRefTargets(ctx).has('src/worker.ts'));
  });
});

/* ------------------------------------------------------------------ *
 * Requirement 3: `unshit fix` can never remove or unexport a protected
 * export. Dry-run AND apply; forged findings included.
 * ------------------------------------------------------------------ */

const protectedFixture = {
  'package.json': JSON.stringify({ name: 'demo' }),
  'src/loader.ts': "const w = load('./worker.ts');\nexport const used = w;\n",
  'src/worker.ts': 'export default 1;\nexport const named = 2;\nexport const other = 3;\n',
  'src/main.ts': "import { used } from './loader.js';\nconsole.log(used);\n",
};

test('unshit fix (dry-run and --apply) never unexports or deletes anything in a path-literal load target', async () => {
  await withTempProject(protectedFixture, async (dir) => {
    const before = await readFile(join(dir, 'src/worker.ts'), 'utf8');
    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    // no finding at all for the protected file
    assert.ok(!scan.findings.some((f) => EXPORT_RULES.has(f.ruleId) && f.file === 'src/worker.ts'));

    for (const apply of [false, true]) {
      const summary = await runFix(scan, { apply, ai: false });
      assert.ok(!summary.deterministicPatches.some((p) => p.file === 'src/worker.ts'), `apply=${apply}`);
      assert.ok(!summary.deletions.includes('src/worker.ts'), `apply=${apply}`);
      assert.equal(await readFile(join(dir, 'src/worker.ts'), 'utf8'), before);
    }
  });
});

test('planUnusedExportFixes refuses even a forged unused-export finding for a protected file', async () => {
  await withTempProject(protectedFixture, async (dir) => {
    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    const file = scan.files.find((f) => f.relPath === 'src/worker.ts')!;
    // Populate the shared protection registry exactly as scanning does.
    const ctx: DetectorContext = { rootDir: scan.rootDir, config: scan.config, files: scan.files, manifests: scan.manifests };
    collectPathLiteralRefTargets(ctx);
    const forged: Finding = {
      ruleId: 'ts/unused-export', category: 'dead-code', tier: 'structural', severity: 'info',
      fixability: 'unsafe', confidence: 0.9, file: 'src/worker.ts', span: { line: 2, column: 14 },
      message: 'Exported symbol `named` has zero references; safe to delete.', evidence: 'export ... named',
    };
    const plan = planUnusedExportFixes(file, [forged]);
    assert.deepEqual(plan.patches, []);
    assert.equal(plan.skipped.length, 1);
    assert.match(plan.skipped[0]!.reason, /path literal/);
  });
});

test('fix still unexports inside a non-protected file (protection is not blanket)', async () => {
  await withTempProject({
    'package.json': JSON.stringify({ name: 'demo' }),
    'src/worker.ts': 'export default 1;\nexport const named = 2;\n',
    'src/loader.ts': "const w = load('./worker.ts');\nexport const used = w;\n",
    'src/main.ts': "import { used } from './loader.js';\nconsole.log(used);\n",
    // protected file plus an independent dead export elsewhere
    'src/free.ts': 'export const dead = 1;\nexport default 2;\n',
    'src/free-main.ts': "export const ok = 1;\n",
  }, async (dir) => {
    const summary = await runFix(await runScan(dir, DEFAULT_CONFIG, [], { noCache: true }), { apply: true, ai: false });
    // protected file untouched
    assert.equal(await readFile(join(dir, 'src/worker.ts'), 'utf8'), 'export default 1;\nexport const named = 2;\n');
    // independent non-protected dead export still fixed
    assert.ok(summary.deterministicPatches.some((p) => p.file === 'src/free.ts'));
  });
});
