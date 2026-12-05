#!/usr/bin/env node
// Round 18: turn judge verdicts into per-rule numbers and verdicts (see the protocol).
// Usage: node benchmark/r18/metrics.mjs --key <key.json> --primary <files> --second <files>
//        [--third <files>]     Each <files> is a comma-separated list of verdict JSON arrays.
//        node benchmark/r18/metrics.mjs --key <key.json> --draw-second
// The first form prints the report as JSON. The second prints the ids the second judge repeats.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES, SEED, rng, shuffle } from './sample.mjs';

export const ITERATIONS = 10000;
const SECOND_SHARE = 0.2;
const MIN_TRUE = 20;
const MIN_PROJECTS = 3;
const STRATA = ['unshit', 'knip', 'both'];
const VERDICTS = ['true', 'false', 'undecidable'];

export function drawSecond(sample, seed = SEED) {
  const random = rng(seed);
  return Object.keys(RULES)
    .flatMap((rule) => {
      const pool = sample.filter((i) => i.rule === rule);
      return shuffle(pool, random).slice(0, Math.ceil(pool.length * SECOND_SHARE));
    })
    .map((i) => i.id)
    .sort();
}

export function verdictMap(rows) {
  const map = new Map();
  for (const { id, verdict } of rows) {
    const value = String(verdict);
    if (!VERDICTS.includes(value)) throw new Error(`${id}: unknown verdict ${value}`);
    if (map.has(id)) throw new Error(`${id}: judged twice in one pass`);
    map.set(id, value);
  }
  return map;
}

// Final verdict per sampled id. A third pass settles every first/second disagreement.
export function settle(sample, primary, second, third = new Map()) {
  const final = new Map();
  for (const { id } of sample) {
    if (!primary.has(id)) throw new Error(`${id}: no first verdict`);
    final.set(id, primary.get(id));
  }
  const missing = drawSecond(sample).filter((id) => !second.has(id));
  if (missing.length) throw new Error(`no second verdict for ${missing.join(', ')}`);
  const repeated = [...second.keys()].filter((id) => final.has(id));
  const disagreed = repeated.filter((id) => second.get(id) !== primary.get(id)).sort();
  for (const id of disagreed) {
    if (!third.has(id)) throw new Error(`${id}: disagreement without a third pass`);
    final.set(id, third.get(id));
  }
  return { final, repeated: repeated.length, disagreed };
}

// Share of true items in one stratum. `undecided` is 'drop', 'true' or 'false'.
function share(verdicts, undecided) {
  let yes = 0;
  let total = 0;
  for (const v of verdicts) {
    if (v === 'undecidable' && undecided === 'drop') continue;
    total++;
    if (v === 'true' || (v === 'undecidable' && undecided === 'true')) yes++;
  }
  return total ? yes / total : null;
}

// Point numbers from stratum sizes and shares; null when a needed share is unknown.
function estimate(size, p) {
  if (STRATA.some((s) => size[s] > 0 && p[s] === null)) return null;
  const t = Object.fromEntries(STRATA.map((s) => [s, size[s] ? size[s] * p[s] : 0]));
  const pooled = t.unshit + t.knip + t.both;
  const out = { pooledTrue: pooled };
  for (const tool of ['unshit', 'knip']) {
    const reported = size[tool] + size.both;
    out[tool] = {
      precision: reported ? (t[tool] + t.both) / reported : null,
      recall: pooled ? (t[tool] + t.both) / pooled : null,
    };
  }
  const diff = (key) =>
    out.unshit[key] === null || out.knip[key] === null ? null : out.unshit[key] - out.knip[key];
  out.precisionDiff = diff('precision');
  out.recallDiff = diff('recall');
  return out;
}

function interval(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.round(q * (sorted.length - 1))];
  return [at(0.025), at(0.975)];
}

function bootstrap(size, judged, undecided, seed, iterations) {
  const random = rng(seed);
  const precision = [];
  const recall = [];
  for (let n = 0; n < iterations; n++) {
    const p = Object.fromEntries(
      STRATA.map((s) => {
        const pool = judged[s];
        const again = pool.map(() => pool[Math.floor(random() * pool.length)]);
        return [s, share(again, undecided)];
      }),
    );
    // A replicate in which a stratum has no decided item gives no estimate.
    const e = estimate(size, p);
    if (e?.precisionDiff != null) precision.push(e.precisionDiff);
    if (e?.recallDiff != null) recall.push(e.recallDiff);
  }
  return { precisionDiff: interval(precision), recallDiff: interval(recall) };
}

