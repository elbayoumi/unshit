import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isSecretFile, ShadowCopyTooLargeError, withShadowCopy } from '../src/core/fixers/shadow-copy.js';

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-shadow-test-'));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), content, 'utf8');
  }
  return dir;
}

test('isSecretFile flags credentials and keeps env templates', () => {
  for (const name of ['.env', '.env.local', '.env.production', '.npmrc', '.netrc', 'id_rsa', 'id_ed25519.pub', 'server.pem', 'tls.KEY', 'cert.p12'])
    assert.equal(isSecretFile(name), true, name);
  for (const name of ['.env.example', '.env.sample', 'index.ts', 'package.json', 'environment.ts', 'keyboard.ts'])
    assert.equal(isSecretFile(name), false, name);
});

test('the preview copy leaves secret files out and keeps sources', async () => {
  const dir = await project({
    'package.json': '{"name":"a"}',
    'src/a.ts': 'export const a = 1;\n',
    '.env': 'TOKEN=secret\n',
    'config/server.pem': 'KEY\n',
    '.env.example': 'TOKEN=\n',
  });
  try {
    await withShadowCopy(dir, async (root) => {
      assert.equal(existsSync(join(root, 'src/a.ts')), true);
      assert.equal(existsSync(join(root, '.env.example')), true);
      assert.equal(existsSync(join(root, '.env')), false);
      assert.equal(existsSync(join(root, 'config/server.pem')), false);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the preview refuses a project over the size budget and cleans up', async () => {
  const dir = await project({ 'package.json': '{"name":"a"}', 'data.txt': 'x'.repeat(5000) });
  process.env.UNSHIT_PREVIEW_MAX_BYTES = '1000';
  try {
    await assert.rejects(withShadowCopy(dir, async () => 'unreachable'), ShadowCopyTooLargeError);
  } finally {
    delete process.env.UNSHIT_PREVIEW_MAX_BYTES;
    await rm(dir, { recursive: true, force: true });
  }
});

test('the preview copy skips key directories and configured excludes, and does not count them', async () => {
  const dir = await project({
    'package.json': '{"name":"a"}',
    'src/a.ts': 'export const a = 1;\n',
    '.ssh/github': 'PRIVATE KEY\n',
    'dist/big.js': 'x'.repeat(5000),
  });
  process.env.UNSHIT_PREVIEW_MAX_BYTES = '1000';
  try {
    await withShadowCopy(dir, async (root) => {
      assert.equal(existsSync(join(root, 'src/a.ts')), true);
      assert.equal(existsSync(join(root, '.ssh')), false);
      assert.equal(existsSync(join(root, 'dist')), false);
    }, ['dist']);
  } finally {
    delete process.env.UNSHIT_PREVIEW_MAX_BYTES;
    await rm(dir, { recursive: true, force: true });
  }
});
