import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const BIN = resolve(fileURLToPath(import.meta.url), '../../../bin/unshit.js');
function cli(args: string[]) {
  return spawnSync(process.execPath, [BIN, ...args, '--no-cache'], { encoding: 'utf8' });
}
async function fixture(files: Record<string, string>, fn: (dir: string) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-quality-'));
  try {
    for (const [relative, contents] of Object.entries(files)) {
      const file = join(dir, relative);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, contents);
    }
    fn(dir);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const manifest = JSON.stringify({ name: 'fixture', type: 'module' });
const arch = '# Architecture\n```unshit-arch\n{"ranks":{"core":0,"features":1}}\n```\n';
const brokenImports = Array.from({ length: 14 }, (_, n) => `import "./missing${n}.js";`).join('\n');

test('monorepo coverage is measured per package and retains a proven violation', async () => {
  await fixture({
    'good/package.json': manifest, 'good/ARCHITECTURE.md': arch,
    'good/src/core/app.js': 'import "../features/value.js";',
    'good/src/features/value.js': 'export const value = 1;',
    'noisy/package.json': JSON.stringify({ name: 'noisy', type: 'module' }),
    'noisy/src/app.js': brokenImports,
  }, (dir) => {
    const r = cli(['structure', dir, '--format', 'json', '--fail-on', 'error']);
    assert.equal(r.status, 1, r.stderr);
    const architecture = JSON.parse(r.stdout).architecture;
    const good = architecture.packages.find((p: { package: string }) => p.package === 'good');
    assert.equal(good.coverage.resolvedRatio, 1);
    assert.equal(good.driftCount, 1);
    assert.deepEqual(architecture.incompleteScopes, ['noisy']);
  });
});

test('strict structure gating distinguishes incomplete from success and diagnostics stay non-blocking', async () => {
  await fixture({'index.js': brokenImports}, (dir) => {
    const base = ['structure', dir, '--format', 'json'];
    const diagnostic = cli(base);
    assert.equal(diagnostic.status, 0, diagnostic.stderr);
    assert.equal(JSON.parse(diagnostic.stdout).verdict, 'NOT ASSESSED');
    const gate = cli([...base, '--fail-on', 'error']);
    assert.equal(gate.status, 3, gate.stderr);
    assert.match(gate.stderr, /assessment incomplete/);
  });
});

test('scan and structure reject invalid or missing thresholds before scanning', () => {
  for (const command of ['scan', 'structure']) {
    for (const option of [['typo'], []]) {
      const r = cli([command, '--fail-on', ...option]);
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /Invalid --fail-on/);
    }
  }
});

test('directional JSX class mapping is not untranslated text; labels stay covered', async () => {
  await fixture({
    'dialog.tsx': [
      'export const ui = <button',
      'className={`absolute ${isRtl ? "-left-3" : "-right-3"}`}',
      'aria-label={isRtl ? "إغلاق" : "Close"}>',
      '</button>;',
    ].join('\n'),
  }, (dir) => {
    const r = cli(['scan', dir, '--format', 'json', '--fail-on', 'error']);
    assert.equal(r.status, 1, r.stderr);
    const hits = JSON.parse(r.stdout).findings.filter((f: { ruleId: string }) => f.ruleId === 'i18n/no-inline-ternary');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].span.line, 3);
  });
});
