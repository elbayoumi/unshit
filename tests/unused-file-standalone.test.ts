import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { planUnusedFileDeletions } from '../src/core/fixers/unused-file.js';
import { runScan } from '../src/core/scanner.js';

const orphan = 'const y = 2;\nconsole.log(y);\n';
const worker = "importScripts('https://cdn.example.com/sw.js');\n";

async function withProject<T>(files: Record<string, string>, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-standalone-'));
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

async function assertOnlyUnused(files: Record<string, string>, expected: string[]): Promise<void> {
  await withProject(files, async (dir) => {
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const fix = await runFix(scan, { apply: false, ai: false });
    assert.deepEqual(scan.findings.filter((f) => f.ruleId === 'ts/unused-file').map((f) => f.file).sort(), expected);
    assert.deepEqual([...fix.deletions].sort(), expected);
  });
}

test('a script with a shebang line is run directly, so it is not unused', async () => {
  await assertOnlyUnused({
    'package.json': '{"name":"r","main":"index.js"}\n',
    'index.js': 'console.log("main");\n',
    'support/relay.js': `#!/usr/bin/env node\n${orphan}`,
    'support/orphan.js': orphan,
    'support/mentions.js': `const line = "#!/usr/bin/env node";\n${orphan}`,
  }, ['support/mentions.js', 'support/orphan.js']);
});

test("a package's public/ folder is served by URL, so its files are not unused", async () => {
  await assertOnlyUnused({
    'package.json': '{"name":"r","main":"index.js"}\n',
    'index.js': 'console.log("main");\n',
    'public/sw.js': worker,
    'web/package.json': '{"name":"w","main":"index.js"}\n',
    'web/index.js': 'console.log("web");\n',
    'web/public/PushWorker.js': worker,
    'web/public/vendor/lib.js': orphan,
    'web/src/public/orphan.js': orphan,
    'web/publicity/orphan.js': orphan,
    'tools/public/orphan.js': orphan,
  }, ['tools/public/orphan.js', 'web/publicity/orphan.js', 'web/src/public/orphan.js']);
});

test('fix refuses a stale finding for a standalone file', async () => {
  await withProject({
    'package.json': '{"name":"r","main":"index.js"}\n',
    'index.js': 'console.log("main");\n',
    'public/sw.js': worker,
    'support/orphan.js': orphan,
  }, async (dir) => {
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const [finding] = scan.findings.filter((f) => f.ruleId === 'ts/unused-file');
    assert.ok(finding);
    const plan = planUnusedFileDeletions(scan, [{ ...finding, file: 'public/sw.js' }], new Set(), new Set());
    assert.deepEqual(plan.deletions, []);
    assert.match(plan.skipped[0]?.reason ?? '', /runs without an import/);
  });
});
