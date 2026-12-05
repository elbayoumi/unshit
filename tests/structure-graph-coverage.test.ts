import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';
import {
  computeStructureVerdict, describeUngraphed, ungraphedByExt,
} from '../src/core/structure-verdict.js';
import type { FileEntry } from '../src/contracts.js';

async function verdictFor(
  files: Record<string, string>,
  include?: string[],
): Promise<ReturnType<typeof computeStructureVerdict>> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-graphcov-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const config = include ? { ...DEFAULT_CONFIG, include: [...DEFAULT_CONFIG.include, ...include] } : DEFAULT_CONFIG;
    const scan = await runScan(dir, config);
    return computeStructureVerdict(
      { rootDir: dir, config, files: scan.files, manifests: scan.manifests },
      scan.findings,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function rustProject(count: number): Record<string, string> {
  const files: Record<string, string> = {};
  files['src/main.rs'] = `${Array.from({ length: count }, (_, i) => `mod m${i};`).join('\n')}\nfn main() {}\n`;
  for (let i = 0; i < count; i++) files[`src/m${i}.rs`] = `pub fn f${i}() -> i32 { ${i} }\n`;
  return files;
}

test('Rust files count as graphed code files, so a Rust project is assessed', async () => {
  const verdict = await verdictFor(rustProject(12));
  assert.equal(verdict.graph.totalCodeFiles, 13);
  assert.equal(verdict.graph.graphedFiles, 13);
  assert.doesNotMatch(verdict.reason ?? '', /are in the import graph/);
});

test('a scanned language with no import parser is named in the NOT ASSESSED reason', async () => {
  const files: Record<string, string> = {
    'src/a.ts': "import { b } from './b.js';\nexport const a = b;\n",
    'src/b.ts': 'export const b = 1;\n',
  };
  for (let i = 0; i < 10; i++) files[`src/g${i}.go`] = 'package main\n';
  const verdict = await verdictFor(files, ['.go']);
  assert.equal(verdict.verdict, 'NOT ASSESSED');
  assert.match(verdict.reason ?? '', /Only 2\/12 code files are in the import graph/);
  assert.match(verdict.reason ?? '', /Not graphed: 10 \.go files\./);
  assert.deepEqual(verdict.graph.ungraphed, { '.go': 10 });
});

test('assets added to include are not counted as code files', async () => {
  const files: Record<string, string> = {
    'src/a.ts': "import { b } from './b.js';\nexport const a = b;\n",
    'src/b.ts': 'export const b = 1;\n',
  };
  for (let i = 0; i < 20; i++) {
    files[`public/logo${i}.png`] = 'x';
    files[`public/font${i}.woff2`] = 'x';
  }
  const verdict = await verdictFor(files, ['.png', '.woff2']);
  assert.equal(verdict.graph.totalCodeFiles, 2);
  assert.equal(verdict.graph.graphedFiles, 2);
  assert.equal(verdict.graph.ungraphed, undefined);
  assert.equal(verdict.verdict, 'HEALTHY');
});

test('ungraphedByExt and describeUngraphed ignore non-code files and sort by count', () => {
  const entries = [
    { relPath: 'a.ts', ext: '.ts' },
    { relPath: 'b.css', ext: '.css' },
    { relPath: 'c.go', ext: '.go' },
    { relPath: 'd.go', ext: '.go' },
    { relPath: 'e.rb', ext: '.rb' },
  ] as unknown as FileEntry[];
  assert.deepEqual(ungraphedByExt(entries), { '.go': 2, '.rb': 1 });
  assert.equal(describeUngraphed({ '.go': 2, '.rb': 1 }), ' Not graphed: 2 .go files, 1 .rb file.');
  assert.equal(describeUngraphed({}), '');
});
