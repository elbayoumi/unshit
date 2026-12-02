import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const metrics = await import(pathToFileURL(resolve(ROOT, 'benchmark/r18/metrics.mjs')).href);

type Item = { id: string; project: string; rule: string; stratum: string };

// `counts` is [sampled, judged true, judged undecidable] per stratum; the rest are false.
function build(counts: Record<string, [number, number, number?]>, sizes: Record<string, number> = {}) {
  const sample: Item[] = [];
  const population: Item[] = [];
  const final = new Map<string, string>();
  for (const [stratum, [n, yes, unsure = 0]] of Object.entries(counts)) {
    for (let i = 0; i < (sizes[stratum] ?? n); i++) {
      const item = { id: `${stratum}-${i}`, project: `p${i % 3}`, rule: 'ts/unused-export', stratum };
      population.push(item);
      if (i >= n) continue;
      sample.push(item);
      final.set(item.id, i < yes ? 'true' : i < yes + unsure ? 'undecidable' : 'false');
    }
  }
  return { population, sample, final };
}

const exportsRow = (data: ReturnType<typeof build>) =>
  metrics
    .score(data.population, data.sample, data.final, { iterations: 500 })
    .find((r: { rule: string }) => r.rule === 'ts/unused-export');

test('r18 metrics: each stratum is weighted by its full size', () => {
  const row = exportsRow(build({ unshit: [10, 5], knip: [10, 10], both: [10, 10] }, { unshit: 100 }));
  assert.equal(row.estimate.pooledTrue, 70);
  assert.equal(row.estimate.unshit.precision, 60 / 110);
  assert.equal(row.estimate.knip.precision, 1);
  assert.equal(row.estimate.unshit.recall, 60 / 70);
  assert.equal(row.estimate.knip.recall, 20 / 70);
});

test('r18 metrics: ahead, behind, trade-off, and too few items', () => {
  assert.equal(exportsRow(build({ unshit: [40, 40], knip: [10, 10], both: [20, 20] })).verdict, 'ahead');
  assert.equal(exportsRow(build({ unshit: [10, 10], knip: [40, 40], both: [20, 20] })).verdict, 'behind');
  assert.equal(exportsRow(build({ unshit: [40, 24], knip: [5, 5], both: [20, 20] })).verdict, 'trade-off');
  assert.equal(exportsRow(build({ unshit: [6, 6], knip: [1, 1], both: [2, 2] })).verdict, 'inconclusive');
});

test('r18 metrics: undecidable items that could flip the verdict make it inconclusive', () => {
  const row = exportsRow(build({ unshit: [40, 10, 30], knip: [10, 10], both: [20, 20] }));
  assert.ok(row.couldFlip.length > 0);
  assert.equal(row.verdict, 'inconclusive');
});

test('r18 metrics: the second draw is a fifth of each rule and disagreements need a third pass', () => {
  const { sample, final } = build({ unshit: [10, 10] });
  const ids: string[] = metrics.drawSecond(sample);
  assert.equal(ids.length, 2);
  assert.deepEqual(ids, metrics.drawSecond(sample));
  const second = new Map(ids.map((id, n) => [id, n === 0 ? 'false' : 'true']));
  assert.throws(() => metrics.settle(sample, final, new Map()), /no second verdict/);
  assert.throws(() => metrics.settle(sample, final, second), /without a third pass/);
  const settled = metrics.settle(sample, final, second, new Map([[ids[0], 'false']]));
  assert.deepEqual(settled.disagreed, [ids[0]]);
  assert.equal(settled.final.get(ids[0]), 'false');
  assert.throws(() => metrics.verdictMap([{ id: 'a', verdict: 'maybe' }]), /unknown verdict/);
});
