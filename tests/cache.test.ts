import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { FindingCache, entryKey, hashContent } from '../src/core/cache.js';
import { scanSingleContent } from '../src/core/hook.js';
import { runScan } from '../src/core/scanner.js';

async function withTempProject(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-cache-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const full = join(dir, name);
      await mkdir(join(full, '..'), { recursive: true });
      await writeFile(full, content, 'utf8');
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('cached and uncached scans return identical findings', async () => {
  await withTempProject(
    {
      'a.ts': 'export function a(x: any) { return x; }\n',
      'b.ts': 'export function b() { try { return 1; } catch (e) { throw e; } }\n',
      'c.css': '.btn { color: red !important; }\n.btn { color: blue; }\n',
    },
    async (dir) => {
      const config = { ...DEFAULT_CONFIG };

      const uncached = await runScan(dir, config, [], { noCache: true });
      const cold = await runScan(dir, config, [], { noCache: false });
      const warm = await runScan(dir, config, [], { noCache: false });

      const normalize = (findings: typeof uncached.findings) =>
        findings.map((f) => ({ ...f })).sort((a, b) =>
          a.file.localeCompare(b.file)
          || a.span.line - b.span.line
          || a.ruleId.localeCompare(b.ruleId)
          || a.message.localeCompare(b.message),
        );

      assert.deepEqual(normalize(cold.findings), normalize(uncached.findings));
      assert.deepEqual(normalize(warm.findings), normalize(uncached.findings));
    },
  );
});

test('editing a file invalidates only that file cache entry', async () => {
  await withTempProject(
    {
      'a.ts': 'export const a: any = 1;\n',
      'b.ts': 'export const b: any = 2;\n',
    },
    async (dir) => {
      const config = { ...DEFAULT_CONFIG };
      await runScan(dir, config);

      const cacheDir = join(dir, '.unshit', 'cache');
      const filesBefore = (await readdir(cacheDir)).sort();
      const entries = filesBefore.filter((n) => n !== '_index.json');
      assert.equal(entries.length, 2);

      await writeFile(join(dir, 'a.ts'), 'export const a: number = 1;\n', 'utf8');

      const scan = await runScan(dir, config);
      const filesAfter = (await readdir(cacheDir)).sort();
      for (const name of entries) assert.ok(filesAfter.includes(name), 'old entries should remain');
      assert.equal(filesAfter.length, filesBefore.length + 1, 'only the edited file adds an entry');

      const aFindings = scan.findings.filter((f) => f.file === 'a.ts' && f.ruleId === 'ts/no-explicit-any');
      const bFindings = scan.findings.filter((f) => f.file === 'b.ts' && f.ruleId === 'ts/no-explicit-any');
      assert.equal(aFindings.length, 0);
      assert.equal(bFindings.length, 1);
    },
  );
});

test('FindingCache ignores entries from different config', async () => {
  await withTempProject(
    {
      'a.ts': 'export const a: any = 1;\n',
    },
    async (dir) => {
      const configA = { ...DEFAULT_CONFIG };
      const configB = { ...DEFAULT_CONFIG, disabledRules: ['ts/no-explicit-any'] };
      const scanA = await runScan(dir, configA);
      assert.ok(scanA.findings.some((f) => f.ruleId === 'ts/no-explicit-any'));

      const scanB = await runScan(dir, configB);
      assert.equal(scanB.findings.some((f) => f.ruleId === 'ts/no-explicit-any'), false);

      // Cache object also respects config hash directly.
      const cacheA = new FindingCache(dir, configA);
      const cacheB = new FindingCache(dir, configB);
      const dir_ = join(dir, '.unshit', 'cache');
      const [name] = (await readdir(dir_)).filter((n) => n !== '_index.json' && n.endsWith('.json'));
      assert.ok(name);
      const index = JSON.parse(await readFile(join(dir_, '_index.json'), 'utf8')) as { entries: Record<string, unknown> };
      const [key] = Object.keys(index.entries);
      assert.ok(key);
      // cacheB last wrote; cacheA should miss due to cfg hash mismatch
      assert.equal(cacheA.get(key, 'a.ts'), undefined);
      assert.ok(Array.isArray(cacheB.get(key, 'a.ts')));
    },
  );
});

test('identical content at different paths does not share cached findings', async () => {
  const source = 'fn main() { x.unwrap(); }\n';
  await withTempProject({ 'src/a.rs': source, 'tests/a.rs': source }, async (dir) => {
    for (let run = 0; run < 2; run += 1) {
      const scan = await runScan(dir, { ...DEFAULT_CONFIG });
      assert.deepEqual(
        scan.findings.filter((f) => f.ruleId === 'rust/no-unwrap').map((f) => f.file),
        ['src/a.rs'],
      );
    }
  });
});

test('a hook run does not remove findings from a later scan', async () => {
  const source = 'export async function g(db: any, ids: string[]) { for (const id of ids) { await db.user.findUnique({ where: { id } }); } }\n';
  await withTempProject({ 'a.ts': source }, async (dir) => {
    const config = { ...DEFAULT_CONFIG };
    const expected = (await runScan(dir, config, [], { noCache: true })).findings;
    assert.ok(expected.some((f) => f.ruleId === 'db/query-in-loop'));
    scanSingleContent(dir, 'a.ts', source, config);
    assert.deepEqual((await runScan(dir, config)).findings, expected);
  });
});

test('entry keys separate path, producer and rule set', () => {
  const keys = [
    entryKey('x', 'a.ts', 'scan', ['r1']),
    entryKey('x', 'b.ts', 'scan', ['r1']),
    entryKey('x', 'a.ts', 'hook', ['r1']),
    entryKey('x', 'a.ts', 'scan', ['r1', 'r2']),
    entryKey('y', 'a.ts', 'scan', ['r1']),
  ];
  assert.equal(new Set(keys).size, keys.length);
  assert.notEqual(keys[0], hashContent('x'));
});
