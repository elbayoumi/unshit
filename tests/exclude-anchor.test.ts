import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { isPathExcluded } from '../src/core/exclude.js';
import { scanSingleContent } from '../src/core/hook.js';

test('a leading slash anchors an exclude to the root; a bare name matches at any depth', () => {
  assert.equal(isPathExcluded('storage/logs/a.ts', ['/storage']), true);
  assert.equal(isPathExcluded('src/lib/storage/a.ts', ['/storage']), false);
  assert.equal(isPathExcluded('src/lib/storage/a.ts', ['storage']), true);
  assert.equal(isPathExcluded('src/gen/a.ts', ['src/gen']), true);
});

test('single-file scans skip the root storage directory only, like the walker', () => {
  const code = 'export function f() {\n  try { g(); } catch (e) {}\n}\n';
  const run = (path: string) => scanSingleContent(process.cwd(), path, code, DEFAULT_CONFIG, { noCache: true });
  assert.ok(run('src/lib/storage/a.ts').length > 0);
  assert.equal(run('storage/a.ts').length, 0);
});
