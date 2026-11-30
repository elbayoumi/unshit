import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';

async function scanProject(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-dts-sibling-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const fix = await runFix(scan, { apply: false, ai: false });
    return {
      unusedFiles: scan.findings.filter((f) => f.ruleId === 'ts/unused-file').map((f) => f.file).sort(),
      unusedExports: scan.findings.filter((f) => f.ruleId === 'ts/unused-export').map((f) => f.file).sort(),
      deletions: [...fix.deletions].sort(),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const manifest = '{"name":"r","main":"index.js"}\n';

for (const [runtimeExt, declExt] of [['js', 'd.ts'], ['mjs', 'd.mts'], ['cjs', 'd.cts']]) {
  test(`a sibling .${declExt} does not steal the import of the .${runtimeExt} file`, async () => {
    const spec = runtimeExt === 'js' ? './sub/a.contract' : `./sub/a.contract.${runtimeExt}`;
    const result = await scanProject({
      'package.json': manifest,
      'index.js': `const c = require('${spec}');\nmodule.exports = c;\n`,
      [`sub/a.contract.${runtimeExt}`]: 'module.exports = { x: 1 };\n',
      [`sub/a.contract.${declExt}`]: 'export declare const x: number;\n',
      'sub/orphan.js': 'const y = 2;\nconsole.log(y);\n',
    });
    assert.deepEqual(result.unusedFiles, ['sub/orphan.js']);
    assert.deepEqual(result.deletions, ['sub/orphan.js']);
  });
}

test('a type-only or dynamic import resolved to a declaration file keeps the runtime file', async () => {
  const result = await scanProject({
    'package.json': '{"name":"r","main":"src/main.ts"}\n',
    'src/main.ts': "import type { T } from './typed';\nexport const load = async (): Promise<T> => import('./lazy');\n",
    'src/typed.js': 'module.exports = {};\n',
    'src/typed.d.ts': 'export type T = unknown;\n',
    'src/lazy.js': 'module.exports = {};\n',
    'src/lazy.d.ts': 'export {};\n',
  });
  assert.deepEqual(result.unusedFiles, []);
});

test('named imports through a declaration file also consume the runtime exports', async () => {
  const result = await scanProject({
    'package.json': '{"name":"r","type":"module","main":"index.js"}\n',
    'index.js': "import { x } from './lib.js';\nconsole.log(x);\n",
    'lib.js': 'export const x = 1;\n',
    'lib.d.ts': 'export declare const x: number;\n',
  });
  assert.deepEqual(result.unusedExports, []);
});
