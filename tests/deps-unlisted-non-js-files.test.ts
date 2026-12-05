import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

async function unlistedFor(files: Record<string, string>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-deps-non-js-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const scan = await runScan(dir, { ...DEFAULT_CONFIG });
    return scan.findings.filter((f) => f.ruleId === 'deps/unlisted-dependency').map((f) => `${f.file}: ${f.evidence}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('deps/unlisted-dependency ignores JS-looking text inside Python files', async () => {
  const gen = [
    'import_path = "./x"',
    'line = f"import {{ foo }} from \'{import_path}\';"',
    'snippet = "const CryptoJS = require(\'crypto-js\');"',
    'print(line, snippet)',
    '',
  ].join('\n');
  const r = await unlistedFor({
    'package.json': JSON.stringify({ name: 'demo', version: '1.0.0' }),
    'tools/gen.py': gen,
  });
  assert.deepEqual(r, []);
});

test('deps/unlisted-dependency still reports a missing package imported from a JS file', async () => {
  const r = await unlistedFor({
    'package.json': JSON.stringify({ name: 'demo', version: '1.0.0' }),
    'src/index.js': "import x from 'missing-pkg';\nconsole.log(x);\n",
  });
  assert.deepEqual(r, ["src/index.js: import 'missing-pkg'"]);
});
