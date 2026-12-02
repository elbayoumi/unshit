import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
export const R = '/Volumes/data/tmp/r31-r5';
export const BIN = process.env.UNSHIT_BIN;
export const fixed = (s) => s.replace(/: any/g, ': unknown').replace(/as any/g, 'as unknown');
export const git = (d, ...a) => execFileSync('git', a, { cwd: d, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
export function makeRepo(dir, n) {
  rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, '.gitignore'), '.unshit/\n');
  writeFileSync(join(dir, 'package.json'), '{"name":"r5","version":"1.0.0","type":"module","main":"src/index.ts"}\n');
  writeFileSync(join(dir, 'unshit.config.json'), JSON.stringify({ verifyCommand: `node ${R}/verify.mjs`, aiRunner: 'opencode' }));
  writeFileSync(join(dir, 'README.md'), 'readme\n');
  let idx = '';
  for (let i = 1; i <= n; i++) {
    writeFileSync(join(dir, `src/m${i}.ts`), `export function f${i}(x: any, y: any): number {\n  return (x as any) + (y as any);\n}\n`);
    idx += `import { f${i} } from "./m${i}";\nconsole.log(f${i}(1, 2));\n`;
  }
  writeFileSync(join(dir, 'src/index.ts'), idx);
  git(dir, 'init', '-q'); git(dir, 'config', 'user.email', 'a@b'); git(dir, 'config', 'user.name', 'x');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init', '--no-gpg-sign');
}
export function resetRepo(dir, base) {
  try { git(dir, 'worktree', 'prune'); } catch {}
  for (const w of git(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).slice(1)) { try { git(dir, 'worktree', 'remove', '--force', w); } catch {} }
  git(dir, 'reset', '-q', '--hard', base); git(dir, 'clean', '-fdq'); git(dir, 'checkout', '-q', '--detach', base);
  rmSync(join(dir, '.unshit'), { recursive: true, force: true });
}
export function treeHash(dir) {
  const out = [];
  const walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === '.git' || (rel === '' && e.name === '.unshit')) continue;
    const p = join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(p, r); else out.push(`${r}:${createHash('sha1').update(readFileSync(p)).digest('hex')}`);
  } };
  walk(dir, ''); return out;
}
export function run(dir, args, env, { killAfterMs, injectCommitMs } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [BIN, ...args], { cwd: dir, env: { ...process.env, PATH: `${R}/stubbin:${process.env.PATH}`, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
    let killed = false;
    if (killAfterMs) setTimeout(() => { killed = true; try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, killAfterMs);
    if (injectCommitMs) setTimeout(() => { try { writeFileSync(join(dir, 'README.md'), 'moved\n'); git(dir, 'add', 'README.md'); git(dir, 'commit', '-qm', 'move', '--no-gpg-sign'); } catch {} }, injectCommitMs);
    child.on('close', (code) => resolve({ code, out, killed, ms: Date.now() - t0 }));
  });
}
