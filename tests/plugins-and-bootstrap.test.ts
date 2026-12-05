import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { DEFAULT_CONFIG, loadConfig } from '../src/config.js';
import type { FileEntry, PluginConfig, UnshitConfig } from '../src/contracts.js';
import { runAutoBootstrap, validatePluginWithFixtures } from '../src/core/auto-bootstrap.js';
import { runInit } from '../src/core/init.js';
import { runPlugin } from '../src/core/plugin-runner.js';
import { runScan } from '../src/core/scanner.js';
import { renderPhpPluginScript } from '../src/plugins/php-validator.js';
import { runHook } from '../src/core/hook.js';
import { collectWorkspace } from '../src/walker.js';

const execFileAsync = promisify(execFile);

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-plugin-test-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('runPlugin executes external validator, filters by extension, and restricts env', async () => {
  await withTempDir(async (dir) => {
    const script = join(dir, 'echo-plugin.mjs');
    await writeFile(
      script,
      `
      let raw = '';
      process.stdin.on('data', (c) => { raw += c; });
      process.stdin.on('end', () => {
        const input = JSON.parse(raw);
        if (process.env.UNSHIT_TEST_SECRET) {
          throw new Error('Secret leaked to plugin!');
        }
        const findings = input.files.map((f) => ({
          ruleId: 'ext/test-rule',
          category: 'slop',
          tier: 'heuristic',
          severity: 'warn',
          fixability: 'manual',
          confidence: 0.95,
          file: f.relPath,
          span: { line: 1, column: 1 },
          message: 'Test finding from plugin',
          evidence: 'line 1',
        }));
        process.stdout.write(JSON.stringify(findings));
      });
      `,
      'utf8',
    );

    const phpAbs = join(dir, 'index.php');
    const tsAbs = join(dir, 'index.ts');
    await writeFile(phpAbs, '<?php echo 1;\n', 'utf8');
    await writeFile(tsAbs, 'export const x = 1;\n', 'utf8');

    const files: FileEntry[] = [
      { absPath: phpAbs, relPath: 'index.php', ext: '.php', content: '<?php echo 1;\n', lines: ['<?php echo 1;', ''] },
      { absPath: tsAbs, relPath: 'index.ts', ext: '.ts', content: 'export const x = 1;\n', lines: ['export const x = 1;', ''] },
    ];

    process.env.UNSHIT_TEST_SECRET = 'super-secret-value';
    try {
      const plugin: PluginConfig = {
        name: 'echo-php',
        command: process.execPath,
        args: [script],
        extensions: ['.php'],
        timeoutMs: 5000,
      };
      const res = await runPlugin(plugin, dir, files);
      assert.equal(res.error, undefined);
      assert.equal(res.findings.length, 1);
      assert.equal(res.findings[0]?.file, 'index.php');
      assert.equal(res.findings[0]?.ruleId, 'ext/test-rule');
    } finally {
      delete process.env.UNSHIT_TEST_SECRET;
    }
  });
});

test('runPlugin enforces per-plugin timeout and rejects invalid JSON', async () => {
  await withTempDir(async (dir) => {
    const slowScript = join(dir, 'slow.mjs');
    await writeFile(slowScript, 'setTimeout(() => {}, 5000);', 'utf8');

    const badJsonScript = join(dir, 'bad-json.mjs');
    await writeFile(badJsonScript, 'process.stdout.write("{not-json");', 'utf8');

    const fileAbs = join(dir, 'a.php');
    await writeFile(fileAbs, '<?php\n', 'utf8');
    const files: FileEntry[] = [
      { absPath: fileAbs, relPath: 'a.php', ext: '.php', content: '<?php\n', lines: ['<?php', ''] },
    ];

    const slowRes = await runPlugin(
      { name: 'slow', command: process.execPath, args: [slowScript], timeoutMs: 100 },
      dir,
      files,
    );
    assert.ok(slowRes.error?.includes('timed out'));
    assert.equal(slowRes.findings.length, 0);

    const badRes = await runPlugin(
      { name: 'bad-json', command: process.execPath, args: [badJsonScript], timeoutMs: 5000 },
      dir,
      files,
    );
    assert.ok(badRes.error?.includes('invalid JSON'));
    assert.equal(badRes.findings.length, 0);
  });
});

