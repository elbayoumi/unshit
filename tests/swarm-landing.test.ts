import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';
import { runSwarmFix } from '../src/core/swarm-fixer.js';
import { abortSwarmFix, acquireFixLock, createWorktree, releaseFixLock, worktreeRoot } from '../src/core/swarm-runtime.js';

const execFileAsync = promisify(execFile);
const ORIGINAL = 'const value: any = 1;\nvoid value;\n';
const FIXED = 'const value: unknown = 1;\nvoid value;\n';

async function withRepo(
  files: Record<string, string>,
  agent: string[],
  fn: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-swarm-'));
  const binDir = await mkdtemp(join(tmpdir(), 'unshit-swarm-bin-'));
  const savedPath = process.env.PATH;
  try {
    for (const [name, content] of Object.entries({ '.gitignore': '.unshit/\n', ...files })) {
      await mkdir(join(dir, name, '..'), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    for (const args of [['init', '-q'], ['config', 'user.email', 't@e.com'], ['config', 'user.name', 'T'], ['add', '-A'], ['commit', '-qm', 'init']]) {
      await execFileAsync('git', args, { cwd: dir });
    }
    const script = agent[0]?.startsWith('#!') ? agent : ['#!/bin/sh', ...agent];
    await writeFile(join(binDir, 'opencode'), [...script, ''].join('\n'), 'utf8');
    await chmod(join(binDir, 'opencode'), 0o755);
    process.env.PATH = `${binDir}${delimiter}${savedPath ?? ''}`;
    await fn(dir);
  } finally {
    process.env.PATH = savedPath;
    await rm(dir, { recursive: true, force: true });
    await rm(binDir, { recursive: true, force: true });
  }
}

async function scanOf(dir: string, verifyCommand?: string) {
  const config = {
    ...DEFAULT_CONFIG,
    disabledRules: ['ts/unused-file', 'ts/unused-export', 'ts/unused-type-export'],
    aiRunner: 'opencode' as const,
    verifyCommand,
  };
  return runScan(dir, config);
}

const FIX_ALL = [
  'for f in a.ts b.ts c.ts; do',
  '  case "$*" in *"findings in $f."*) printf \'const value: unknown = 1;\\nvoid value;\\n\' > "$f";; esac',
  'done',
  'exit 0',
];
const THREE = { 'a.ts': ORIGINAL, 'b.ts': ORIGINAL, 'c.ts': ORIGINAL };

test('swarm --apply puts the verified patches in the project, not only in its report', async () => {
  await withRepo(THREE, FIX_ALL, async (dir) => {
    const summary = await runSwarmFix(await scanOf(dir, 'true'), { apply: true, concurrency: 3, allowVerify: true });
    assert.equal(summary.appliedCount, 3);
    for (const name of ['a.ts', 'b.ts', 'c.ts']) {
      assert.equal(await readFile(join(dir, name), 'utf8'), FIXED, name);
    }
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: dir });
    assert.equal(stdout.trim(), summary.baseSha);
  });
});

test('swarm --apply leaves the project alone for a failing verify and for an edit outside the file', async () => {
  const agent = [
    "case \"$(pwd)\" in *) ;; esac",
    "printf 'const value: unknown = 1;\\nvoid value;\\n' > a.ts",
    "printf 'const value: unknown = 1;\\nvoid value;\\n' > b.ts",
    "printf 'const touched = 1;\\n' > extra.ts",
  ];
  await withRepo({ 'a.ts': ORIGINAL, 'b.ts': ORIGINAL }, agent, async (dir) => {
    const summary = await runSwarmFix(await scanOf(dir, 'true'), { apply: true, allowVerify: true });
    assert.equal(summary.appliedCount, 0);
    assert.equal(await readFile(join(dir, 'a.ts'), 'utf8'), ORIGINAL);
    assert.equal(await readFile(join(dir, 'b.ts'), 'utf8'), ORIGINAL);
  });
  await withRepo({ 'a.ts': ORIGINAL }, FIX_ALL, async (dir) => {
    const summary = await runSwarmFix(await scanOf(dir, 'false'), { apply: true, allowVerify: true });
    assert.equal(summary.appliedCount, 0);
    assert.equal(await readFile(join(dir, 'a.ts'), 'utf8'), ORIGINAL);
  });
});

test('a lock left by a process that no longer exists is cleared; a live holder refuses with the way out', async () => {
  await withRepo({ 'a.ts': ORIGINAL }, FIX_ALL, async (dir) => {
    await mkdir(join(dir, '.unshit'), { recursive: true });
    await writeFile(join(dir, '.unshit', 'lock'), '2147483646\n', 'utf8');
    const summary = await runSwarmFix(await scanOf(dir, 'true'), { apply: true, allowVerify: true });
    assert.equal(summary.appliedCount, 1);
    await execFileAsync('git', ['reset', '-q', '--hard'], { cwd: dir });

    await writeFile(join(dir, '.unshit', 'lock'), `${process.pid}\n`, 'utf8');
    await assert.rejects(runSwarmFix(await scanOf(dir, 'true'), { apply: true, allowVerify: true }), /pid \d+.*unshit fix --abort/s);
    await assert.rejects(runFix(await scanOf(dir, 'true'), { apply: true, ai: true, allowVerify: true }), /unshit fix --abort/);
    assert.equal(await readFile(join(dir, '.unshit', 'lock'), 'utf8'), `${process.pid}\n`, 'a live holder keeps its lock');
  });
});

