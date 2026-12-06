// Cases found by running the published CLI on public repositories.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

async function unusedExports(files: Record<string, string>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-exports-oss-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const result = await runScan(dir, { ...DEFAULT_CONFIG }, [], { noCache: true });
    return result.findings.filter((f) => f.ruleId === 'ts/unused-export').map((f) => `${f.file}:${f.evidence}`).sort();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const manifest = (deps: Record<string, string>): string => JSON.stringify({ name: 'demo', dependencies: deps });
const PROXY = 'export const config = { matcher: [] };\nexport default function proxy() { return null; }\n';

test('a Next.js proxy that a Dockerfile copies into the app keeps its exports', async () => {
  const files = { 'package.json': manifest({ next: '1' }), 'docker/proxy.ts': PROXY };
  assert.deepEqual(await unusedExports({ ...files, Dockerfile: 'COPY . .\nCOPY docker/proxy.ts ./src\n' }), []);
  assert.equal((await unusedExports(files)).length, 2, 'without the COPY nothing loads it');
});

test('a Dockerfile copy does not protect a proxy file outside a Next.js app', async () => {
  const found = await unusedExports({
    'package.json': manifest({}),
    'docker/proxy.ts': PROXY,
    Dockerfile: 'COPY docker/proxy.ts ./src\n',
  });
  assert.equal(found.length, 2);
});

test('only a copy to the app root or src counts as loaded by Next.js', async () => {
  const files = { 'package.json': manifest({ next: '1' }), 'docker/proxy.ts': PROXY };
  const left = async (dockerfile: string) => (await unusedExports({ ...files, Dockerfile: dockerfile })).length;
  assert.equal(await left('WORKDIR /app\nCOPY docker/proxy.ts /app/src/proxy.ts\n'), 0);
  assert.equal(await left('WORKDIR /app\nCOPY docker/proxy.ts ./\n'), 0);
  assert.equal(await left('WORKDIR /app\nCOPY docker/proxy.ts ./lib\n'), 2);
  assert.equal(await left('WORKDIR /app\nCOPY docker/proxy.ts /opt/src/\n'), 2);
  assert.equal(await left('WORKDIR /app\nCOPY docker/proxy.ts ./src/helper.ts\n'), 2);
});

test('a swizzled Docusaurus theme module keeps its default export only', async () => {
  const source = 'export const helper = 1;\nexport default { a: 1 };\n';
  const inSite = await unusedExports({
    'site/package.json': manifest({ '@docusaurus/core': '1' }),
    'package.json': manifest({}),
    'site/src/theme/MDXComponents.js': source,
    'site/src/other/Thing.js': source,
  });
  assert.deepEqual(inSite, [
    'site/src/other/Thing.js:export ... helper',
    'site/src/other/Thing.js:export default ...',
    'site/src/theme/MDXComponents.js:export ... helper',
  ]);
});
