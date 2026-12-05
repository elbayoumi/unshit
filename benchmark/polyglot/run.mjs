#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';

import {
  generateProject,
  injectAllPositives,
  injectAllNegatives,
  evaluateRecall,
  evaluateFalsePositives,
  listPolyglotFiles,
  RULE_IDS,
  mulberry32,
} from './generate.mjs';
import { wilson95, scanJson, copyCorpusToTmp } from '../recall/lib.mjs';
import { parseProjects, countsFromRules, poolRules, summarizeRun } from '../recall/aggregate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
const BIN = join(REPO_ROOT, 'bin', 'unshit.js');

const DEV_SEED = 20261126;
const HOLDOUT_SEED = 20261127;
const DEFAULT_COUNTS_POS = 15;
const DEFAULT_COUNTS_NEG = 10;

function die(msg) { console.error(msg); process.exit(2); }
if (!existsSync(BIN)) die(`missing ${BIN}; run pnpm build first`);

const args = process.argv.slice(2);
function opt(name, fallback) {
  const i = args.indexOf(name);
  if (i >= 0) { const v = args[i + 1]; args.splice(i, 2); return v ?? fallback; }
  return fallback;
}
function hasFlag(name) {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}

const outJson = resolve(opt('--out', join(HERE, 'results.json')));
const outMd = resolve(opt('--md', join(REPO_ROOT, 'docs', 'research', 'polyglot-recall.md')));
const seedOpt = opt('--seed', null);
const seeds = seedOpt ? [Number(seedOpt)] : [DEV_SEED, HOLDOUT_SEED];
const posCount = Number(opt('--positives', String(DEFAULT_COUNTS_POS)));
const negCount = Number(opt('--negatives', String(DEFAULT_COUNTS_NEG)));

function copyDir(src, dest) {
  rmSync(dest, { recursive: true, force: true });
  cpSync(src, dest, { recursive: true });
  return dest;
}

function runSeed(seed) {
  const base = mkdtempSync(join(tmpdir(), `unshit-polyglot-${seed}-`));
  const workBase = join(base, 'project');
  generateProject(workBase, seed);
  const files = listPolyglotFiles(workBase);
  console.error(`seed ${seed}: ${files.length} source files`);

  // clean base scan
  const cleanFindings = scanJson(BIN, workBase, REPO_ROOT);
  const cleanTracked = cleanFindings.filter((f) => RULE_IDS.includes(f.ruleId));
  console.error(`seed ${seed}: clean base tracked findings = ${cleanTracked.length}`);

  // positive run
  const workPos = join(base, 'project-pos');
  copyDir(workBase, workPos);
  const posFiles = listPolyglotFiles(workPos);
  const injections = injectAllPositives(workPos, seed, null, { files: posFiles, count: posCount });
  // normalize counts: injectAllPositives default 15, but pass counts object not needed
  const afterPos = scanJson(BIN, workPos, REPO_ROOT);
  const posRules = evaluateRecall(injections, afterPos);

  // negative run
  const workNeg = join(base, 'project-neg');
  copyDir(workBase, workNeg);
  const negFiles = listPolyglotFiles(workNeg);
  const negatives = injectAllNegatives(workNeg, seed + 17, null, { files: negFiles, count: negCount });
  const afterNeg = scanJson(BIN, workNeg, REPO_ROOT);
  const negRules = evaluateFalsePositives(negatives, afterNeg);

  // per-project rule rows: combine positive recall + negative FP into same rule rows?
  // We'll create rule rows from positive recall (injected/found) and attach FP info separately.
  const projectRun = {
    name: `polyglot-seed-${seed}`,
    fileCount: files.length,
    seed,
    rules: posRules,
    negatives: negRules,
    cleanBaseFindings: cleanTracked.length,
    cleanBaseByRule: countByRule(cleanTracked),
    injectedCount: injections.length,
    negativeCount: negatives.length,
  };

  // cleanup
  rmSync(base, { recursive: true, force: true });

  return { seed, projectRun, injections, negatives, posRules, negRules, cleanTracked };
}

function countByRule(findings) {
  const m = {};
  for (const f of findings) m[f.ruleId] = (m[f.ruleId] || 0) + 1;
  return m;
}

const seedRuns = [];
const allPosRules = [];
const allNegRules = [];
const results = { seeds: {}, pooled: null };