test('the agent gets a closed stdin, so one that reads it to the end does not hang', { timeout: 30_000 }, async () => {
  await withRepo({ 'a.ts': ORIGINAL }, ['cat >/dev/null', ...FIX_ALL], async (dir) => {
    const summary = await runSwarmFix(await scanOf(dir, 'true'), { apply: true, allowVerify: true });
    assert.equal(summary.appliedCount, 1);
  });
});

test('the agent is pointed at its worktree, not at the directory in the inherited PWD', async () => {
  // Node, because /bin/sh would silently correct a stale PWD and hide the bug.
  const agent = [
    '#!/usr/bin/env node',
    "const fs = require('fs'); const path = require('path');",
    "const dir = process.argv[process.argv.indexOf('--dir') + 1];",
    "if (path.resolve(dir) !== path.resolve(process.env.PWD)) process.exit(1);",
    "fs.writeFileSync(path.join(process.env.PWD, 'a.ts'), 'const value: unknown = 1;\\nvoid value;\\n');",
  ];
  await withRepo({ 'a.ts': ORIGINAL }, agent, async (dir) => {
    const savedPwd = process.env.PWD;
    process.env.PWD = dir;
    try {
      const summary = await runSwarmFix(await scanOf(dir, 'true'), { apply: false, allowVerify: true });
      assert.equal(summary.workers[0]?.status, 'ok');
      assert.equal(await readFile(join(dir, 'a.ts'), 'utf8'), ORIGINAL, 'a dry run must not touch the project');
    } finally {
      process.env.PWD = savedPwd;
    }
  });
});

test('an agent that edits the project through an absolute path is reported and nothing is landed', async () => {
  await withRepo({ 'a.ts': ORIGINAL, 'b.ts': ORIGINAL }, ['exit 0'], async (dir) => {
    // The agent writes to the user's tree by its absolute path, then "fails".
    const agent = ["#!/bin/sh", `printf 'const stray = 1;\\n' > '${dir}/stray.ts'`, 'exit 1'].join('\n');
    const bin = (process.env.PATH ?? '').split(delimiter)[0]!;
    await writeFile(join(bin, 'opencode'), `${agent}\n`, 'utf8');
    await assert.rejects(runSwarmFix(await scanOf(dir, 'true'), { apply: true, allowVerify: true }), /changed while the AI agent was running: stray\.ts/);
    await rm(join(dir, 'stray.ts'));
    const result = await runFix(await scanOf(dir, 'true'), { apply: true, ai: true, allowVerify: true });
    assert.match(JSON.stringify(result), /changed while the AI agent was running: stray\.ts/);
    assert.equal(await readFile(join(dir, 'b.ts'), 'utf8'), ORIGINAL);
  });
});

test('agent worktrees live outside the project and --abort finds them there', async () => {
  await withRepo({ 'a.ts': ORIGINAL }, ['pwd > "$UNSHIT_TEST_CWD"', 'exit 1'], async (dir) => {
    const seen = join(dir, '..', `${Date.now()}-agent-cwd`);
    process.env.UNSHIT_TEST_CWD = seen;
    try {
      await runSwarmFix(await scanOf(dir, 'true'), { apply: false, allowVerify: true });
      const cwd = (await readFile(seen, 'utf8')).trim();
      assert.ok(cwd.startsWith(await realpath(worktreeRoot(dir)).catch(() => worktreeRoot(dir))), cwd);
      assert.ok(!cwd.startsWith(await realpath(dir)), cwd);

      await createWorktree(dir, join(worktreeRoot(dir), 'left-behind'), 'HEAD');
      assert.equal(await abortSwarmFix(dir), 1);
      const { stdout } = await execFileAsync('git', ['worktree', 'list'], { cwd: dir });
      assert.equal(stdout.trim().split('\n').length, 1);
    } finally {
      delete process.env.UNSHIT_TEST_CWD;
      await rm(seen, { force: true });
    }
  });
});

test('a landing that cannot apply leaves your uncommitted work alone', async () => {
  await withRepo({ 'a.ts': ORIGINAL }, FIX_ALL, async (dir) => {
    // post-checkout runs when the staging worktree is created: after the agent, before the landing.
    const hook = join(dir, '.git', 'hooks', 'post-checkout');
    await writeFile(hook, [
      '#!/bin/sh',
      `case "$(pwd)" in *-staging) printf 'const mine = 1;\\n' > '${dir}/a.ts'; printf 'keep\\n' > '${dir}/note.txt';; esac`,
      '',
    ].join('\n'), 'utf8');
    await chmod(hook, 0o755);
    const summary = await runSwarmFix(await scanOf(dir, 'true'), { apply: true, allowVerify: true });
    assert.equal(summary.appliedCount, 0);
    assert.equal(await readFile(join(dir, 'a.ts'), 'utf8'), 'const mine = 1;\n');
    assert.equal(await readFile(join(dir, 'note.txt'), 'utf8'), 'keep\n');
  });
});

test('runs racing for the same stale lock: exactly one gets it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-lock-'));
  try {
    for (let round = 0; round < 50; round++) {
      await mkdir(join(dir, '.unshit'), { recursive: true });
      await writeFile(join(dir, '.unshit', 'lock'), '2147483646\n', 'utf8');
      const results = await Promise.allSettled(Array.from({ length: 6 }, () => acquireFixLock(dir)));
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, `round ${round}`);
      await releaseFixLock(dir);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
