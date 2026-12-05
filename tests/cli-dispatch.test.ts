import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const BIN = join(ROOT, 'bin', 'unshit.js');

function run(args: string[]) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
}

test('cli dispatch: help exits 0 and prints usage', () => {
  const r = run(['help']);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /^unshit <command> \[path\] \[options\]/);
  assert.match(r.stdout, /hook \[file\]/);
});

test('cli dispatch: unknown command exits 2 with guidance', () => {
  const r = run(['definitely-not-a-command']);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^Unknown command: definitely-not-a-command\. Run `unshit help`\.\n$/);
});


test('cli dispatch: scan --abort does not clean stale worktrees', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-scan-abort-'));
  try {
    await mkdir(join(dir, '.unshit', 'wt', 'foo'), { recursive: true });
    await writeFile(join(dir, '.unshit', 'wt', 'foo', 'f.txt'), 'x', 'utf8');
    await writeFile(join(dir, '.unshit', 'lock'), 'lock', 'utf8');

    const r = run(['scan', dir, '--abort']);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /removed .* stale worktree/);
    assert.equal(await readFile(join(dir, '.unshit', 'wt', 'foo', 'f.txt'), 'utf8'), 'x');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('cli dispatch: a file as [path] exits 2 with a clear message, not a fatal ENOTDIR', () => {
  for (const cmd of ['scan', 'score']) {
    const r = run([cmd, join(ROOT, 'package.json'), '--no-cache']);
    assert.equal(r.status, 2, cmd);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, new RegExp(`^unshit ${cmd}: path must be a directory, got a file: .*package\\.json\n$`));
    assert.doesNotMatch(r.stderr, /ENOTDIR|fatal/);
  }
});

test('cli dispatch: guard --changed with a file as [path] exits 2 with the same clear message', () => {
  const r = run(['guard', join(ROOT, 'package.json'), '--changed', '--no-cache']);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^unshit guard: path must be a directory, got a file: .*package\.json\n$/);
});

test('cli dispatch: --strict is rejected by every command except score, including early handlers', () => {
  for (const cmd of ['help', 'init', 'skills', 'notes']) {
    const r = run([cmd, '--strict']);
    assert.equal(r.status, 2, cmd);
    assert.equal(r.stdout, '', cmd);
    assert.equal(r.stderr, '--strict is only supported by `unshit score`.\n', cmd);
  }
});