for (const seed of seeds) {
  console.error(`\n=== seed ${seed} ===`);
  const r = runSeed(seed);
  seedRuns.push(r);
  allPosRules.push(...r.posRules);
  // aggregate negatives across seeds by rule
  results.seeds[seed] = {
    seed,
    fileCount: r.projectRun.fileCount,
    injectedCount: r.projectRun.injectedCount,
    negativeCount: r.projectRun.negativeCount,
    cleanBaseFindings: r.projectRun.cleanBaseFindings,
    cleanBaseByRule: r.projectRun.cleanBaseByRule,
    rules: r.posRules.map((x) => ({
      ruleId: x.ruleId,
      injected: x.injected,
      found: x.found,
      recall: x.recall,
      wilson95: x.wilson95,
      misses: x.misses.map((m) => ({ file: m.injection.file, line: m.injection.line, marker: m.injection.marker, kind: m.injection.kind, reason: m.reason })),
    })),
    falsePositives: r.negRules.map((x) => ({
      ruleId: x.ruleId,
      negatives: x.negatives,
      falsePositives: x.falsePositives,
      fpRate: x.fpRate,
      wilson95: x.wilson95,
      fps: x.fps.map((f) => ({ file: f.injection.file, line: f.injection.line, marker: f.injection.marker, kind: f.injection.kind })),
    })),
  };
}

// pooled recall across seeds: pool injections? We approximate by summing counts per rule across seeds.
const pooledByRule = new Map();
for (const r of seedRuns) {
  for (const row of r.posRules) {
    const cur = pooledByRule.get(row.ruleId) || { ruleId: row.ruleId, injected: 0, found: 0 };
    cur.injected += row.injected;
    cur.found += row.found;
    pooledByRule.set(row.ruleId, cur);
  }
}
const pooledRecall = [...pooledByRule.values()].map((r) => ({
  ruleId: r.ruleId,
  injected: r.injected,
  found: r.found,
  recall: r.injected ? r.found / r.injected : null,
  wilson95: wilson95(r.found, r.injected),
})).sort((a, b) => a.ruleId.localeCompare(b.ruleId));

const pooledFpByRule = new Map();
for (const r of seedRuns) {
  for (const row of r.negRules) {
    const cur = pooledFpByRule.get(row.ruleId) || { ruleId: row.ruleId, negatives: 0, falsePositives: 0 };
    cur.negatives += row.negatives;
    cur.falsePositives += row.falsePositives;
    pooledFpByRule.set(row.ruleId, cur);
  }
}
const pooledFp = [...pooledFpByRule.values()].map((r) => ({
  ruleId: r.ruleId,
  negatives: r.negatives,
  falsePositives: r.falsePositives,
  fpRate: r.negatives ? r.falsePositives / r.negatives : null,
  wilson95: wilson95(r.falsePositives, r.negatives),
})).sort((a, b) => a.ruleId.localeCompare(b.ruleId));

results.pooled = {
  recall: pooledRecall,
  falsePositives: pooledFp,
};

// clean base pooled
const cleanTotal = seedRuns.reduce((s, r) => s + r.projectRun.cleanBaseFindings, 0);
results.cleanBaseTotalFindings = cleanTotal;

writeFileSync(outJson, JSON.stringify(results, null, 2) + '\n', 'utf8');
console.error(`\nwrote ${outJson}`);

// Print summary
console.log('polyglot recall benchmark');
console.log('seeds:', seeds.join(', '));
console.log('');
for (const seed of seeds) {
  const s = results.seeds[seed];
  console.log(`seed ${seed}:`);
  console.log('  rule                      injected found recall    FP(neg)  FPcount');
  for (const r of s.rules) {
    const fp = s.falsePositives.find((x) => x.ruleId === r.ruleId);
    console.log(`  ${r.ruleId.padEnd(26)} ${String(r.injected).padStart(8)} ${String(r.found).padStart(5)} ${(r.recall * 100).toFixed(1).padStart(6)}%  ${fp ? fp.negatives : 0}       ${fp ? fp.falsePositives : 0}`);
  }
  console.log(`  clean-base tracked findings: ${s.cleanBaseFindings}`);
}
console.log('');
console.log('pooled recall:');
for (const r of pooledRecall) console.log(`  ${r.ruleId.padEnd(26)} ${r.found}/${r.injected} = ${(r.recall * 100).toFixed(1)}%  Wilson [${(r.wilson95.low * 100).toFixed(1)}, ${(r.wilson95.high * 100).toFixed(1)}]`);
console.log('pooled FP (negatives):');
for (const r of pooledFp) console.log(`  ${r.ruleId.padEnd(26)} ${r.falsePositives}/${r.negatives} = ${(r.fpRate * 100).toFixed(1)}%  Wilson [${(r.wilson95.low * 100).toFixed(1)}, ${(r.wilson95.high * 100).toFixed(1)}]`);
console.log('clean-base total tracked findings:', cleanTotal);
