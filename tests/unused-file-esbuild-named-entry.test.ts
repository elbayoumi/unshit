import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

const RULE = 'ts/unused-file';

async function hits(files: Record<string, string>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-unused-file-esbuild-named-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    return scan.findings.filter((f) => f.ruleId === RULE).map((f) => f.file).sort();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const ESBUILD_PKG = 'test/bundler/esbuild';

/* ------------------------------------------------------------------ *
 * Case B: esbuild named entry points `name=path`.
 *
 * `esbuild name=path …` passes `path` as an entry point; `name` is only
 * the output name. `path` is resolved EXACTLY against scanned files,
 * relative to the package.json directory. No basename-only or substring
 * matching. A `name=path` token whose `path` does not resolve exactly
 * protects nothing. `--flag=value` is never a named entry point.
 * ------------------------------------------------------------------ */

test('B: esbuild `name=path` tokens keep exactly-resolved entry points alive', async () => {
  // exact reproduction: nested package test/bundler/esbuild
  const r = await hits({
    'package.json': JSON.stringify({ name: 'root', private: true }),
    [`${ESBUILD_PKG}/package.json`]: JSON.stringify({
      name: 'esbuild-pkg',
      scripts: { esbuild: 'esbuild success=src/index.js failPlugin=src/fail-plugin-version.js --bundle --outdir=dist --platform=node' },
    }),
    [`${ESBUILD_PKG}/src/index.js`]: 'export const x = 1;\n',
    [`${ESBUILD_PKG}/src/fail-plugin-version.js`]: 'export const y = 2;\n',
  });
  assert.ok(!r.includes(`${ESBUILD_PKG}/src/index.js`), `index.js flagged: ${r.join(', ')}`);
  assert.ok(!r.includes(`${ESBUILD_PKG}/src/fail-plugin-version.js`), `fail-plugin-version.js flagged: ${r.join(', ')}`);
});

test('B: `name=path` name is irrelevant; `./` and nested packages resolve exactly', async () => {
  const r = await hits({
    'package.json': JSON.stringify({ name: 'root', private: true }),
    [`${ESBUILD_PKG}/package.json`]: JSON.stringify({
      name: 'esbuild-pkg',
      scripts: { esbuild: 'esbuild anything=./src/index.js out/failPlugin=src/fail-plugin-version.js --bundle' },
    }),
    [`${ESBUILD_PKG}/src/index.js`]: 'export const x = 1;\n',
    [`${ESBUILD_PKG}/src/fail-plugin-version.js`]: 'export const y = 2;\n',
  });
  assert.ok(!r.includes(`${ESBUILD_PKG}/src/index.js`));
  assert.ok(!r.includes(`${ESBUILD_PKG}/src/fail-plugin-version.js`));
});

test('B: `name=path` tokens with `=`-free `--flag=value` flags do not match', async () => {
  // `--outdir=dist`/`--platform=node` are not named entry points; a `--x=...` naming a scanned file is not either.
  const r = await hits({
    'package.json': JSON.stringify({ name: 'root', private: true }),
    [`${ESBUILD_PKG}/package.json`]: JSON.stringify({
      name: 'esbuild-pkg',
      scripts: { esbuild: `esbuild --bundle --outdir=dist --platform=node --tsconfig=${ESBUILD_PKG}/src/index.js --x=${ESBUILD_PKG}/src/fail-plugin-version.js` },
    }),
    [`${ESBUILD_PKG}/src/index.js`]: 'export const x = 1;\n',
    [`${ESBUILD_PKG}/src/fail-plugin-version.js`]: 'export const y = 2;\n',
  });
  // `--flag=value` names start with `-`, not named entries; the `path` inside a flag is not rescued either.
  assert.ok(r.includes(`${ESBUILD_PKG}/src/index.js`), `index.js should stay flagged: ${r.join(', ')}`);
  assert.ok(r.includes(`${ESBUILD_PKG}/src/fail-plugin-version.js`), `fail-plugin-version.js should stay flagged: ${r.join(', ')}`);
});

test('B: `name=path` whose path does not resolve exactly is still reported', async () => {
  const base = {
    'package.json': JSON.stringify({ name: 'root', private: true }),
    [`${ESBUILD_PKG}/package.json`]: '', // filled per case
    [`${ESBUILD_PKG}/src/index.js`]: 'export const x = 1;\n',
  };
  // hard negatives: path does not resolve exactly (wrong name, wrong dir, wrong ext, case, `./` issues, substring, basename-only)
  const badTokens = [
    'success=src/indexX.js', // not a scanned file
    'success=src/index', // missing extension
    'success=src/index.jsx', // wrong extension
    'success=src/INDEX.js', // case-sensitive
    'success=index.js', // wrong directory (basename-only would match; exact must not)
    'success=src/index.jsx.js', // not exact
    'success=./src/indexX.js',
    'success=', // empty path
    'success=src/index.js/index', // not exact
  ];
  for (const token of badTokens) {
    const r = await hits({
      ...base,
      [`${ESBUILD_PKG}/package.json`]: JSON.stringify({
        name: 'esbuild-pkg',
        scripts: { esbuild: `esbuild ${token} --bundle` },
      }),
    });
    assert.ok(r.includes(`${ESBUILD_PKG}/src/index.js`), `index.js should stay flagged for token "${token}": ${r.join(', ')}`);
  }
});
