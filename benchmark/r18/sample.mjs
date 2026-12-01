#!/usr/bin/env node
// Round 18: match unshit and knip findings and draw the blind judging sample.
// Usage: node benchmark/r18/sample.mjs --raw <dir> --projects <dir> --out <dir> <project> [...]
// Writes <out>/key.json (strata, for scoring) and <out>/judge.json (no tool labels).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SEED = 20261128;
export const CAPS = { unshit: 40, knip: 40, both: 20 };
export const RULES = {
  'ts/unused-file': ['files'],
  'ts/unused-export': ['exports'],
  'ts/unused-type-export': ['types'],
  'deps/unused-dependency': ['dependencies', 'devDependencies'],
};

export function unshitItems(project, report) {
  return report.findings
    .filter((f) => Object.hasOwn(RULES, f.ruleId))
    .map((f) => {
      let symbol = '';
      if (f.ruleId === 'deps/unused-dependency') symbol = f.evidence;
      else if (f.ruleId !== 'ts/unused-file') {
        const match = /^export (?:\.\.\.|default \.\.\.)\s*(.*)$/.exec(f.evidence);
        if (!match) throw new Error(`unreadable evidence in ${project}: ${f.evidence}`);
        symbol = match[1] || 'default';
      }
      return { project, rule: f.ruleId, file: f.file, symbol };
    });
}

// knip evaluates project config files, which may print to stdout before the report.
export function parseKnip(text) {
  const start = text.indexOf('{"issues"');
  if (start < 0) throw new Error('no knip report in output');
  return JSON.parse(text.slice(start));
}

export function knipItems(project, report) {
  const items = [];
  for (const issue of report.issues) {
    for (const [rule, types] of Object.entries(RULES)) {
      for (const type of types) {
        for (const entry of issue[type] ?? []) {
          const symbol = rule === 'ts/unused-file' ? '' : entry.name;
          items.push({ project, rule, file: issue.file, symbol, line: entry.line });
        }
      }
    }
  }
  return items;
}

// True when the JSDoc block directly above the 1-based line carries @lintignore.
export function taggedLintignore(source, line) {
  const above = source.split('\n').slice(0, line).join('\n');
  const open = above.lastIndexOf('/**');
  if (open < 0) return false;
  const close = above.indexOf('*/', open);
  if (close < 0) return false;
  const between = above.slice(close + 2).split('\n').slice(0, -1).join('\n');
  return between.trim() === '' && above.slice(open, close).includes('@lintignore');
}

export const keyOf = (i) => [i.project, i.rule, i.file, i.symbol].join('\u0000');

export function match(unshit, knip) {
  const u = new Map(unshit.map((i) => [keyOf(i), i]));
  const k = new Map(knip.map((i) => [keyOf(i), i]));
  return [...new Set([...u.keys(), ...k.keys()])].sort().map((key) => {
    const { project, rule, file, symbol } = u.get(key) ?? k.get(key);
    const stratum = u.has(key) ? (k.has(key) ? 'both' : 'unshit') : 'knip';
    return { project, rule, file, symbol, stratum };
  });
}

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function draw(population, seed = SEED) {
  const random = rng(seed);
  const picked = [];
  for (const rule of Object.keys(RULES)) {
    for (const [stratum, cap] of Object.entries(CAPS)) {
      const pool = population.filter((i) => i.rule === rule && i.stratum === stratum);
      picked.push(...shuffle(pool, random).slice(0, cap));
    }
  }
  return shuffle(picked, random).map((item, n) => ({ id: `r18-${String(n + 1).padStart(3, '0')}`, ...item }));
}

function main(args) {
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) throw new Error(`missing ${name}`);
    return resolve(args.splice(i, 2)[1]);
  };
  const rawDir = opt('--raw');
  const projectsDir = opt('--projects');
  const outDir = opt('--out');
  const population = [];
  for (const project of args) {
    const read = (file) => readFileSync(join(rawDir, project, file), 'utf8');
    let knip = knipItems(project, parseKnip(read('knip.json')));
    if (project === 'rallly') {
      // apps/web/knip.json, which knip does not read from the root (see the protocol).
      knip = knip.filter((i) => {
        if (i.file === 'apps/web/i18next-scanner.config.js') return false;
        if (!i.file.startsWith('apps/web/') || !i.line || i.rule === 'deps/unused-dependency') return true;
        return !taggedLintignore(readFileSync(join(projectsDir, project, i.file), 'utf8'), i.line);
      });
    }
    population.push(...match(unshitItems(project, JSON.parse(read('unshit.json'))), knip));
  }
  const sample = draw(population);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'key.json'), JSON.stringify({ seed: SEED, projects: args, population, sample }, null, 1));
  const blind = sample.map(({ stratum, ...item }) => item);
  writeFileSync(join(outDir, 'judge.json'), JSON.stringify(blind, null, 1));
  for (const rule of Object.keys(RULES)) {
    const count = (list, s) => list.filter((i) => i.rule === rule && i.stratum === s).length;
    console.log(rule, Object.keys(CAPS).map((s) => `${s} ${count(sample, s)}/${count(population, s)}`).join(', '));
  }
  console.log(`sampled ${sample.length} of ${population.length}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