export function verdictOf(point, ci, projects) {
  if (point?.precisionDiff == null || point.recallDiff == null || !ci.precisionDiff || !ci.recallDiff) {
    return 'inconclusive';
  }
  const [pLow, pHigh] = ci.precisionDiff;
  const [rLow, rHigh] = ci.recallDiff;
  const enough = point.pooledTrue >= MIN_TRUE && projects >= MIN_PROJECTS;
  if (enough && point.precisionDiff >= 0 && rLow > 0) return 'ahead';
  if (enough && point.precisionDiff <= 0 && rHigh < 0) return 'behind';
  if ((pLow > 0 && rHigh < 0) || (pHigh < 0 && rLow > 0)) return 'trade-off';
  return 'inconclusive';
}

export function score(population, sample, final, { seed = SEED, iterations = ITERATIONS } = {}) {
  return Object.keys(RULES).map((rule) => {
    const items = sample.filter((i) => i.rule === rule);
    const size = Object.fromEntries(
      STRATA.map((s) => [s, population.filter((i) => i.rule === rule && i.stratum === s).length]),
    );
    const judged = Object.fromEntries(
      STRATA.map((s) => [s, items.filter((i) => i.stratum === s).map((i) => final.get(i.id))]),
    );
    const run = (undecided) => {
      // `undecided` is one mode, or one mode per stratum.
      const mode = (s) => (typeof undecided === 'string' ? undecided : undecided[s]);
      const p = Object.fromEntries(STRATA.map((s) => [s, share(judged[s], mode(s))]));
      return estimate(size, p);
    };
    // Projects holding at least one sampled item judged true.
    const projectCount = (undecided) =>
      new Set(
        items
          .filter((i) => final.get(i.id) === 'true' || (undecided && final.get(i.id) === 'undecidable'))
          .map((i) => i.project),
      ).size;
    const point = run('drop');
    const ci = bootstrap(size, judged, 'drop', seed, iterations);
    let verdict = verdictOf(point, ci, projectCount(false));
    // Every stratum's undecidable items taken as all true or all false, in each combination.
    const flips = [];
    if (items.some((i) => final.get(i.id) === 'undecidable')) {
      for (let bits = 0; bits < 8; bits++) {
        const modes = Object.fromEntries(STRATA.map((s, n) => [s, bits & (1 << n) ? 'true' : 'false']));
        const filled = Object.fromEntries(
          STRATA.map((s) => [
            s,
            judged[s].map((v) => (v === 'undecidable' ? modes[s] : v)),
          ]),
        );
        const other = verdictOf(
          run(modes),
          bootstrap(size, filled, 'drop', seed, iterations),
          projectCount(STRATA.some((s) => modes[s] === 'true')),
        );
        if (other !== verdict) flips.push({ modes, verdict: other });
      }
    }
    if (flips.length) verdict = 'inconclusive';
    return {
      rule,
      population: size,
      judged: Object.fromEntries(
        STRATA.map((s) => [
          s,
          Object.fromEntries(VERDICTS.map((v) => [v, judged[s].filter((x) => x === v).length])),
        ]),
      ),
      estimate: point,
      ci95: ci,
      undecidableBounds: { allFalse: run('false'), allTrue: run('true') },
      projectsWithTrue: projectCount(false),
      couldFlip: flips,
      verdict,
    };
  });
}

function main(args) {
  const opt = (name) => {
    const i = args.indexOf(name);
    return i < 0 ? null : args[i + 1];
  };
  const keyPath = opt('--key');
  if (!keyPath) throw new Error('missing --key');
  const key = JSON.parse(readFileSync(resolve(keyPath), 'utf8'));
  if (args.includes('--draw-second')) {
    console.log(JSON.stringify(drawSecond(key.sample)));
    return;
  }
  const pass = (name) =>
    verdictMap(
      (opt(name) ?? '')
        .split(',')
        .filter(Boolean)
        .flatMap((file) => JSON.parse(readFileSync(resolve(file), 'utf8'))),
    );
  const settled = settle(key.sample, pass('--primary'), pass('--second'), pass('--third'));
  console.log(
    JSON.stringify(
      {
        repeated: settled.repeated,
        disagreed: settled.disagreed,
        rules: score(key.population, key.sample, settled.final),
      },
      null,
      1,
    ),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
