import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

// Independence: this test never reads or imports unshit's src/ or dist/;
// it drives ONLY benchmark/oracle/*.mjs against synthetic on-disk fixtures.

async function loadLib(): Promise<any> {
  return import(new URL('../../benchmark/oracle/lib.mjs', import.meta.url).href);
}

const lib = await loadLib();

// Fixtures are written to a temp dir and removed.
function fixture(files: Record<string, string>, run: (project: any) => void): void {
  const base = mkdtempSync(join(tmpdir(), 'unshit-oracle-'));
  try {
    for (const [path, text] of Object.entries(files)) {
      const full = join(base, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
    run(lib.buildProject(base));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

function finding(ruleId: string, file: string, message = '', evidence = ''): any {
  return { corpus: 'fixture', ruleId, file, line: 1, message, evidence };
}

function j(obj: unknown): string {
  return JSON.stringify(obj, null, 2);
}

const NOT_CONFIRMED = (v: string) => v === 'CONTRADICTED' || v === 'UNSURE';

/* ================================================================== *
 * Case A — deps/unused-dependency: command binary + companion package
 * ================================================================== */

const A_PKG = 'packages/nested/package.json';
function caseAFiles(extraScripts: Record<string, string> = {}, extraPkg: Record<string, unknown> = {}): Record<string, string> {
  return {
    [A_PKG]: j({
      name: 'nested',
      scripts: { bundle: 'webpack', test: 'npm run bundle && node t.js', ...extraScripts },
      devDependencies: { webpack: '^5', 'webpack-cli': '^4' },
      ...extraPkg,
    }),
    'packages/nested/t.js': 'console.log("t");\n',
  };
}

test('A repro: nested package webpack + webpack-cli, script `webpack`, webpack-cli not CONFIRMED', () => {
  fixture(caseAFiles(), (project) => {
    const result = lib.classifyFinding(project, finding('deps/unused-dependency', A_PKG, '', 'webpack-cli'));
    assert.ok(NOT_CONFIRMED(result.verdict), `verdict was ${result.verdict}`);
    assert.equal(result.verdict, 'UNSURE');
    assert.ok(result.evidence.length > 0, 'must record file:line evidence');
    const ev = result.evidence[0];
    assert.equal(ev.file, A_PKG);
    assert.ok(typeof ev.line === 'number' && ev.line >= 1);
    assert.match(ev.text, /webpack/);
    assert.match(result.reason, /webpack-cli/);
  });
});

test('A repro: `npx webpack` invocation also protects webpack-cli', () => {
  fixture(caseAFiles({ bundle: 'npx webpack --mode production' }), (project) => {
    const result = lib.classifyFinding(project, finding('deps/unused-dependency', A_PKG, '', 'webpack-cli'));
    assert.equal(result.verdict, 'UNSURE');
    assert.ok(result.evidence.some((e: any) => /npx webpack/.test(e.text)));
  });
});

test('A repro: `webpack` invoked transitively via `npm run bundle` still protects webpack-cli', () => {
  // `test` runs `npm run bundle`, and `bundle` runs `webpack`.
  fixture(caseAFiles(), (project) => {
    const result = lib.classifyFinding(project, finding('deps/unused-dependency', A_PKG, '', 'webpack-cli'));
    assert.equal(result.verdict, 'UNSURE');
    assert.ok(result.evidence.some((e: any) => /"bundle":\s*"webpack"/.test(e.text)));
  });
});

test('A hard negative: webpack-cli declared but NO `webpack` command anywhere stays CONFIRMED', () => {
  fixture({
    [A_PKG]: j({
      name: 'nested',
      scripts: { test: 'node t.js', build: 'node build.js' },
      devDependencies: { webpack: '^5', 'webpack-cli': '^4' },
    }),
    'packages/nested/t.js': 'console.log("t");\n',
    'packages/nested/build.js': 'console.log("b");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('deps/unused-dependency', A_PKG, '', 'webpack-cli'));
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

test('A hard negative: `webpack` command in a SIBLING package does not protect webpack-cli in scope', () => {
  fixture({
    'packages/a/package.json': j({ name: 'a', devDependencies: { 'webpack-cli': '^4' } }),
    'packages/b/package.json': j({ name: 'b', scripts: { bundle: 'webpack' }, devDependencies: { webpack: '^5', 'webpack-cli': '^4' } }),
    'packages/b/x.js': 'console.log("x");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('deps/unused-dependency', 'packages/a/package.json', '', 'webpack-cli'));
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

test('A hard negative: `webpack-dev-server` / `webpack-cli` words are not command `webpack`', () => {
  fixture({
    [A_PKG]: j({
      name: 'nested',
      scripts: { dev: 'webpack-dev-server', test: 'node t.js' },
      devDependencies: { 'webpack-cli': '^4', 'webpack-dev-server': '^4' },
    }),
    'packages/nested/t.js': 'console.log("t");\n',
  }, (project) => {
    // `webpack-dev-server` is a different command; it must not trigger the
    // `webpack -> webpack-cli` companion. `webpack-cli` is not named as used.
    const cli = lib.classifyFinding(project, finding('deps/unused-dependency', A_PKG, '', 'webpack-cli'));
    assert.equal(cli.verdict, 'CONFIRMED');
  });
});

test('A hard negative: `webpack serve` companion requires actual `webpack serve`, plain `webpack` is not enough', () => {
  fixture(caseAFiles(), (project) => {
    const result = lib.classifyFinding(project, finding('deps/unused-dependency', A_PKG, '', 'webpack-dev-server'));
    // `webpack-dev-server` is not even declared; and `webpack` alone is not `webpack serve`.
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

test('A: `webpack serve` protects webpack-dev-server when declared', () => {
  fixture({
    [A_PKG]: j({
      name: 'nested',
      scripts: { dev: 'webpack serve' },
      devDependencies: { webpack: '^5', 'webpack-cli': '^4', 'webpack-dev-server': '^4' },
    }),
    'packages/nested/t.js': 'console.log("t");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('deps/unused-dependency', A_PKG, '', 'webpack-dev-server'));
    assert.equal(result.verdict, 'UNSURE');
    assert.ok(result.evidence.some((e: any) => /webpack serve/.test(e.text)));
  });
});

/* ================================================================== *
 * Case B — ts/unused-file: nested package + `name=path` entries
 * ================================================================== */

const B_PKG_DIR = 'test/bundler/esbuild';
const B_PKG = `${B_PKG_DIR}/package.json`;
const B_INDEX = `${B_PKG_DIR}/src/index.js`;
const B_FAIL = `${B_PKG_DIR}/src/fail-plugin-version.js`;

function caseBFiles(script: string): Record<string, string> {
  return {
    [B_PKG]: j({ name: 'esbuild-test', scripts: { esbuild: script } }),
    [B_INDEX]: 'console.log("index");\n',
    [B_FAIL]: 'console.log("fail");\n',
  };
}

const B_SCRIPT = 'esbuild success=src/index.js failPlugin=src/fail-plugin-version.js --bundle --outdir=dist --platform=node';

test('B repro: esbuild `name=path` entries resolve relative to the NESTED package.json dir', () => {
  fixture(caseBFiles(B_SCRIPT), (project) => {
    for (const file of [B_INDEX, B_FAIL]) {
      const result = lib.classifyFinding(project, finding('ts/unused-file', file));
      assert.ok(NOT_CONFIRMED(result.verdict), `${file} verdict was ${result.verdict}`);
      assert.equal(result.verdict, 'CONTRADICTED');
      assert.ok(result.evidence.length > 0, 'must record file:line evidence');
      const ev = result.evidence[0];
      assert.equal(ev.file, B_PKG);
      assert.ok(typeof ev.line === 'number' && ev.line >= 1);
      assert.match(ev.text, /esbuild/);
    }
  });
});

test('B repro: evidence line points at the actual `name=path` script line', () => {
  fixture(caseBFiles(B_SCRIPT), (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', B_INDEX));
    assert.equal(result.verdict, 'CONTRADICTED');
    assert.match(result.evidence[0].text, /success=src\/index\.js/);
  });
});

test('B: `name=path` value can be `./`-prefixed and resolve under the nested package', () => {
  fixture(caseBFiles('esbuild success=./src/index.js failPlugin=./src/fail-plugin-version.js --bundle'), (project) => {
    assert.equal(lib.classifyFinding(project, finding('ts/unused-file', B_INDEX)).verdict, 'CONTRADICTED');
    assert.equal(lib.classifyFinding(project, finding('ts/unused-file', B_FAIL)).verdict, 'CONTRADICTED');
  });
});

test('B hard negative: nested-package `name=path` pointing at a DIFFERENT file stays CONFIRMED', () => {
  fixture(caseBFiles('esbuild success=src/other.js failPlugin=src/another.js --bundle'), (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', B_INDEX));
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

test('B hard negative: `name=` entry name alone is not a path; output `--outdir` is not a source ref', () => {
  // `success=src/index.js` removed; only the NAME `success` and output `--outdir=dist` remain.
  fixture(caseBFiles('esbuild success --outdir=dist --platform=node'), (project) => {
    assert.equal(lib.classifyFinding(project, finding('ts/unused-file', B_INDEX)).verdict, 'CONFIRMED');
    assert.equal(lib.classifyFinding(project, finding('ts/unused-file', B_FAIL)).verdict, 'CONFIRMED');
  });
});

test('B hard negative: bare `src/index.js` token in a DIFFERENT nested package resolves elsewhere', () => {
  // `src/index.js` inside a nested package.json refers to THAT package, not ours.
  fixture({
    [B_PKG]: j({ name: 'esbuild-test', scripts: { esbuild: 'esbuild src/index.js --bundle' } }),
    [B_INDEX]: 'console.log("index");\n',
    'test/bundler/esbuild/src/index.js.keep': 'x',
    // a sibling package also has src/index.js; our finding is on the esbuild copy...
  }, (project) => {
    // The token `src/index.js` in test/bundler/esbuild/package.json resolves to
    // test/bundler/esbuild/src/index.js, which here IS the finding -> contradicted.
    assert.equal(lib.classifyFinding(project, finding('ts/unused-file', B_INDEX)).verdict, 'CONTRADICTED');
  });
});

test('B hard negative: `src/index.js` token in an UNRELATED root package.json resolves to root, not nested', () => {
  fixture({
    'package.json': j({ name: 'root', scripts: { build: 'node src/index.js' } }),
    'src/index.js': 'console.log("root");\n',
    [B_PKG]: j({ name: 'esbuild-test', scripts: {} }),
    [B_INDEX]: 'console.log("index");\n',
  }, (project) => {
    // root package.json `src/index.js` contradicts ROOT src/index.js, never the nested esbuild copy.
    assert.equal(lib.classifyFinding(project, finding('ts/unused-file', 'src/index.js')).verdict, 'CONTRADICTED');
    assert.equal(lib.classifyFinding(project, finding('ts/unused-file', B_INDEX)).verdict, 'CONFIRMED');
  });
});

/* ================================================================== *
 * Case C — ts/unused-file: paths assembled from several string args
 * ================================================================== */

const C_FILE = 'tests/fixtures-extensions/pm.js';

function caseCFiles(joinExpr: string): Record<string, string> {
  return {
    'tests/x.test.js':
      "const path = require('path');\n" +
      "const { execFile } = require('child_process');\n" +
      "const { promisify } = require('util');\n" +
      'const execFileAsync = promisify(execFile);\n' +
      'async function t() {\n' +
      `  const bin = ${joinExpr};\n` +
      "  await execFileAsync('node', [bin, 'try-ts']);\n" +
      '}\n',
    [C_FILE]: 'console.log("pm");\n',
  };
}

test('C repro: path.join(import.meta.dirname, "fixtures-extensions", "pm.js") is not CONFIRMED', () => {
  fixture(caseCFiles("path.join(import.meta.dirname, 'fixtures-extensions', 'pm.js')"), (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', C_FILE));
    assert.ok(NOT_CONFIRMED(result.verdict), `verdict was ${result.verdict}`);
    assert.equal(result.verdict, 'CONTRADICTED');
    assert.ok(result.evidence.length > 0, 'must record file:line evidence');
    assert.equal(result.evidence[0].file, 'tests/x.test.js');
    assert.match(result.evidence[0].text, /fixtures-extensions/);
    assert.match(result.evidence[0].text, /pm\.js/);
  });
});

test('C repro: same shape with __dirname base', () => {
  fixture(caseCFiles("path.join(__dirname, 'fixtures-extensions', 'pm.js')"), (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', C_FILE));
    assert.equal(result.verdict, 'CONTRADICTED');
    assert.equal(result.evidence[0].file, 'tests/x.test.js');
  });
});

test('C repro: `path.resolve` variant with several string args', () => {
  fixture(caseCFiles("path.resolve(__dirname, 'fixtures-extensions', 'pm.js')"), (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', C_FILE));
    assert.equal(result.verdict, 'CONTRADICTED');
  });
});

test('C: `.` / `..` segments among string args are normalised', () => {
  fixture(caseCFiles("path.join(import.meta.dirname, '.', 'fixtures-extensions', 'sub', '..', 'pm.js')"), (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', C_FILE));
    assert.equal(result.verdict, 'CONTRADICTED');
  });
});

test('C hard negative: bare basename `pm.js` is NOT proof', () => {
  fixture({
    'tests/x.test.js': "const path = require('path');\nconst bin = 'pm.js';\nawait execFileAsync('node', [bin]);\n",
    [C_FILE]: 'console.log("pm");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', C_FILE));
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

test('C hard negative: `pm.js` joined WITHOUT `__dirname`/`import.meta.dirname` base is not provable', () => {
  fixture(caseCFiles("path.join('fixtures-extensions', 'pm.js')"), (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', C_FILE));
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

test('C hard negative: different final segment assembled is not a match', () => {
  fixture(caseCFiles("path.join(import.meta.dirname, 'fixtures-extensions', 'other.js')"), (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', C_FILE));
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

test('C hard negative: segments assembled to a DIFFERENT directory is not a match', () => {
  fixture(caseCFiles("path.join(import.meta.dirname, 'other-extensions', 'pm.js')"), (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', C_FILE));
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

test('C hard negative: base `__dirname` of a DIFFERENT file resolves elsewhere', () => {
  fixture({
    'tests/x.test.js': "const path = require('path');\nconst bin = path.join(__dirname, 'pm.js');\n", // tests/pm.js, not tests/fixtures-extensions/pm.js
    [C_FILE]: 'console.log("pm");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', C_FILE));
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

test('C hard negative: `path.join` with unresolved template substitution is not proof', () => {
  fixture({
    'tests/x.test.js': "const path = require('path');\nconst name = 'pm.js';\nconst bin = path.join(import.meta.dirname, 'fixtures-extensions', `${name}`);\n",
    [C_FILE]: 'console.log("pm");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', C_FILE));
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

/* ================================================================== *
 * Neighbouring blind spots of the same kind
 * ================================================================== */

test('nested package.json script path (non-esbuild) resolves relative to nested dir', () => {
  fixture({
    'packages/a/package.json': j({ name: 'a', scripts: { build: 'node src/gen.js' } }),
    'packages/a/src/gen.js': 'console.log("gen");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', 'packages/a/src/gen.js'));
    assert.equal(result.verdict, 'CONTRADICTED');
    assert.equal(result.evidence[0].file, 'packages/a/package.json');
  });
});

test('nested package.json `main`/`bin` resolve relative to nested dir', () => {
  fixture({
    'packages/a/package.json': j({ name: 'a', main: 'src/index.js', bin: { a: 'src/cli.js' } }),
    'packages/a/src/index.js': 'module.exports = 1;\n',
    'packages/a/src/cli.js': '#!/usr/bin/env node\n',
  }, (project) => {
    assert.equal(lib.classifyFinding(project, finding('ts/unused-file', 'packages/a/src/index.js')).verdict, 'CONTRADICTED');
    assert.equal(lib.classifyFinding(project, finding('ts/unused-file', 'packages/a/src/cli.js')).verdict, 'CONTRADICTED');
  });
});

test('path.join with `..` climbing out of a subdirectory', () => {
  fixture({
    'tests/unit/x.test.js': "const path = require('path');\nconst bin = path.join(__dirname, '..', 'fixtures', 'pm.js');\n",
    'tests/fixtures/pm.js': 'console.log("pm");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', 'tests/fixtures/pm.js'));
    assert.equal(result.verdict, 'CONTRADICTED');
  });
});

test('`path.join` inside a `.cjs`/`.mjs` file with extra args', () => {
  fixture({
    'scripts/run.mjs': "import path from 'node:path';\nconst here = import.meta.dirname;\nconst p = path.join(here, '..', 'tests', 'fixtures-extensions', 'pm.js');\n",
    'tests/fixtures-extensions/pm.js': 'console.log("pm");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', 'tests/fixtures-extensions/pm.js'));
    // base here is `scripts`, `..` climbs to root, then tests/fixtures-extensions/pm.js
    assert.equal(result.verdict, 'CONTRADICTED');
  });
});

test('hard negative: basename-only matching is never proof', () => {
  fixture({
    'tests/x.test.js': "const bin = 'pm.js';\n", // bare name, no directory, no __dirname base
    'tests/fixtures-extensions/pm.js': 'console.log("pm");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', 'tests/fixtures-extensions/pm.js'));
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

test('hard negative: doc-only mention of an assembled path does not contradict', () => {
  fixture({
    'tests/x.test.js': 'noop();\n',
    'README.md': "Run `path.join(__dirname, 'tests', 'fixtures-extensions', 'pm.js')`.\n",
    'tests/fixtures-extensions/pm.js': 'console.log("pm");\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('ts/unused-file', 'tests/fixtures-extensions/pm.js'));
    // README is `doc` category; my resolution pass ignores docs. The existing
    // raw scan can only make it UNSURE, never CONTRADICTED.
    assert.notEqual(result.verdict, 'CONTRADICTED');
  });
});

test('hard negative: `webpack` command in a doc/comment does not protect webpack-cli', () => {
  fixture({
    [A_PKG]: j({ name: 'nested', scripts: { test: 'node t.js' }, devDependencies: { 'webpack-cli': '^4' } }),
    'packages/nested/t.js': 'console.log("t");\n',
    'packages/nested/README.md': 'Run `webpack` to build.\n',
    'packages/nested/notes.js': '// webpack build\n',
  }, (project) => {
    const result = lib.classifyFinding(project, finding('deps/unused-dependency', A_PKG, '', 'webpack-cli'));
    // `webpack` here is not a package.json script command; `webpack-cli` is not named as used.
    // A `webpack` token in a code comment is not script evidence for our companion rule.
    // (existing raw scans may only make it UNSURE, never prove CONFIRMED-wrongly... but
    //  nothing here names `webpack-cli`, so it stays CONFIRMED.)
    assert.equal(result.verdict, 'CONFIRMED');
  });
});

for (const [label, call] of [
  ['a variable segment', "path.join(__dirname, name, 'pm.js')"],
  ['the base not coming first', "path.join(root, __dirname, 'pm.js')"],
] as const) {
  test(`C hard negative: ${label} is not proof`, () => {
    fixture({
      'tests/x.test.js': `const bin = ${call};\n`,
      'tests/pm.js': 'module.exports = 1;\n',
    }, (project) => {
      const result = lib.classifyFinding(project, finding('ts/unused-file', 'tests/pm.js'));
      assert.notEqual(result.verdict, 'CONTRADICTED');
    });
  });
}
