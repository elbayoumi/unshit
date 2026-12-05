#!/usr/bin/env node
// Round 4: alternating baseline / candidate latency for guard (files, lines), hook, warm and cold.
//   node benchmark/perf-round4.mjs --baseline <bin/unshit.js> --candidate <bin/unshit.js> [--runs 100] [--seed 20261129] [--out file.json]
// Builds one 1000-file project in the OS temp dir, one seeded edit, then times each case with the two builds
// taking turns, so machine drift hits both. Raw timings are written to --out. Never writes inside the repo.
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const baseline = resolve(opt('--baseline', ''));
const candidate = resolve(opt('--candidate', ''));
const runs = Math.max(100, Number(opt('--runs', '100')));
const seed = Number(opt('--seed', '20261129'));
const out = opt('--out');
if (!opt('--baseline') || !opt('--candidate')) { console.error('need --baseline and --candidate'); process.exit(2); }

const { generateProject } = await import(pathToFileURL(join(HERE, 'scale-project.mjs')).href);
const git = (a, cwd) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const base = mkdtempSync(join(tmpdir(), 'unshit-perf4-'));
const work = join(base, 'project');
generateProject(work, 1000, seed);
git(['init', '-q'], work); git(['config', 'user.email', 't@t'], work); git(['config', 'user.name', 't'], work);
git(['add', '-A'], work); git(['commit', '-qm', 'init', '--no-gpg-sign'], work);
const edited = 'src/features/feature00/module0000.ts';
writeFileSync(join(work, edited), readFileSync(join(work, edited), 'utf8') + '\nexport const perfProbe = 1;\n');
const hookPayload = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: edited, content: readFileSync(join(work, edited), 'utf8') } });

const time = (bin, cliArgs, input) => {
  const t = process.hrtime.bigint();
  const r = spawnSync(process.execPath, [bin, ...cliArgs], { cwd: work, input, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, NO_COLOR: '1' } });
  return { ms: Number(process.hrtime.bigint() - t) / 1e6, status: r.status };
};
const cases = {
  'guard-files-warm': { args: ['guard', work, '--changed'] },
  'guard-lines-warm': { args: ['guard', work, '--changed', '--lines'] },
  'guard-files-cold': { args: ['guard', work, '--changed', '--no-cache'] },
  'hook-warm': { args: ['hook', '--stdin'], input: hookPayload },
  'hook-cold': { args: ['hook', '--stdin', '--no-cache'], input: hookPayload },
};
const pct = (s, p) => { const i = (p / 100) * (s.length - 1); const lo = Math.floor(i); return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo); };
const sum = (xs) => { const s = [...xs].sort((a, b) => a - b); return { runs: s.length, min: s[0], p50: pct(s, 50), p95: pct(s, 95), max: s[s.length - 1] }; };

const raw = {}; const summary = {};
for (const bin of [baseline, candidate]) time(bin, ['scan', work, '--format', 'json']); // warm each build's cache
for (const [name, c] of Object.entries(cases)) {
  const samples = { baseline: [], candidate: [] }; const status = new Set();
  for (let i = 0; i < runs; i++) {
    const order = i % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
    for (const who of order) { const r = time(who === 'baseline' ? baseline : candidate, c.args, c.input); samples[who].push(r.ms); status.add(`${who}:${r.status}`); }
  }
  raw[name] = samples; summary[name] = { baseline: sum(samples.baseline), candidate: sum(samples.candidate), status: [...status].sort() };
  const b = summary[name].baseline, k = summary[name].candidate;
  console.log(`${name.padEnd(17)} base p50=${b.p50.toFixed(0)} p95=${b.p95.toFixed(0)} | cand p50=${k.p50.toFixed(0)} p95=${k.p95.toFixed(0)} | p50 ${((k.p50 / b.p50 - 1) * 100).toFixed(0)}% p95 ${((k.p95 / b.p95 - 1) * 100).toFixed(0)}% | ${[...new Set(summary[name].status)].join(' ')}`);
}
if (out) writeFileSync(out, JSON.stringify({ env: { node: process.version, platform: process.platform, arch: process.arch, runs, seed, files: 1000 }, summary, raw }, null, 1));
rmSync(base, { recursive: true, force: true });
