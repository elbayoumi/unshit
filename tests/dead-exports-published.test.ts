import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

async function scanFixture(files: Record<string, string>): Promise<{ values: string[]; types: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-published-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const pick = (rule: string): string[] => scan.findings
      .filter((f) => f.ruleId === rule)
      .map((f) => `${f.file}#${/`([^`]+)`/.exec(f.message)?.[1] ?? ''}`)
      .sort();
    return { values: pick('ts/unused-export'), types: pick('ts/unused-type-export') };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const elementSources = {
  'packages/el/src/shape.ts': 'export type Shape = { w: number };\nexport const helper = 1;\n',
  'packages/el/src/barrel.ts': "export * from './inner';\n",
  'packages/el/src/inner.ts': 'export interface Inner { a: number }\nexport const innerValue = 2;\n',
};

test('types-only wildcard subpath of a published package makes types public, not values', async () => {
  const { values, types } = await scanFixture({
    'package.json': JSON.stringify({ private: true, workspaces: ['packages/*'] }),
    'packages/el/package.json': JSON.stringify({
      name: '@x/el',
      exports: { './*': { types: './dist/types/el/src/*.d.ts' } },
    }),
    ...elementSources,
    'packages/el/src/tests/helpers.ts': 'export type TestOnly = { t: 1 };\n',
  });
  assert.deepEqual(types, ['packages/el/src/tests/helpers.ts#TestOnly']);
  assert.deepEqual(values, ['packages/el/src/inner.ts#innerValue', 'packages/el/src/shape.ts#helper']);
});

test('a sibling package bundled under dist/types/<sibling>/src/* is mapped to that sibling', async () => {
  const { types } = await scanFixture({
    'package.json': JSON.stringify({ private: true, workspaces: ['packages/*'] }),
    'packages/app/package.json': JSON.stringify({
      name: '@x/app',
      exports: { './el/*': { types: './dist/types/el/src/*.d.ts' } },
    }),
    'packages/app/main.ts': 'export {};\n',
    'packages/el/package.json': JSON.stringify({ name: '@x/el', private: true }),
    ...elementSources,
  });
  assert.deepEqual(types, []);
});

test('wildcard subpaths of a private package publish nothing', async () => {
  const { types } = await scanFixture({
    'package.json': JSON.stringify({ private: true, workspaces: ['packages/*'] }),
    'packages/el/package.json': JSON.stringify({
      name: '@x/el',
      private: true,
      exports: { './*': { types: './dist/types/el/src/*.d.ts' } },
    }),
    ...elementSources,
  });
  assert.deepEqual(types, ['packages/el/src/inner.ts#Inner', 'packages/el/src/shape.ts#Shape']);
});

test('a runtime wildcard subpath of a published package makes values public', async () => {
  const { values, types } = await scanFixture({
    'packages/el/package.json': JSON.stringify({
      name: '@x/el',
      exports: { './*': { types: './dist/*.d.ts', import: './dist/*.js' } },
    }),
    ...elementSources,
  });
  assert.deepEqual(values, []);
  assert.deepEqual(types, []);
});

test('an explicit published subpath pointing at nested build output maps back to its source file', async () => {
  const { values } = await scanFixture({
    'packages/el/package.json': JSON.stringify({
      name: '@x/el',
      exports: {
        '.': { types: './dist/types/el/src/index.d.ts', default: './dist/prod/index.js' },
        './debug': { types: './dist/types/el/src/debug.d.ts', default: './dist/dev/debug.js' },
      },
    }),
    'packages/el/src/index.ts': 'export const main = 1;\n',
    'packages/el/src/debug.ts': 'export function drawPoint() {}\n',
    'packages/el/src/other.ts': 'export const orphan = 1;\n',
  });
  assert.deepEqual(values, ['packages/el/src/other.ts#orphan']);
});

test('framework convention entries keep their values but not their types', async () => {
  const { values, types } = await scanFixture({
    'package.json': JSON.stringify({ name: 'app', private: true }),
    'app/api/route.ts': 'export type Payload = { ok: boolean };\nexport async function GET() { return 1; }\n',
    'app/page.tsx': 'export type PageProps = { a: 1 };\nexport default function Page() { return null; }\n',
  });
  assert.deepEqual(values, []);
  assert.deepEqual(types, ['app/api/route.ts#Payload', 'app/page.tsx#PageProps']);
});

test('a type re-exported through a package entry stays public', async () => {
  const { types } = await scanFixture({
    'package.json': JSON.stringify({ name: 'lib', exports: { '.': './src/index.ts' } }),
    'src/index.ts': "export * from './shape';\nexport type { Inner } from './inner';\n",
    'src/shape.ts': 'export type Shape = { w: number };\n',
    'src/inner.ts': 'export interface Inner { a: number }\nexport interface Hidden { b: number }\n',
  });
  assert.deepEqual(types, ['src/inner.ts#Hidden']);
});