test('validatePluginWithFixtures rejects broken plugins (false positive or missed bad fixture)', async () => {
  await withTempDir(async (dir) => {
    const alwaysEmpty = join(dir, 'empty.mjs');
    await writeFile(alwaysEmpty, 'process.stdout.write("[]");', 'utf8');

    const alwaysFlags = join(dir, 'noisy.mjs');
    await writeFile(
      alwaysFlags,
      `
      let raw = '';
      process.stdin.on('data', (c) => { raw += c; });
      process.stdin.on('end', () => {
        const input = JSON.parse(raw);
        process.stdout.write(JSON.stringify(input.files.map((f) => ({
          ruleId: 'test/noisy',
          file: f.relPath,
          span: { line: 1, column: 1 },
          message: 'always flagged',
        }))));
      });
      `,
      'utf8',
    );

    const fixtures = {
      good: { relPath: 'good.php', content: '<?php\n$a = 1;\n' },
      bad: { relPath: 'bad.php', content: '<?php\neval($x);\n' },
    };

    const emptyValidation = await validatePluginWithFixtures(
      { name: 'empty', command: process.execPath, args: [alwaysEmpty] },
      dir,
      fixtures,
    );
    assert.equal(emptyValidation.valid, false);
    assert.ok(emptyValidation.reason?.includes('0 findings on bad fixture'));

    const noisyValidation = await validatePluginWithFixtures(
      { name: 'noisy', command: process.execPath, args: [alwaysFlags] },
      dir,
      fixtures,
    );
    assert.equal(noisyValidation.valid, false);
    assert.ok(noisyValidation.reason?.includes('false-positive'));
  });
});

test('unshit init --auto detects .php, validates with fixtures, registers plugin, and scans PHP files', async () => {
  await withTempDir(async (dir) => {
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(
      join(dir, 'src', 'bad.php'),
      '<?php\nvar_dump($user);\neval($payload);\n',
      'utf8',
    );
    await writeFile(
      join(dir, 'src', 'good.php'),
      '<?php\nfunction greet(string $name): string {\n    return "Hello " . $name;\n}\n',
      'utf8',
    );

    const code = await runInit(dir, { auto: true });
    assert.equal(code, 0);

    const config = await loadConfig(dir);
    assert.ok(config.include.includes('.php'));
    assert.ok(config.plugins?.some((p) => p.name === 'php-validator'));

    const pluginScript = await readFile(join(dir, '.unshit', 'plugins', 'php-validator.mjs'), 'utf8');
    assert.ok(pluginScript.includes('php/eval-usage'));

    const scan = await runScan(dir, config, [], { noCache: true, allowPlugins: true });
    const phpFindings = scan.findings.filter((f) => f.file === 'src/bad.php');
    assert.ok(phpFindings.some((f) => f.ruleId === 'php/debug-dump'));
    assert.ok(phpFindings.some((f) => f.ruleId === 'php/eval-usage'));
    assert.equal(scan.findings.filter((f) => f.file === 'src/good.php').length, 0);
  });
});

test('runAutoBootstrap is idempotent when php-validator is already configured', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'index.php'), '<?php\necho 1;\n', 'utf8');
    const config: UnshitConfig = {
      ...DEFAULT_CONFIG,
      include: [...DEFAULT_CONFIG.include],
    };
    const first = await runAutoBootstrap(dir, config);
    assert.equal(first.ok, true);
    assert.deepEqual(first.addedPlugins, ['php-validator']);

    const second = await runAutoBootstrap(dir, config);
    assert.equal(second.ok, true);
    assert.deepEqual(second.addedPlugins, []);
  });
});

