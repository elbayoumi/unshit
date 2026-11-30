import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';

async function scanProject(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-folder-loader-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const fix = await runFix(scan, { apply: false, ai: false });
    return {
      unused: scan.findings.filter((f) => f.ruleId === 'ts/unused-file').map((f) => f.file).sort(),
      deletions: [...fix.deletions].sort(),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function assertOnlyUnused(result: { unused: string[]; deletions: string[] }, expected: string[]): void {
  assert.deepEqual(result.unused, expected);
  assert.deepEqual(result.deletions, expected);
}

const manifest = '{"name":"r","main":"index.js"}\n';
const leaf = 'module.exports = () => ({ name: "x" });\n';
const orphan = 'const y = 2;\nconsole.log(y);\n';

test('a Sequelize-style models/index.js keeps every file in its folder', async () => {
  const result = await scanProject({
    'package.json': manifest,
    'index.js': 'module.exports = require("./models");\n',
    'models/index.js': [
      "const fs = require('fs');",
      "const path = require('path');",
      'const basename = path.basename(__filename);',
      'const db = {};',
      'fs.readdirSync(__dirname)',
      "  .filter((file) => file !== basename && file.slice(-3) === '.js')",
      '  .forEach((file) => {',
      '    const model = require(path.join(__dirname, file))();',
      '    db[model.name] = model;',
      '  });',
      'module.exports = db;',
      '',
    ].join('\n'),
    'models/User.js': leaf,
    'models/Room.js': leaf,
    'models/nested/Deep.js': orphan,
    'lib/orphan.js': orphan,
  });
  // readdir is not recursive here, so the nested file is still unreachable.
  assertOnlyUnused(result, ['lib/orphan.js', 'models/nested/Deep.js']);
});

test('the folder may be named through a variable and loaded with import()', async () => {
  const result = await scanProject({
    'package.json': '{"name":"r","type":"module","main":"index.js"}\n',
    'index.js': [
      "import { readdir } from 'node:fs/promises';",
      "import { dirname, join } from 'node:path';",
      "import { fileURLToPath, pathToFileURL } from 'node:url';",
      'const here = dirname(fileURLToPath(import.meta.url));',
      "const pluginDir = join(here, 'plugins');",
      'for (const name of await readdir(pluginDir)) {',
      '  await import(pathToFileURL(join(pluginDir, name)).href);',
      '}',
      '',
    ].join('\n'),
    'plugins/a.js': 'console.log("a");\n',
    'other/orphan.js': orphan,
  });
  assertOnlyUnused(result, ['other/orphan.js']);
});

test('a recursive walker keeps nested files', async () => {
  const result = await scanProject({
    'package.json': manifest,
    'index.js': [
      "const fs = require('fs');",
      "const path = require('path');",
      'function load(dir) {',
      '  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {',
      '    const full = path.join(dir, entry.name);',
      '    if (entry.isDirectory()) load(full);',
      '    else require(full);',
      '  }',
      '}',
      "load(path.join(__dirname, 'routes'));",
      '',
    ].join('\n'),
    'routes/a.js': leaf,
    'routes/v1/b.js': leaf,
    'orphan/c.js': orphan,
  });
  assertOnlyUnused(result, ['orphan/c.js']);
});

test('listing a folder without loading from it does not keep its files', async () => {
  const result = await scanProject({
    'package.json': manifest,
    'index.js': [
      "const fs = require('fs');",
      "const path = require('path');",
      "const pkg = require(path.join(__dirname, 'package.json'));",
      "const names = fs.readdirSync(path.join(__dirname, 'data'));",
      'console.log(pkg, names);',
      '',
    ].join('\n'),
    'data/orphan.js': orphan,
  });
  assertOnlyUnused(result, ['data/orphan.js']);
});

test('an unrelated computed require does not mark a folder that is only read as text', async () => {
  const result = await scanProject({
    'package.json': manifest,
    'index.js': [
      "const fs = require('fs');",
      "const path = require('path');",
      "const routes = path.join(__dirname, 'routes');",
      "for (const file of fs.readdirSync(routes).filter((f) => f.endsWith('.js'))) {",
      '  require(path.join(routes, file));',
      '}',
      'function read(dir) {',
      '  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {',
      '    const full = path.join(dir, entry.name);',
      '    if (entry.isDirectory()) read(full);',
      "    else console.log(fs.readFileSync(full, 'utf8'));",
      '  }',
      '}',
      "read(path.join(__dirname, 'src'));",
      '',
    ].join('\n'),
    'routes/a.js': leaf,
    'src/dead.js': orphan,
    'src/deep/dead.js': orphan,
  });
  assertOnlyUnused(result, ['src/dead.js', 'src/deep/dead.js']);
});
