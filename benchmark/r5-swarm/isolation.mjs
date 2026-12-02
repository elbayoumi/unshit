import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { R, makeRepo, resetRepo, treeHash, run, git, fixed } from './lib.mjs';
const dir = `${R}/iso`; makeRepo(dir, 6); const base = git(dir, 'rev-parse', 'HEAD').trim();
const results = [];
const note = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${detail}`); };
const plan = (m) => { const f = `${R}/plan.json`; writeFileSync(f, JSON.stringify(m)); return { STUB_PLAN: f, STUB_DELAY_MS: '100' }; };
const modes = { 'src/m1.ts': 'ok', 'src/m2.ts': 'crash', 'src/m3.ts': 'outscope', 'src/m4.ts': 'verifyfail', 'src/m5.ts': 'big', 'src/m6.ts': 'noop' };
for (const [label, args] of [['single --ai', ['fix', '.', '--apply', '--ai', '--max-files', '6']], ['swarm', ['fix', '.', '--swarm', '--apply', '--concurrency', '3', '--max-files', '6']]]) {
  resetRepo(dir, base); const h0 = treeHash(dir);
  const r = await run(dir, args, plan(modes));
  const h1 = treeHash(dir); const changed = h1.filter((x) => !h0.includes(x)).map((x) => x.split(':')[0]);
  const expected = ['src/m1.ts'];
  note(`${label}: only the verified in-scope edit lands`, JSON.stringify(changed.sort()) === JSON.stringify(expected), `changed=${changed.join(',')} exit=${r.code}`);
  note(`${label}: landed content is the agent's output`, readFileSync(join(dir, 'src/m1.ts'), 'utf8') === fixed(`export function f1(x: any, y: any): number {\n  return (x as any) + (y as any);\n}\n`), '');
  note(`${label}: HEAD unchanged and no leftovers`, git(dir, 'rev-parse', 'HEAD').trim() === base && !existsSync(join(dir, '.unshit/lock')) && git(dir, 'worktree', 'list').trim().split('\n').length === 1, `worktrees=${git(dir, 'worktree', 'list').trim().split('\n').length} lock=${existsSync(join(dir, '.unshit/lock'))}`);
}
// kill -9 while the agent is working
for (const label of ['single --ai', 'swarm']) {
  const args = label === 'swarm' ? ['fix', '.', '--swarm', '--apply', '--concurrency', '3', '--max-files', '6'] : ['fix', '.', '--apply', '--ai', '--max-files', '6'];
  resetRepo(dir, base); const h0 = treeHash(dir);
  const all = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/m${i + 1}.ts`, 'slow']));
  const r = await run(dir, args, plan(all), { killAfterMs: 1200 });
  const same = JSON.stringify(treeHash(dir)) === JSON.stringify(h0);
  const wt = git(dir, 'worktree', 'list').trim().split('\n').length - 1, lock = existsSync(join(dir, '.unshit/lock'));
  note(`${label}: kill -9 leaves the project tree byte-identical`, same, `killed=${r.killed}`);
  console.log(`     leftovers after kill: worktrees=${wt} lock=${lock}`);
  const again = await run(dir, args, plan({ 'src/m1.ts': 'ok' }));
  note(`${label}: a rerun after kill ${again.code === 2 || /already running/.test(again.out) ? 'is BLOCKED by the stale lock' : 'runs'}`, !(/already running/.test(again.out)), (again.out.match(/unshit fix[^\n]*/) || [''])[0]);
  const ab = await run(dir, ['fix', '.', '--abort'], {});
  note(`${label}: --abort clears worktrees and lock`, git(dir, 'worktree', 'list').trim().split('\n').length === 1 && !existsSync(join(dir, '.unshit/lock')), ab.out.trim());
}
// HEAD moves while agents run
resetRepo(dir, base);
const mv = await run(dir, ['fix', '.', '--swarm', '--apply', '--concurrency', '3', '--max-files', '6'], plan(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/m${i + 1}.ts`, 'slow']))), { injectCommitMs: 600 });
const touched = treeHash(dir).filter((x) => x.startsWith('src/m') && !x.startsWith('src/m1.ts:')).length;
note('swarm: HEAD moved mid-run, nothing is landed over it', !readFileSync(join(dir, 'src/m1.ts'), 'utf8').includes('unknown'), (mv.out.match(/unshit fix[^\n]*/) || [''])[0]);
writeFileSync(`${R}/isolation.json`, JSON.stringify(results, null, 1));
