import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

const RULE = 'ts/unused-file';

async function hits(files: Record<string, string>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-unused-file-path-join-dirname-'));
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

const PM = 'tests/fixtures-extensions/pm.js';

/* ------------------------------------------------------------------ *
 * Case C: `path.join(__dirname|import.meta.dirname, ...literals)`.
 *
 * `path.join(BASE, seg1, …, segN)` where BASE is EXACTLY the file's own
 * directory — the `__dirname` identifier or `import.meta.dirname` — and
 * every remaining segment is a string literal (no `${}` substitution, no
 * non-literal segment) names a concrete path relative to this file. The
 * joined path resolves EXACTLY against a scanned file (no substring, no
 * basename-only matching, no `..`, no absolute segment). A `path.join`
 * whose base is not the file's own directory, or that has a non-literal
 * segment, protects nothing.
 * ------------------------------------------------------------------ */

test('C: `path.join(import.meta.dirname, …literals)` keeps exactly-resolved files alive', async () => {
  // exact reproduction: tests/x.test.js + execFileAsync('node', [bin, …])
  const r = await hits({
    'package.json': JSON.stringify({ name: 'demo' }),
    'tests/x.test.js': [
      "const path = require('node:path');",
      "const { execFile } = require('node:child_process');",
      "const { promisify } = require('node:util');",
      'const execFileAsync = promisify(execFile);',
      'async function run() {',
      `  const bin = path.join(import.meta.dirname, 'fixtures-extensions', 'pm.js');`,
      `  await execFileAsync('node', [bin, 'try-ts']);`,
      '}',
      'run();',
    ].join('\n'),
    [PM]: 'console.log(process.argv);\n',
  });
  assert.ok(!r.includes(PM), `${PM} flagged: ${r.join(', ')}`);
});

test('C: same shape with `__dirname`', async () => {
  const r = await hits({
    'package.json': JSON.stringify({ name: 'demo' }),
    'tests/x.test.js': [
      "const path = require('node:path');",
      "const { execFile } = require('node:child_process');",
      "const { promisify } = require('node:util');",
      'const execFileAsync = promisify(execFile);',
      'async function run() {',
      `  const bin = path.join(__dirname, 'fixtures-extensions', 'pm.js');`,
      `  await execFileAsync('node', [bin, 'try-ts']);`,
      '}',
      'run();',
    ].join('\n'),
    [PM]: 'console.log(process.argv);\n',
  });
  assert.ok(!r.includes(PM), `${PM} flagged: ${r.join(', ')}`);
});

test('C: base must be exactly `__dirname` or `import.meta.dirname`; no substring or basename matching', async () => {
  const body = (expr: string): string => [
    "const path = require('node:path');",
    `const bin = ${expr};`,
    'console.log(bin);',
  ].join('\n');
  const cases = [
    `path.join(process.cwd(), 'fixtures-extensions', 'pm.js')`, // not own directory
    `path.join(os.tmpdir(), 'fixtures-extensions', 'pm.js')`,
    `path.join('/tmp', 'fixtures-extensions', 'pm.js')`, // absolute base
    `path.join('', 'fixtures-extensions', 'pm.js')`,
    `path.join('.', 'fixtures-extensions', 'pm.js')`,
    `path.join('..', 'tests', 'fixtures-extensions', 'pm.js')`,
    `path.join(root, 'fixtures-extensions', 'pm.js')`, // variable base
    `path.join(baseDir, 'fixtures-extensions', 'pm.js')`,
    `path.join(__dirname + '/fixtures-extensions', 'pm.js')`, // not exactly `__dirname`
    `path.join(__dirname, '..', 'tests', 'fixtures-extensions', 'pm.js')`, // `..` escape is not own-dir resolution
    `path.join(__dirname + 'x', 'fixtures-extensions', 'pm.js')`,
    `path.join(__filename, 'fixtures-extensions', 'pm.js')`, // `__filename` is not the directory
    `path.join(__dirname2, 'fixtures-extensions', 'pm.js')`,
    `path.join(myDirname, 'fixtures-extensions', 'pm.js')`,
    `path.join(import.meta.filename, 'fixtures-extensions', 'pm.js')`, // not `.dirname`
    `path.join(import.meta.url, 'fixtures-extensions', 'pm.js')`,
    `path.dirname(__dirname)`, // not `path.join`
    `path.resolve(__dirname, 'fixtures-extensions', 'pm.js')`, // not `path.join`
    `myPath.join(__dirname, 'fixtures-extensions', 'pm.js')`, // not `path.join`
    `path.joinX(__dirname, 'fixtures-extensions', 'pm.js')`,
  ];
  for (const expr of cases) {
    const r = await hits({
      'package.json': JSON.stringify({ name: 'demo' }),
      'tests/x.test.js': `${body(expr)}\n`,
      [PM]: 'console.log(process.argv);\n',
    });
    assert.ok(r.includes(PM), `${PM} should stay flagged for: ${expr} -> ${r.join(', ')}`);
  }
});

test('C: every segment must be a non-empty string literal; non-literal segments protect nothing', async () => {
  const body = (expr: string): string => [
    "const path = require('node:path');",
    "const name = 'pm.js';",
    `const bin = ${expr};`,
    'console.log(bin);',
  ].join('\n');
  const cases = [
    `path.join(__dirname, 'fixtures-extensions', name)`, // identifier segment
    `path.join(__dirname, 'fixtures-extensions', \`pm.js\`.length ? 'pm.js' : 'x')`, // expression segment
    `path.join(__dirname, 'fixtures-extensions', \`pm\` + '.js')`, // binary expression segment
    `path.join(__dirname, 'fixtures-extensions', \`\${name}\`)`, // template with substitution
    `path.join(__dirname, 'fixtures-extensions', \`pm.\${'js'}\`)`,
    `path.join(__dirname, 'fixtures-extensions', 'pm.js', name)`, // literal + non-literal mix
    `path.join(__dirname, 'fixtures-extensions', name, 'pm.js')`, // non-literal middle
    `path.join(__dirname, name)`, // non-literal first segment
    `path.join(__dirname, 'fixtures-extensions', '')`, // empty segment
    `path.join(__dirname, 'fixtures-extensions', '', 'pm.js')`,
    `path.join(__dirname, 'fixtures-extensions', '.', 'pm.js')`, // `.` segment is not exact
    `path.join(__dirname, 'fixtures-extensions', '..', 'fixtures-extensions', 'pm.js')`, // `..` segment
    `path.join(__dirname, 'fixtures-extensions\\pm.js')`, // backslash segment
    `path.join(__dirname, '/fixtures-extensions', 'pm.js')`, // absolute segment
    `path.join(__dirname, 'fixtures-extensions', 'pmX.js')`, // not exact target
    `path.join(__dirname, 'fixtures-extensions', 'pm.jsx')`,
    `path.join(__dirname, 'fixtures-extensions', 'pm')`, // no extension
    `path.join(__dirname, 'fixtures-extensions', 'PM.js')`, // case-sensitive
    `path.join(__dirname, 'pm.js')`, // wrong directory (basename-only would match; exact must not)
    `path.join(__dirname, 'fixtures-extensions')`, // directory itself is not a scanned file
    `path.join(__dirname)`, // no segments
    `path.join(__dirname, 'fixtures-extensions', 'pm.js', ...[])`, // spread is not a literal segment
  ];
  for (const expr of cases) {
    const r = await hits({
      'package.json': JSON.stringify({ name: 'demo' }),
      'tests/x.test.js': `${body(expr)}\n`,
      [PM]: 'console.log(process.argv);\n',
    });
    assert.ok(r.includes(PM), `${PM} should stay flagged for: ${expr} -> ${r.join(', ')}`);
  }
});

test('C: string-literal (non-substitution) segments are accepted', async () => {
  const r = await hits({
    'package.json': JSON.stringify({ name: 'demo' }),
    'tests/x.test.js': [
      "const path = require('node:path');",
      'const bin = path.join(__dirname, `fixtures-extensions`, `pm.js`);',
      'console.log(bin);',
    ].join('\n'),
    [PM]: 'console.log(process.argv);\n',
  });
  assert.ok(!r.includes(PM), `${PM} flagged: ${r.join(', ')}`);
});

test('C: `path.join(__dirname, …)` keeps `ts/unused-file` alive without suppressing `ts/unused-export`', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-path-join-unused-export-'));
  try {
    await mkdir(join(dir, 'tests', 'fixtures-extensions'), { recursive: true });
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'demo' }), 'utf8');
    await writeFile(join(dir, 'tests', 'x.test.js'), `const path = require('node:path');\nconst bin = path.join(__dirname, 'fixtures-extensions', 'pm.js');\nconsole.log(bin);\n`, 'utf8');
    await writeFile(join(dir, 'tests', 'fixtures-extensions', 'pm.js'), 'export const unused = 1;\n', 'utf8');
    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    assert.ok(!scan.findings.some((f) => f.ruleId === RULE && f.file === PM), `${PM} flagged as unused-file`);
    assert.ok(scan.findings.some((f) => f.ruleId === 'ts/unused-export' && f.file === PM), `ts/unused-export on ${PM} suppressed`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