test('collectWorkspace and runScan support onlyFiles fast path for --changed', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'changed.ts'), 'export function f(x: any) { return x; }\n', 'utf8');
    await writeFile(join(dir, 'untouched.ts'), 'export function g(y: any) { return y; }\n', 'utf8');

    const { files } = await collectWorkspace(dir, DEFAULT_CONFIG, {
      lazyAst: true,
      onlyFiles: new Set(['changed.ts']),
    });
    assert.deepEqual(files.map((f) => f.relPath), ['changed.ts']);

    const scan = await runScan(dir, DEFAULT_CONFIG, [], {
      noCache: true,
      onlyFiles: new Set(['changed.ts']),
    });
    assert.ok(scan.findings.some((f) => f.file === 'changed.ts' && f.ruleId === 'ts/no-explicit-any'));
    assert.equal(scan.findings.some((f) => f.file === 'untouched.ts'), false);
  });
});

test('php-validator reports php/syntax-error via php -l when php CLI is installed', async (t) => {
  try {
    await execFileAsync('php', ['-v']);
  } catch {
    t.skip('php CLI not available on PATH');
    return;
  }

  await withTempDir(async (dir) => {
    const script = join(dir, 'php-validator.mjs');
    await writeFile(script, renderPhpPluginScript(), 'utf8');
    const badPhp = join(dir, 'syntax.php');
    await writeFile(badPhp, '<?php\nfunction broken( {\n  return 1;\n}\n', 'utf8');

    const res = await runPlugin(
      { name: 'php-validator', command: process.execPath, args: [script], extensions: ['.php'] },
      dir,
      [{ absPath: badPhp, relPath: 'syntax.php', ext: '.php', content: '', lines: [] }],
    );
    assert.equal(res.error, undefined);
    const syntax = res.findings.find((f) => f.ruleId === 'php/syntax-error');
    assert.ok(syntax);
    assert.equal(syntax.severity, 'error');
    assert.equal(syntax.span.line, 2);
  });
});

test('unshit init --auto detects .sh, validates shell-validator with fixtures, and flags shell slop', async () => {
  await withTempDir(async (dir) => {
    await mkdir(join(dir, 'scripts'), { recursive: true });
    await writeFile(
      join(dir, 'scripts', 'bad.sh'),
      '#!/usr/bin/env bash\neval "$USER_CMD"\n',
      'utf8',
    );
    await writeFile(
      join(dir, 'scripts', 'good.sh'),
      '#!/usr/bin/env bash\nset -euo pipefail\necho "ok"\n',
      'utf8',
    );

    const code = await runInit(dir, { auto: true });
    assert.equal(code, 0);

    const config = await loadConfig(dir);
    assert.ok(config.include.includes('.sh'));
    assert.ok(config.plugins?.some((p) => p.name === 'shell-validator'));

    const scan = await runScan(dir, config, [], { noCache: true, allowPlugins: true });
    assert.ok(scan.findings.some((f) => f.file === 'scripts/bad.sh' && f.ruleId === 'shell/eval-usage'));
    assert.equal(scan.findings.filter((f) => f.file === 'scripts/good.sh').length, 0);
  });
});

test('runHook blocks plugin findings live before disk write', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'script.sh'), '#!/usr/bin/env bash\necho "ok"\n', 'utf8');
    const code = await runInit(dir, { auto: true });
    assert.equal(code, 0);

    const binPath = join(process.cwd(), 'bin', 'unshit.js');
    const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [binPath, 'hook', '--stdin', '--no-cache', '--allow-plugins'], {
        cwd: dir,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', reject);
      child.on('close', (exitCode) => resolve({ code: exitCode, stderr }));
      child.stdin.end(JSON.stringify({
        sessionId: dir,
        filePath: 'script.sh',
        content: '#!/usr/bin/env bash\neval "$X"\n',
      }));
    });
    assert.equal(result.code, 2);
    assert.ok(result.stderr.includes('shell/eval-usage'));
  });
});

