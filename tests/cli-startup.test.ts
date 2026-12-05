import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const BIN = join(ROOT, 'bin', 'unshit.js');

function run(args: string[], extraArgs: string[] = []) {
  return spawnSync(process.execPath, [...extraArgs, BIN, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
}

test('cli startup: real bin starts and prints help', () => {
  const r = run(['help']);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /^unshit <command> \[path\] \[options\]/);
});

test(
  'cli startup: works when node:module lacks enableCompileCache',
  { skip: typeof nodeModule.registerHooks !== 'function' ? 'registerHooks unavailable on this Node runtime' : false },
  async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-startup-'));
  try {
    const shim = join(dir, 'shim.mjs');
    const hook = join(dir, 'hook.mjs');
    await writeFile(shim, '// shim without enableCompileCache\n');
    const shimUrl = pathToFileURL(shim).href;
    await writeFile(
      hook,
      `import { registerHooks } from 'node:module';\n` +
        `registerHooks({\n` +
        `  resolve(specifier, context, nextResolve) {\n` +
        `    if (specifier === 'node:module' && String(context.parentURL || '').endsWith('/bin/unshit.js')) {\n` +
        `      return { url: ${JSON.stringify(shimUrl)}, shortCircuit: true };\n` +
        `    }\n` +
        `    return nextResolve(specifier, context);\n` +
        `  },\n` +
        `});\n`,
    );
    const r = run(['help'], ['--import', hook]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.match(r.stdout, /^unshit <command> \[path\] \[options\]/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});