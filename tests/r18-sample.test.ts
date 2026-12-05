import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const sample = await import(pathToFileURL(resolve(ROOT, 'benchmark/r18/sample.mjs')).href);

test('r18: both tools map to the same key', () => {
  const unshit = sample.unshitItems('p', {
    findings: [
      { ruleId: 'ts/unused-file', file: 'a.ts', evidence: 'no incoming imports' },
      { ruleId: 'ts/unused-export', file: 'b.ts', evidence: 'export ... foo' },
      { ruleId: 'ts/unused-export', file: 'c.ts', evidence: 'export default ...' },
      { ruleId: 'deps/unused-dependency', file: 'package.json', evidence: 'tslib' },
      { ruleId: 'deps/unlisted-dependency', file: 'x.ts', evidence: 'y' },
    ],
  });
  const knip = sample.knipItems(
    'p',
    sample.parseKnip(
      'log line\n{"issues":[{"file":"a.ts","files":[{"name":"a.ts"}]},{"file":"b.ts","exports":[{"name":"foo","line":1}]},{"file":"c.ts","exports":[{"name":"default","line":1}]},{"file":"package.json","devDependencies":[{"name":"tslib"}],"unlisted":[{"name":"y"}]}]}',
    ),
  );
  const population = sample.match(unshit, knip);
  assert.equal(population.length, 4);
  assert.ok(population.every((i: { stratum: string }) => i.stratum === 'both'));
});

test('r18: the draw is capped per stratum, repeatable, and ids carry no tool label', () => {
  const population = Array.from({ length: 150 }, (_, n) => ({
    project: 'p',
    rule: 'ts/unused-export',
    file: `f${n}.ts`,
    symbol: 's',
    stratum: n < 50 ? 'unshit' : n < 100 ? 'knip' : 'both',
  }));
  const first = sample.draw(population);
  assert.deepEqual(first, sample.draw(population));
  const count = (s: string) => first.filter((i: { stratum: string }) => i.stratum === s).length;
  assert.deepEqual([count('unshit'), count('knip'), count('both')], [40, 40, 20]);
  assert.ok(first.every((i: { id: string }) => /^r18-\d{3}$/.test(i.id)));
});

test('r18: @lintignore counts only on the block directly above the export', () => {
  const source = '/**\n * @lintignore\n */\nexport const a = 1;\nexport const b = 2;\n';
  assert.equal(sample.taggedLintignore(source, 4), true);
  assert.equal(sample.taggedLintignore(source, 5), false);
});
