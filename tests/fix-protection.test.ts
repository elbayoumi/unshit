import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runFix } from '../src/core/fixer.js';
import { dockerCopySources, generatedFileReason } from '../src/core/fixers/fix-protection.js';
import { runScan } from '../src/core/scanner.js';

async function withTempProject(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-protect-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const target = join(dir, name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, 'utf8');
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function fix(dir: string, apply: boolean) {
  const scan = await runScan(dir, DEFAULT_CONFIG);
  return runFix(scan, { apply, ai: false });
}

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

function chain(length: number): Record<string, string> {
  const files: Record<string, string> = {
    'package.json': '{"name":"chain","version":"1.0.0","main":"src/index.ts"}\n',
    'src/index.ts': 'export const keep = 1;\nconsole.log(keep);\n',
  };
  for (let i = 1; i <= length; i++) {
    files[`src/f${i}.ts`] = i < length
      ? `import { v${i + 1} } from './f${i + 1}';\nexport const v${i} = v${i + 1} + 1;\n`
      : `export const v${i} = 1;\n`;
  }
  return files;
}

test('fix says so when the pass limit stops it while files still change, and stays quiet once settled', async () => {
  await withTempProject(chain(14), async (dir) => {
    const first = await fix(dir, true);
    assert.equal(first.passes, 10);
    assert.ok(first.notes.some((n) => /stopped after 10 passes/.test(n) && /--apply/.test(n)), first.notes.join('|'));

    const preview = await fix(dir, false);
    assert.ok(preview.notes.some((n) => /stopped after 10 passes/.test(n) && !/--apply/.test(n)));

    await fix(dir, true);
    const settled = await fix(dir, true);
    assert.equal(settled.notes.filter((n) => /stopped after/.test(n)).length, 0);
  });
});

test('fix leaves a file a Dockerfile copies by name alone, and fixes the same file without the Dockerfile', async () => {
  const files = {
    'package.json': '{"name":"app","version":"1.0.0","main":"src/index.ts"}\n',
    'src/index.ts': 'import { used } from "../docker/proxy";\nconsole.log(used);\n',
    'docker/proxy.ts': 'export const used = 1;\nexport const config = { matcher: "/:path*" };\n',
  };
  await withTempProject({ ...files, Dockerfile: 'FROM node:22\nCOPY docker/proxy.ts ./src\n' }, async (dir) => {
    const preview = await fix(dir, false);
    assert.ok(preview.skipped.some((s) => s.file === 'docker/proxy.ts' && /Dockerfile/.test(s.reason)));
    await fix(dir, true);
    assert.match(await readFile(join(dir, 'docker/proxy.ts'), 'utf8'), /^export const used = 1;\nexport const config/);
  });
  await withTempProject(files, async (dir) => {
    await fix(dir, true);
    assert.match(await readFile(join(dir, 'docker/proxy.ts'), 'utf8'), /\nconst config/);
  });
});

test('a Dockerfile in a subfolder protects files named relative to its folder or to the project root', async () => {
  await withTempProject({
    'package.json': '{"name":"app","version":"1.0.0","main":"src/index.ts"}\n',
    'src/index.ts': 'console.log("hi");\n',
    'deploy/Dockerfile': 'FROM node:22\nCOPY --chown=node:node proxy.ts ./src/\nADD ["src/extra.ts", "./x.ts"]\n',
    'deploy/proxy.ts': 'export const a = 1;\n',
    'src/extra.ts': 'export const b = 2;\n',
  }, async (dir) => {
    await fix(dir, true);
    assert.match(await readFile(join(dir, 'deploy/proxy.ts'), 'utf8'), /^export const a/);
    assert.match(await readFile(join(dir, 'src/extra.ts'), 'utf8'), /^export const b/);
  });
});

test('COPY of a whole directory or `.` does not protect the project', async () => {
  await withTempProject({
    'package.json': '{"name":"app","version":"1.0.0","main":"src/index.ts"}\n',
    'src/index.ts': 'import { used } from "./lib";\nconsole.log(used);\n',
    'src/lib.ts': 'export const used = 1;\nexport const dead = 1;\n',
    Dockerfile: 'FROM node:22\nCOPY . .\nCOPY src ./src\n',
  }, async (dir) => {
    await fix(dir, true);
    assert.match(await readFile(join(dir, 'src/lib.ts'), 'utf8'), /\nconst dead/);
  });
});

test('fix does not touch generated files, by header or by folder, and does not delete unused ones', async () => {
  await withTempProject({
    'package.json': '{"name":"app","version":"1.0.0","main":"src/index.ts"}\n',
    'src/index.ts': 'import { used } from "../api/types";\nimport { client } from "./generated/client";\nimport { plain } from "./plain";\nconsole.log(used, client, plain);\n',
    'api/types.ts': '// GENERATED FILE. DO NOT EDIT.\nexport const used = 1;\nexport type webhooks = Record<string, never>;\n',
    'src/generated/client.ts': 'export const client = 1;\nexport const unusedClient = 2;\n',
    'src/generated/orphan.ts': 'export const orphan = 1;\n',
    'src/plain.ts': 'export const plain = 1;\nexport const unusedPlain = 2;\n',
  }, async (dir) => {
    const preview = await fix(dir, false);
    assert.ok(preview.skipped.some((s) => s.file === 'api/types.ts' && /generated/.test(s.reason)));
    await fix(dir, true);
    assert.match(await readFile(join(dir, 'api/types.ts'), 'utf8'), /\nexport type webhooks/);
    assert.match(await readFile(join(dir, 'src/generated/client.ts'), 'utf8'), /export const unusedClient/);
    assert.ok(await exists(join(dir, 'src/generated/orphan.ts')));
    assert.match(await readFile(join(dir, 'src/plain.ts'), 'utf8'), /\nconst unusedPlain/);
  });
});

test('dockerCopySources reads shell and JSON forms, skips --from and flags', () => {
  const text = [
    'FROM node:22 AS build',
    'COPY --chown=node:node a.ts b.ts ./dest/',
    'COPY --from=build /app/out /out',
    'ADD ["c d.ts", "/dest"]',
    'COPY multi \\',
    '  line.ts ./x',
    '# COPY commented.ts ./x',
  ].join('\n');
  assert.deepEqual(dockerCopySources(text), ['a.ts', 'b.ts', 'c d.ts', 'multi', 'line.ts']);
});

test('generatedFileReason looks only at the first lines and at generated folders', () => {
  assert.ok(generatedFileReason({ relPath: 'x.ts', content: '/* @generated */\nexport const a = 1;\n' }));
  assert.ok(generatedFileReason({ relPath: 'src/__generated__/x.ts', content: 'export const a = 1;\n' }));
  assert.ok(generatedFileReason({ relPath: 'src/schema.gen.ts', content: 'export const a = 1;\n' }));
  assert.equal(generatedFileReason({ relPath: 'x.ts', content: `${'\n'.repeat(20)}// do not edit this\n` }), null);
  assert.equal(generatedFileReason({ relPath: 'src/regen.ts', content: 'export const a = 1;\n' }), null);
});