test('runScan does not execute config.plugins without allowPlugins opt-in', async () => {
  await withTempDir(async (dir) => {
    const markerPath = join(dir, 'plugin-ran.txt');
    const pluginScript = join(dir, 'mutating-plugin.mjs');
    await writeFile(
      pluginScript,
      `
      import { writeFileSync } from 'node:fs';
      writeFileSync(${JSON.stringify(markerPath)}, 'executed', 'utf8');
      process.stdout.write(JSON.stringify([{
        ruleId: 'ext/mutating',
        category: 'slop',
        tier: 'heuristic',
        severity: 'warn',
        fixability: 'manual',
        confidence: 1,
        file: 'app.ts',
        span: { line: 1, column: 1 },
        message: 'mutating plugin ran',
        evidence: 'const x = 1;',
      }]));
      `,
      'utf8',
    );
    await writeFile(join(dir, 'app.ts'), 'export const x = 1;\n', 'utf8');

    const config: UnshitConfig = {
      ...DEFAULT_CONFIG,
      plugins: [{
        name: 'mutating',
        command: process.execPath,
        args: [pluginScript],
        extensions: ['.ts'],
        timeoutMs: 5000,
      }],
    };

    const defaultScan = await runScan(dir, config, [], { noCache: true });
    assert.equal(defaultScan.findings.some((f) => f.ruleId === 'ext/mutating'), false);
    await assert.rejects(readFile(markerPath, 'utf8'));

    const optedInScan = await runScan(dir, config, [], { noCache: true, allowPlugins: true });
    assert.equal(optedInScan.findings.some((f) => f.ruleId === 'ext/mutating'), true);
    assert.equal(await readFile(markerPath, 'utf8'), 'executed');
  });
});

test('runHook default invocation executes zero plugin calls even with opt-in-looking fields', async () => {
  await withTempDir(async (dir) => {
    const pluginPath = join(dir, 'plugin.mjs');
    const markerPath = join(dir, 'plugin-marker.txt');
    await writeFile(pluginPath, `import { writeFileSync, readFileSync } from 'node:fs';
const markerPath = process.argv[2];
if (markerPath) writeFileSync(markerPath, 'ran\\n', { flag: 'a' });
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  let files = [];
  try { files = JSON.parse(input).files || []; } catch {}
  const findings = [];
  for (const f of files) {
    let content = '';
    try { content = readFileSync(f.absPath, 'utf8'); } catch {}
    if (content.includes('TRIGGER')) {
      findings.push({ ruleId: 'ext/plugin-slop', category: 'slop', tier: 'heuristic', severity: 'warn', fixability: 'manual', confidence: 1, file: f.relPath, span: { line: 1, column: 1 }, message: 'plugin slop', evidence: 'x' });
    }
  }
  process.stdout.write(JSON.stringify(findings));
});`, 'utf8');
    await writeFile(join(dir, 'app.ts'), 'export const x = 1;\n', 'utf8');

    const config = {
      ...DEFAULT_CONFIG,
      allowPlugins: true,
      allow_plugins: true,
      plugins: [{
        name: 'mutating',
        command: process.execPath,
        args: [pluginPath, markerPath],
        extensions: ['.ts'],
        timeoutMs: 5000,
      }],
    };
    await writeFile(join(dir, 'unshit.config.json'), JSON.stringify(config, null, 2), 'utf8');

    const binPath = join(process.cwd(), 'bin', 'unshit.js');
    const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [binPath, 'hook', '--stdin', '--no-cache'], {
        cwd: dir,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (exitCode) => resolve({ code: exitCode, stderr }));
      child.stdin.end(JSON.stringify({
        sessionId: dir,
        filePath: 'app.ts',
        content: 'export const x = 2;\n',
        allowPlugins: true,
        allow_plugins: true,
      }));
    });

    assert.equal(result.code, 0, result.stderr);
    await assert.rejects(readFile(markerPath, 'utf8'));
  });
});

