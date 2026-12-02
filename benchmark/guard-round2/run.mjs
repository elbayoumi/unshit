import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const BIN = process.env.UNSHIT_BIN;
const WORK = process.env.WORK;
const SRC = { zustand: [process.env.ZUSTAND, 'src/vanilla.ts', 'ts'], commander: [process.env.COMMANDER, 'lib/command.js', 'js'], hono: [process.env.HONO, 'src/hono.ts', 'ts'] };
const git = (d, ...a) => execFileSync('git', a, { cwd: d, encoding: 'utf8', maxBuffer: 1 << 28 });

function prepare(name) {
  const [src] = SRC[name]; const dir = join(WORK, name);
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  execFileSync('git', ['clone', '-q', '--no-hardlinks', src, dir]);
  git(dir, 'config', 'user.email', 'a@b'); git(dir, 'config', 'user.name', 'x');
  return dir;
}
const reset = (d) => { git(d, 'reset', '-q', '--hard', 'HEAD'); git(d, 'clean', '-fdq'); };
const TIMER = 'function r2Timer() { setTimeout(() => { /* r2 */ }, 3000); }\n';
const RISKY = 'export function r2Risky(x: any) { return x; }\n';

const scenarios = {
  clean: (d, f) => writeFileSync(join(d, f), readFileSync(join(d, f), 'utf8') + '\n// r2 note\n'),
  newFinding: (d, f, kind) => writeFileSync(join(d, f), readFileSync(join(d, f), 'utf8') + '\n' + TIMER + (kind === 'ts' ? RISKY : '')),
  crossFile: (d, f, kind) => writeFileSync(join(d, kind === 'ts' ? 'src/r2-unused.ts' : 'lib/r2-unused.js'), 'export const unusedR2 = 1;\nexport function unusedR2Fn() { return 2; }\n'),
  cancelled: (d, f) => { const p = join(d, f); const o = readFileSync(p, 'utf8'); writeFileSync(p, o + '\n' + TIMER); git(d, 'add', f); writeFileSync(p, o); },
};

function changedRanges(d) {
  const ranges = new Map();
  const add = (f, s, e) => { if (!ranges.has(f)) ranges.set(f, []); ranges.get(f).push([s, e]); };
  const diff = git(d, 'diff', 'HEAD', '-U0', '--no-color');
  let file = null;
  for (const line of diff.split('\n')) {
    const m1 = /^\+\+\+ b\/(.*)$/.exec(line); if (m1) { file = m1[1]; continue; }
    const m2 = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (m2 && file) { const s = +m2[1], n = m2[2] === undefined ? 1 : +m2[2]; if (n > 0) add(file, s, s + n - 1); }
  }
  for (const f of git(d, 'ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean)) {
    if (f.startsWith('.unshit/')) continue;
    const n = readFileSync(join(d, f), 'utf8').split('\n').length; add(f, 1, n);
  }
  return ranges;
}

function fullScan(d) {
  const r = spawnSync(process.execPath, [BIN, 'scan', d, '--format', 'json', '--no-cache'], { encoding: 'utf8', maxBuffer: 1 << 29 });
  return JSON.parse(r.stdout).findings;
}

function expected(d, lines) {
  const ranges = changedRanges(d);
  return fullScan(d).filter((f) => (f.severity === 'error' || f.severity === 'warn') && ranges.has(f.file) &&
    (!lines || ranges.get(f.file).some(([s, e]) => f.span.line <= e && (f.span.endLine ?? f.span.line) >= s)))
    .map((f) => `${f.ruleId}|${f.file}|${f.span.line}`).sort();
}

function mcpGuard(d, args) {
  const req = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'unshit_guard', arguments: { root: d, changed: true, ...args } } });
  const r = spawnSync(process.execPath, [BIN, 'mcp'], { input: req + '\n', encoding: 'utf8', maxBuffer: 1 << 29 });
  const reply = JSON.parse(r.stdout.trim().split('\n')[0]);
  const payload = JSON.parse(reply.result.content[0].text);
  return { isError: reply.result.isError === true, passed: payload.passed, found: (payload.newFindings ?? []).map((f) => `${f.ruleId}|${f.file}|${f.span.line}`).sort() };
}
function cliExit(d, lines) {
  return spawnSync(process.execPath, [BIN, 'guard', d, '--changed', ...(lines ? ['--lines'] : [])], { encoding: 'utf8' }).status;
}

const rows = [];
for (const name of Object.keys(SRC)) {
  const dir = prepare(name); const [, file, kind] = SRC[name];
  for (const [sc, apply] of Object.entries(scenarios)) {
    reset(dir); apply(dir, file, kind);
    for (const lines of [true, false]) {
      const exp = expected(dir, lines);
      const m = mcpGuard(dir, lines ? { lines: true } : {});
      const code = cliExit(dir, lines);
      const expPass = exp.length === 0;
      const missing = exp.filter((x) => !m.found.includes(x)); const extra = m.found.filter((x) => !exp.includes(x));
      rows.push({ project: name, scenario: sc, scope: lines ? 'lines' : 'files', expected: exp.length, actual: m.found.length, missing: missing.length, extra: extra.length,
        mcpDecision: m.passed ? 'PASS' : 'FAIL', cliDecision: code === 0 ? 'PASS' : code === 1 ? 'FAIL' : `exit ${code}`, expectedDecision: expPass ? 'PASS' : 'FAIL',
        ok: missing.length === 0 && extra.length === 0 && (m.passed === expPass) && ((code === 0) === expPass), missingList: missing.slice(0, 3), extraList: extra.slice(0, 3) });
    }
  }
}
writeFileSync(join(WORK, 'results.json'), JSON.stringify(rows, null, 1));
for (const r of rows) console.log(`${r.ok ? 'OK  ' : 'DIFF'} ${r.project.padEnd(10)} ${r.scenario.padEnd(10)} ${r.scope.padEnd(5)} exp=${r.expected} act=${r.actual} missing=${r.missing} extra=${r.extra} exp:${r.expectedDecision} mcp:${r.mcpDecision} cli:${r.cliDecision}`);
