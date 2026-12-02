import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { runScan } from '../src/core/scanner.js';

async function withProject<T>(files: Record<string, string>, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-entry-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const lib = 'export const add = (a: number, b: number): number => a + b;\nconsole.log(add(1, 2));\n';
const base = { 'package.json': '{"name":"r","main":"src/index.js"}\n', 'src/index.js': 'console.log(1);\n' };

test('benchmark scripts and type-test files are entry points, not unused files', async () => {
  await withProject({
    ...base,
    'packages/core/benchmark/run.ts': lib,
    'packages/core/bench/parse.ts': lib,
    'src/parse.bench.ts': lib,
    'src/types.test-d.ts': lib,
    'type-tests/api.ts': lib,
    'src/orphan.ts': lib,
  }, async (dir) => {
    const scan = await runScan(dir, DEFAULT_CONFIG);
    assert.deepEqual(scan.findings.filter((f) => f.ruleId === 'ts/unused-file').map((f) => f.file), ['src/orphan.ts']);
    const dead = scan.findings.filter((f) => f.ruleId === 'ts/unused-export').map((f) => f.file);
    assert.ok(!dead.some((f) => /bench|test-d|type-tests/.test(f)), dead.join(','));
  });
});

test('fix --apply keeps standalone scripts that look intentional', async () => {
  await withProject({
    ...base,
    'tools/guarded.js': `export const x = 1;\nif (require.main === module) { console.log(x); }\n`,
    'tools/exits.mjs': `export const y = 1;\nif (!process.env.OK) process.exit(1);\n`,
    'tools/meta.mjs': `import { fileURLToPath } from 'node:url';\nexport const z = 1;\nif (import.meta.url === \`file://\${process.argv[1]}\`) console.log(z);\n`,
    'lib/orphan.ts': lib,
  }, async (dir) => {
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const fix = await runFix(scan, { apply: false, ai: false });
    assert.deepEqual([...fix.deletions].sort(), ['lib/orphan.ts']);
  });
});
