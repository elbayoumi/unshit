import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { R, makeRepo, resetRepo, treeHash, git, run, fixed } from './lib.mjs';
const [w, from, to] = process.argv.slice(2).map(Number);
const dir = `${R}/fz${w}`; makeRepo(dir, 8); const base = git(dir, 'rev-parse', 'HEAD').trim();
const planFile = `${R}/plan-fz${w}.json`;
const rng = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const DIST = [['ok', 50], ['slow', 5], ['crash', 12], ['noop', 10], ['outscope', 10], ['verifyfail', 9], ['big', 4]];
const pick = (r) => { let x = r() * 100; for (const [m, p] of DIST) { if ((x -= p) < 0) return m; } return 'ok'; };
const h0 = (resetRepo(dir, base), treeHash(dir));
const orig = Object.fromEntries(h0.map((e) => [e.split(':')[0], e.split(':')[1]]));
const out = [];
for (let i = from; i < to; i++) {
  const r = rng(1000 + i); const modes = {}; for (let k = 1; k <= 8; k++) modes[`src/m${k}.ts`] = pick(r);
  const conc = [2, 4, 8][Math.floor(r() * 3)];
  writeFileSync(planFile, JSON.stringify(modes)); resetRepo(dir, base);
  const res = await run(dir, ['fix', '.', '--swarm', '--apply', '--concurrency', String(conc), '--max-files', '8'], { STUB_PLAN: planFile, STUB_DELAY_MS: '50' });
  const now = Object.fromEntries(treeHash(dir).map((e) => [e.split(':')[0], e.split(':')[1]]));
  const bad = [];
  const okFiles = Object.keys(modes).filter((f) => modes[f] === 'ok' || modes[f] === 'slow');
  for (const f of Object.keys(orig)) {
    const expectChanged = okFiles.includes(f);
    const content = existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null;
    if (content === null) { bad.push(`missing ${f}`); continue; }
    if (expectChanged) { const want = fixed(readFileSync(join(R, 'base-src', f.replace('src/', '')), 'utf8')); if (content !== want) bad.push(`I1 not landed ${f}`); }
    else if (now[f] !== orig[f]) bad.push(`I1 changed ${f}`);
    if (/^(<<<<<<<|=======|>>>>>>>)/m.test(content) || /BROKEN|\/\/ pad /.test(content)) bad.push(`I3 marker ${f}`);
  }
  for (const f of Object.keys(now)) if (!(f in orig)) bad.push(`I1 new file ${f}`);
  if (git(dir, 'rev-parse', 'HEAD').trim() !== base) bad.push('I2 HEAD moved');
  if (existsSync(join(dir, '.unshit/lock'))) bad.push('I4 lock left');
  if (git(dir, 'worktree', 'list').trim().split('\n').length !== 1) bad.push('I4 worktrees left');
  if (git(dir, 'status', '--porcelain').split('\n').some((l) => /^(UU|AA|DD|AU|UA|DU|UD)/.test(l))) bad.push('I5 unmerged');
  out.push({ run: i, conc, modes, ok: okFiles.length, code: res.code, bad });
  if (bad.length) console.log(`CORRUPT run ${i}: ${bad.join('; ')}`);
}
writeFileSync(`${R}/fuzz-${w}.json`, JSON.stringify(out)); console.log(`worker ${w}: ${out.length} runs, corrupt=${out.filter((x) => x.bad.length).length}`);