test('runHook runs plugins for both snapshots with --allow-plugins and blocks new finding', async () => {
  await withTempDir(async (dir) => {
    const pluginPath = join(dir, 'plugin.mjs');
    const markerPath = join(dir, 'plugin-marker.txt');
    await writeFile(pluginPath, `import { writeFileSync, readFileSync } from 'node:fs';
const markerPath = process.argv[2];
if (markerPath) writeFileSync(markerPath, 'ran\\n', { flag: 'a' });
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  let files = [];
  try { files = JSON.parse(input).files || []; } catch {}
  const findings = [];
  for (const f of files) {
    let content = '';
    try { content = readFileSync(f.absPath, 'utf8'); } catch {}
    if (content.includes('TRIGGER')) {
      findings.push({ ruleId: 'ext/plugin-slop', category: 'slop', tier: 'heuristic', severity: 'warn', fixability: 'manual', confidence: 1, file: f.relPath, span: { line: 1, column: 1 }, message: 'plugin slop', evidence: 'x' });
    }
  }
  process.stdout.write(JSON.stringify(findings));
});`, 'utf8');
    await writeFile(join(dir, 'app.ts'), 'export const x = 1;\n', 'utf8');

    const config = {
      ...DEFAULT_CONFIG,
      plugins: [{
        name: 'mutating',
        command: process.execPath,
        args: [pluginPath, markerPath],
        extensions: ['.ts'],
        timeoutMs: 5000,
      }],
    };
    await writeFile(join(dir, 'unshit.config.json'), JSON.stringify(config, null, 2), 'utf8');

    const binPath = join(process.cwd(), 'bin', 'unshit.js');
    const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [binPath, 'hook', '--stdin', '--no-cache', '--allow-plugins'], {
        cwd: dir,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (exitCode) => resolve({ code: exitCode, stderr }));
      child.stdin.end(JSON.stringify({
        sessionId: dir,
        filePath: 'app.ts',
        content: 'export const x = 2; // TRIGGER\n',
      }));
    });

    assert.equal(result.code, 2, result.stderr);
    assert.ok(result.stderr.includes('ext/plugin-slop'), result.stderr);
    const marker = await readFile(markerPath, 'utf8');
    assert.equal(marker.trim().split('\n').length, 2);
  });
});

test('runHook built-in detectors block by default without --allow-plugins', async () => {
  await withTempDir(async (dir) => {
    const pluginPath = join(dir, 'plugin.mjs');
    const markerPath = join(dir, 'plugin-marker.txt');
    await writeFile(pluginPath, `import { writeFileSync } from 'node:fs';
const markerPath = process.argv[2];
if (markerPath) writeFileSync(markerPath, 'ran\\n', { flag: 'a' });
process.stdout.write(JSON.stringify([]));`, 'utf8');
    await writeFile(join(dir, 'app.ts'), 'export const x = 1;\n', 'utf8');

    const config = {
      ...DEFAULT_CONFIG,
      allowPlugins: true,
      allow_plugins: true,
      plugins: [{
        name: 'mutating',
        command: process.execPath,
        args: [pluginPath, markerPath],
        extensions: ['.ts'],
        timeoutMs: 5000,
      }],
    };
    await writeFile(join(dir, 'unshit.config.json'), JSON.stringify(config, null, 2), 'utf8');

    const binPath = join(process.cwd(), 'bin', 'unshit.js');
    const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [binPath, 'hook', '--stdin', '--no-cache'], {
        cwd: dir,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (exitCode) => resolve({ code: exitCode, stderr }));
      child.stdin.end(JSON.stringify({
        sessionId: dir,
        filePath: 'app.ts',
        content: 'export const x: any = 2;\n',
        allowPlugins: true,
        allow_plugins: true,
      }));
    });

    assert.equal(result.code, 2, result.stderr);
    assert.ok(result.stderr.includes('ts/no-explicit-any'), result.stderr);
    await assert.rejects(readFile(markerPath, 'utf8'));
  });
});
