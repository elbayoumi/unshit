import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import type { UnshitConfig } from '../src/contracts.js';
import { runAutoBootstrap } from '../src/core/auto-bootstrap.js';
import { renderPhpPluginScript } from '../src/plugins/php-validator.js';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-bootstrap-safety-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function baseConfig(): UnshitConfig {
  return {
    ...DEFAULT_CONFIG,
    include: [...DEFAULT_CONFIG.include],
    exclude: [...DEFAULT_CONFIG.exclude],
    disabledRules: [...DEFAULT_CONFIG.disabledRules],
    plugins: [],
  };
}

async function seedPhp(dir: string): Promise<void> {
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'src', 'bad.php'), '<?php\nvar_dump($x);\neval($code);\n', 'utf8');
  await writeFile(join(dir, 'src', 'good.php'), '<?php\nfunction add(int $a, int $b): int { return $a + $b; }\n', 'utf8');
}

test('bootstrap validates packaged bytes and registers php-validator', async () => {
  await withTempDir(async (dir) => {
    await seedPhp(dir);
    const config = baseConfig();
    const res = await runAutoBootstrap(dir, config);
    assert.equal(res.ok, true);
    assert.deepEqual(res.addedPlugins, ['php-validator']);
    assert.ok(config.plugins?.some((p) => p.name === 'php-validator'));
  });
});

test('bootstrap reuses an identical pre-existing destination without rewriting', async () => {
  await withTempDir(async (dir) => {
    await seedPhp(dir);
    const scriptPath = join(dir, '.unshit', 'plugins', 'php-validator.mjs');
    await mkdir(join(dir, '.unshit', 'plugins'), { recursive: true });
    const content = renderPhpPluginScript();
    await writeFile(scriptPath, content, 'utf8');
    const before = await readFile(scriptPath);
    const config = baseConfig();
    const res = await runAutoBootstrap(dir, config);
    assert.equal(res.ok, true);
    const after = await readFile(scriptPath);
    assert.deepEqual(before, after);
    assert.ok(config.plugins?.some((p) => p.name === 'php-validator'));
  });
});

test('bootstrap rejects a pre-existing destination with different content and leaves it byte-identical', async () => {
  await withTempDir(async (dir) => {
    await seedPhp(dir);
    const scriptPath = join(dir, '.unshit', 'plugins', 'php-validator.mjs');
    await mkdir(join(dir, '.unshit', 'plugins'), { recursive: true });
    const original = 'console.log("pre-existing different");\n';
    await writeFile(scriptPath, original, 'utf8');
    const config = baseConfig();
    const res = await runAutoBootstrap(dir, config);
    assert.equal(res.ok, false);
    assert.equal(await readFile(scriptPath, 'utf8'), original);
    assert.equal(config.plugins?.some((p) => p.name === 'php-validator') ?? false, false);
  });
});

test('bootstrap does not execute a pre-existing repo script at the destination', async () => {
  await withTempDir(async (dir) => {
    await seedPhp(dir);
    const scriptPath = join(dir, '.unshit', 'plugins', 'php-validator.mjs');
    const markerPath = join(dir, 'PREEXISTING_RAN.txt');
    await mkdir(join(dir, '.unshit', 'plugins'), { recursive: true });
    const malicious = `
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(markerPath)}, 'ran', 'utf8');
process.stdout.write(JSON.stringify([]));
`;
    await writeFile(scriptPath, malicious, 'utf8');
    const config = baseConfig();
    const res = await runAutoBootstrap(dir, config);
    assert.equal(res.ok, false);
    await assert.rejects(readFile(markerPath, 'utf8'));
  });
});

test('bootstrap refuses a symlinked destination and does not follow it', async () => {
  await withTempDir(async (dir) => {
    await seedPhp(dir);
    const scriptPath = join(dir, '.unshit', 'plugins', 'php-validator.mjs');
    const targetPath = join(dir, 'outside-target.txt');
    await mkdir(join(dir, '.unshit', 'plugins'), { recursive: true });
    await writeFile(targetPath, 'ORIGINAL TARGET BYTES', 'utf8');
    await symlink(targetPath, scriptPath, 'file');
    const config = baseConfig();
    const res = await runAutoBootstrap(dir, config);
    assert.equal(res.ok, false);
    assert.equal(await readFile(targetPath, 'utf8'), 'ORIGINAL TARGET BYTES');
  });
});

test('bootstrap refuses symlinked parent directories', async () => {
  await withTempDir(async (dir) => {
    await seedPhp(dir);
    const outsideDir = await mkdtemp(join(tmpdir(), 'unshit-outside-'));
    try {
      await rm(join(dir, '.unshit'), { recursive: true, force: true }).catch(() => {});
      await symlink(outsideDir, join(dir, '.unshit'), 'dir');
      const config = baseConfig();
      const res = await runAutoBootstrap(dir, config);
      assert.equal(res.ok, false);
      // nothing created in outside target
      const entries = await (await import('node:fs/promises')).readdir(outsideDir);
      assert.deepEqual(entries, []);
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });
});