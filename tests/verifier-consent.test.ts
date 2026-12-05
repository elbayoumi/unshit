import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';
import { runSwarmFix } from '../src/core/swarm-fixer.js';

const execFileAsync = promisify(execFile);
const ORIGINAL = 'const value = ({} as unknown as number);\nvoid value;\n';
const FIXED = 'const value = 2;\nvoid value;\n';

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

async function initGitRepo(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const full = join(dir, name);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, content, 'utf8');
  }
  await execFileAsync('git', ['init', '-q'], { cwd: dir });
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  await execFileAsync('git', ['add', '-A'], { cwd: dir });
  await execFileAsync('git', ['commit', '-qm', 'init'], { cwd: dir });
}

async function installFakeAi(binDir: string): Promise<void> {
  await mkdir(binDir, { recursive: true });
  const script = [
    '#!/bin/sh',
    `printf '${FIXED.replace(/\n/g, '\\n')}' > target.ts`,
    'exit 0',
    '',
  ].join('\n');
  const scriptPath = join(binDir, 'opencode');
  await writeFile(scriptPath, script, 'utf8');
  await chmod(scriptPath, 0o755);
}

test('plain fix never invokes the configured verifier', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-vc-plain-'));
  const marker = join(dir, 'verified.marker');
  try {
    await writeFile(join(dir, 'target.ts'), ORIGINAL, 'utf8');
    const config = { ...DEFAULT_CONFIG, disabledRules: ['ts/unused-file', 'ts/unused-export', 'ts/unused-type-export'], verifyCommand: `touch ${marker}` };
    const scan = await runScan(dir, config);
    await runFix(scan, { apply: false, ai: false });
    assert.equal(await exists(marker), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('deterministic --apply never invokes the configured verifier', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-vc-apply-'));
  const marker = join(dir, 'verified.marker');
  try {
    await writeFile(join(dir, 'target.ts'), ORIGINAL, 'utf8');
    const config = { ...DEFAULT_CONFIG, disabledRules: ['ts/unused-file', 'ts/unused-export', 'ts/unused-type-export'], verifyCommand: `touch ${marker}` };
    const scan = await runScan(dir, config);
    await runFix(scan, { apply: true, ai: false });
    assert.equal(await exists(marker), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('unapproved swarm never invokes the verifier and stops before workers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-vc-swarm-'));
  const marker = join(dir, 'verified.marker');
  try {
    await initGitRepo(dir, { 'target.ts': ORIGINAL });
    const config = { ...DEFAULT_CONFIG, disabledRules: ['ts/unused-file', 'ts/unused-export', 'ts/unused-type-export'], verifyCommand: `touch ${marker}` };
    const scan = await runScan(dir, config, [], { noCache: true });
    await assert.rejects(() => runSwarmFix(scan, { apply: false }), /allow-verify/);
    assert.equal(await exists(marker), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('approved swarm dry-run rejects a failing verification', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-vc-swarmfail-'));
  const binDir = await mkdtemp(join(tmpdir(), 'unshit-fake-bin-'));
  const savedPath = process.env.PATH;
  try {
    await initGitRepo(dir, { 'target.ts': ORIGINAL, 'extra.ts': 'export const extra = 1;\n' });
    await installFakeAi(binDir);
    process.env.PATH = `${binDir}${delimiter}${savedPath ?? ''}`;
    const config = { ...DEFAULT_CONFIG, disabledRules: ['ts/unused-file', 'ts/unused-export', 'ts/unused-type-export'], aiRunner: 'opencode' as const, verifyCommand: 'false' };
    const scan = await runScan(dir, config, [], { noCache: true });
    const summary = await runSwarmFix(scan, { apply: false, allowVerify: true });
    const failed = summary.workers.find((w) => !w.ok);
    assert.ok(failed);
    assert.equal(failed.reason, 'verifyCommand failed');
  } finally {
    process.env.PATH = savedPath;
    await rm(dir, { recursive: true, force: true });
    await rm(binDir, { recursive: true, force: true });
  }
});

test('approved --apply --ai rejects a failing verification', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-vc-aifail-'));
  const binDir = await mkdtemp(join(tmpdir(), 'unshit-fake-bin-'));
  const savedPath = process.env.PATH;
  try {
    await initGitRepo(dir, { 'target.ts': ORIGINAL, 'extra.ts': 'export const extra = 1;\n' });
    await installFakeAi(binDir);
    process.env.PATH = `${binDir}${delimiter}${savedPath ?? ''}`;
    const config = { ...DEFAULT_CONFIG, disabledRules: ['ts/unused-file', 'ts/unused-export', 'ts/unused-type-export'], aiRunner: 'opencode' as const, verifyCommand: 'false' };
    const scan = await runScan(dir, config);
    const summary = await runFix(scan, { apply: true, ai: true, allowVerify: true });
    assert.deepEqual(summary.aiReverted, ['target.ts']);
    assert.equal(await readFile(join(dir, 'target.ts'), 'utf8'), ORIGINAL);
  } finally {
    process.env.PATH = savedPath;
    await rm(dir, { recursive: true, force: true });
    await rm(binDir, { recursive: true, force: true });
  }
});

test('approved swarm with a passing verifier writes its marker', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-vc-swarmok-'));
  const binDir = await mkdtemp(join(tmpdir(), 'unshit-fake-bin-'));
  // Outside the project: a write into your tree during a swarm run stops it.
  const marker = join(binDir, 'verified.marker');
  const savedPath = process.env.PATH;
  try {
    await initGitRepo(dir, { 'target.ts': ORIGINAL, 'extra.ts': 'export const extra = 1;\n' });
    await installFakeAi(binDir);
    process.env.PATH = `${binDir}${delimiter}${savedPath ?? ''}`;
    const config = { ...DEFAULT_CONFIG, disabledRules: ['ts/unused-file', 'ts/unused-export', 'ts/unused-type-export'], aiRunner: 'opencode' as const, verifyCommand: `touch ${marker}` };
    const scan = await runScan(dir, config, [], { noCache: true });
    const summary = await runSwarmFix(scan, { apply: false, allowVerify: true });
    assert.ok(summary.workers.every((w) => w.ok));
    assert.equal(await exists(marker), true);
  } finally {
    process.env.PATH = savedPath;
    await rm(dir, { recursive: true, force: true });
    await rm(binDir, { recursive: true, force: true });
  }
});

test('CLI: fix --swarm without --allow-verify exits non-zero and never verifies', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-vc-cli-swarm-'));
  const marker = join(dir, 'verified.marker');
  try {
    await initGitRepo(dir, { 'target.ts': ORIGINAL });
    await writeFile(join(dir, 'unshit.config.json'), JSON.stringify({
      ...DEFAULT_CONFIG,
      disabledRules: ['ts/unused-file', 'ts/unused-export', 'ts/unused-type-export'],
      verifyCommand: `touch ${marker}`,
    }), 'utf8');
    await execFileAsync('git', ['add', '-A'], { cwd: dir });
    await execFileAsync('git', ['commit', '-qm', 'config'], { cwd: dir });
    const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
      const child = spawn(process.execPath, ['bin/unshit.js', 'fix', dir, '--swarm', '--no-cache'], { cwd: process.cwd(), env: process.env });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
      child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
      child.on('close', (c: number) => resolve({ stdout, stderr, code: c ?? 0 }));
    });
    assert.notEqual(code, 0);
    assert.match(stdout + stderr, /--allow-verify/);
    assert.equal(await exists(marker), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI: fix --apply --ai without --allow-verify exits non-zero, never verifies, leaves source untouched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-vc-cli-ai-'));
  const marker = join(dir, 'verified.marker');
  try {
    await initGitRepo(dir, { 'target.ts': ORIGINAL });
    await writeFile(join(dir, 'unshit.config.json'), JSON.stringify({
      ...DEFAULT_CONFIG,
      disabledRules: ['ts/unused-file', 'ts/unused-export', 'ts/unused-type-export'],
      verifyCommand: `touch ${marker}`,
    }), 'utf8');
    await execFileAsync('git', ['add', '-A'], { cwd: dir });
    await execFileAsync('git', ['commit', '-qm', 'config'], { cwd: dir });
    const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
      const child = spawn(process.execPath, ['bin/unshit.js', 'fix', dir, '--apply', '--ai', '--no-cache'], { cwd: process.cwd(), env: process.env });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
      child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
      child.on('close', (c: number) => resolve({ stdout, stderr, code: c ?? 0 }));
    });
    assert.notEqual(code, 0);
    assert.match(stdout + stderr, /--allow-verify/);
    assert.equal(await exists(marker), false);
    assert.equal(await readFile(join(dir, 'target.ts'), 'utf8'), ORIGINAL);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
