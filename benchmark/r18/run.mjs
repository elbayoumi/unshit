#!/usr/bin/env node
// Round 18: run unshit and knip on installed project copies, keep raw output and timings.
// Usage: node benchmark/r18/run.mjs --out <dir> --knip <knip bin> <project> [project ...]
// knip executes project config files: start this under a sanitized environment (env -i).
import { spawnSync } from 'node:child_process';
import { mkdirSync, openSync, closeSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { loadavg } from 'node:os';

const UNSHIT_BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'unshit.js');
const WARMUP_RUNS = 1;
const MEASURED_RUNS = 5;

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  if (i < 0) throw new Error(`missing ${name}`);
  return resolve(args.splice(i, 2)[1]);
};
const outDir = opt('--out');
const knipBin = opt('--knip');
const git = (cwd, ...a) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' }).stdout.trim();

for (const project of args.map((a) => resolve(a))) {
  const name = basename(project);
  const raw = join(outDir, name);
  mkdirSync(raw, { recursive: true });
  const meta = { project: name, sha: git(project, 'rev-parse', 'HEAD'), node: process.version, loadAtStart: loadavg(), tools: {} };
  const tools = {
    // --no-cache: knip runs without a cache by default, so unshit must too.
    unshit: [process.execPath, [UNSHIT_BIN, 'scan', project, '--format', 'json', '--no-cache']],
    knip: [knipBin, ['--reporter', 'json', '--no-progress']],
  };
  for (const [tool, [cmd, cmdArgs]] of Object.entries(tools)) {
    const runs = [];
    let status;
    let stderr = '';
    for (let i = 0; i < WARMUP_RUNS + MEASURED_RUNS; i++) {
      rmSync(join(project, '.unshit'), { recursive: true, force: true });
      const fd = openSync(join(raw, `${tool}.json`), 'w');
      const t0 = performance.now();
      const result = spawnSync(cmd, cmdArgs, { cwd: project, stdio: ['ignore', fd, 'pipe'], timeout: 900_000, maxBuffer: 64 * 1024 * 1024 });
      const ms = performance.now() - t0;
      closeSync(fd);
      status = result.status ?? String(result.error?.code ?? result.signal);
      stderr = result.stderr?.toString() ?? '';
      if (i >= WARMUP_RUNS) runs.push(Math.round(ms));
    }
    writeFileSync(join(raw, `${tool}.stderr.txt`), stderr);
    const medianMs = [...runs].sort((a, b) => a - b)[Math.floor(runs.length / 2)];
    meta.tools[tool] = { medianMs, runs, exit: status };
    console.log(`${name} ${tool}: median ${medianMs} ms, runs ${runs.join('/')}, exit ${status}`);
  }
  meta.treeAfter = git(project, 'status', '--porcelain');
  writeFileSync(join(raw, 'meta.json'), JSON.stringify(meta, null, 2));
}
