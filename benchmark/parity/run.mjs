#!/usr/bin/env node
// Default-output parity gate.
//
//   pnpm build && node benchmark/parity/run.mjs            # check against snapshot.json
//   node benchmark/parity/run.mjs --update                 # re-record (needs a written reason in the PR)
//
// Records a SHA-256 and the exit code of the default output of `scan` (json,
// human), `score` and `pin` for every frozen benchmark case. Any change
// to a default result of an existing command fails the gate, so new opt-in
// features cannot change what existing users see. Absolute paths are
// normalized, as is the baseline's creation time; nothing else is.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
const BIN = join(REPO_ROOT, 'bin', 'unshit.js');
const FROZEN = join(REPO_ROOT, 'benchmark', 'frozen');
const SNAPSHOT = join(HERE, 'snapshot.json');
const UPDATE = process.argv.includes('--update');
// `--only eval|holdout|hard-negatives` runs one suite (update merges into the snapshot).
const ONLY = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const CONCURRENCY = 8;

if (!existsSync(join(REPO_ROOT, 'dist', 'src', 'cli.js'))) {
  console.error('parity: missing dist/; run `pnpm build` first');
  process.exit(2);
}

const COMMANDS = {
  'scan-json': ['scan', '{dir}', '--format', 'json', '--no-cache'],
  'scan-human': ['scan', '{dir}', '--no-cache'],
  score: ['score', '{dir}', '--no-cache'],
  pin: ['pin', '{dir}', '--no-cache'],
};

function run(args, cwd) {
  return new Promise((done) => {
    execFile(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr });
    });
  });
}

const sha = (text) => createHash('sha256').update(text).digest('hex');
const normalize = (text, dir) => text.split(dir).join('<case>').split(REPO_ROOT).join('<repo>');

async function measure(suite, name) {
  const scratch = mkdtempSync(join(tmpdir(), 'unshit-parity-'));
  const dir = join(scratch, 'case');
  try {
    cpSync(join(FROZEN, suite, name), dir, { recursive: true, filter: (src) => !/(^|[\\/])\.unshit$/.test(src) });
    const out = {};
    for (const [label, template] of Object.entries(COMMANDS)) {
      const result = await run(template.map((part) => (part === '{dir}' ? dir : part)), scratch);
      let body = result.stdout;
      if (label === 'pin') {
        const file = join(dir, 'unshit.baseline.json');
        // `createdAt` is a wall-clock stamp; everything else in the baseline must stay identical.
        body = existsSync(file) ? readFileSync(file, 'utf8').replace(/"createdAt": "[^"]*"/, '"createdAt": "<time>"') : '';
      }
      out[label] = { exit: result.code, sha256: sha(normalize(body, dir)) };
    }
    return out;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// `--slice a:b` keeps cases a..b-1 of the selection, to split a long update across runs.
const SLICE = process.argv.includes('--slice') ? process.argv[process.argv.indexOf('--slice') + 1].split(':').map(Number) : null;
let cases = [];
for (const suite of ['eval', 'holdout', 'hard-negatives'].filter((name) => !ONLY || name === ONLY)) {
  for (const name of readdirSync(join(FROZEN, suite)).sort()) cases.push([suite, name]);
}

if (SLICE) cases = cases.slice(SLICE[0], SLICE[1]);

const results = {};
let next = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (next < cases.length) {
    const [suite, name] = cases[next++];
    results[`${suite}/${name}`] = await measure(suite, name);
  }
}));
const ordered = Object.fromEntries(Object.keys(results).sort().map((key) => [key, results[key]]));

if (UPDATE) {
  const previous = existsSync(SNAPSHOT) ? JSON.parse(readFileSync(SNAPSHOT, 'utf8')).cases : {};
  // Report what this recording changes so a re-record never hides a behaviour change.
  const changed = Object.keys(ordered).flatMap((key) => Object.keys(COMMANDS).filter((label) => previous[key] && (previous[key][label]?.sha256 !== ordered[key][label].sha256 || previous[key][label]?.exit !== ordered[key][label].exit)).map((label) => `${key} ${label}`));
  if (changed.length > 0) console.log(`parity: ${changed.length} recorded value(s) differ from the previous snapshot: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', ...' : ''}`);
  const kept = Object.fromEntries(Object.entries(previous).filter(([key]) => !(ONLY || SLICE) || !(key in ordered)));
  const merged = Object.fromEntries(Object.entries({ ...kept, ...ordered }).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(SNAPSHOT, `${JSON.stringify({ commands: Object.keys(COMMANDS), cases: merged }, null, 2)}\n`);
  console.log(`parity: recorded ${cases.length} cases x ${Object.keys(COMMANDS).length} commands`);
  process.exit(0);
}

const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
const diffs = [];
for (const key of new Set([...Object.keys(snapshot.cases).filter((k) => !ONLY || k.startsWith(`${ONLY}/`)), ...Object.keys(ordered)])) {
  const want = snapshot.cases[key];
  const got = ordered[key];
  if (!want || !got) { diffs.push(`${key}: ${want ? 'case missing from the tree' : 'case not in snapshot'}`); continue; }
  for (const label of Object.keys(COMMANDS)) {
    if (!want[label] || want[label].exit !== got[label].exit || want[label].sha256 !== got[label].sha256) {
      diffs.push(`${key} ${label}: exit ${want[label]?.exit} -> ${got[label].exit}, output changed`);
    }
  }
}
console.log(`parity: ${cases.length} cases x ${Object.keys(COMMANDS).length} commands, ${diffs.length} difference(s)`);
for (const line of diffs.slice(0, 40)) console.log(`  ${line}`);
console.log(diffs.length === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
process.exit(diffs.length === 0 ? 0 : 1);
