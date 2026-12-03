import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../src/cli.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { assessArchitecture, inferStructuralPreset, inspectArchitectureDoc } from '../src/core/architecture-contract.js';
import { buildImportGraph } from '../src/core/import-graph.js';
import { runScan } from '../src/core/scanner.js';

async function makeTempRepo(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'unshit-arch-'));
}

test('inferStructuralPreset detects FSD, Clean/Hexagonal, MVC, and Flat layouts', () => {
  const fsd = inferStructuralPreset([
    { absPath: '/a/src/shared/ui.ts', relPath: 'src/shared/ui.ts', ext: '.ts', content: '', lines: [] },
    { absPath: '/a/src/entities/user.ts', relPath: 'src/entities/user.ts', ext: '.ts', content: '', lines: [] },
    { absPath: '/a/src/features/auth.ts', relPath: 'src/features/auth.ts', ext: '.ts', content: '', lines: [] },
    { absPath: '/a/src/pages/home.ts', relPath: 'src/pages/home.ts', ext: '.ts', content: '', lines: [] },
  ]);
  assert.equal(fsd.family, 'directional-layered');
  assert.equal(fsd.preset, 'fsd');

  const clean = inferStructuralPreset([
    { absPath: '/a/src/domain/order.ts', relPath: 'src/domain/order.ts', ext: '.ts', content: '', lines: [] },
    { absPath: '/a/src/application/place.ts', relPath: 'src/application/place.ts', ext: '.ts', content: '', lines: [] },
    { absPath: '/a/src/infrastructure/db.ts', relPath: 'src/infrastructure/db.ts', ext: '.ts', content: '', lines: [] },
  ]);
  assert.equal(clean.family, 'directional-layered');
  assert.equal(clean.preset, 'clean-hexagonal');

  const mvc = inferStructuralPreset([
    { absPath: '/a/src/models/user.ts', relPath: 'src/models/user.ts', ext: '.ts', content: '', lines: [] },
    { absPath: '/a/src/services/user.ts', relPath: 'src/services/user.ts', ext: '.ts', content: '', lines: [] },
    { absPath: '/a/src/controllers/user.ts', relPath: 'src/controllers/user.ts', ext: '.ts', content: '', lines: [] },
  ]);
  assert.equal(mvc.family, 'layer-based');
  assert.equal(mvc.preset, 'mvc-layered');

  const flat = inferStructuralPreset([
    { absPath: '/a/src/index.ts', relPath: 'src/index.ts', ext: '.ts', content: '', lines: [] },
    { absPath: '/a/src/helper.ts', relPath: 'src/helper.ts', ext: '.ts', content: '', lines: [] },
  ]);
  assert.equal(flat.family, 'flat');
  assert.equal(flat.preset, 'flat');
});

test('assessArchitecture advises when ARCHITECTURE.md is missing and detects Rank-DAG drift as info', async () => {
  const dir = await makeTempRepo();
  try {
    await mkdir(join(dir, 'src/domain'), { recursive: true });
    await mkdir(join(dir, 'src/infrastructure'), { recursive: true });
    await writeFile(join(dir, 'src/infrastructure/repo.ts'), 'export const repo = 1;\n');
    await writeFile(join(dir, 'src/domain/order.ts'), "import { repo } from '../infrastructure/repo.js';\nexport const o = repo;\n");

    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    const graph = buildImportGraph({ rootDir: dir, config: DEFAULT_CONFIG, files: scan.files });
    const arch = await assessArchitecture(dir, scan.files, graph, 1);

    assert.equal(arch.docStatus, 'missing');
    assert.ok(arch.advice?.includes('ARCHITECTURE.md'));
    assert.equal(arch.preset, 'clean-hexagonal');
    assert.equal(arch.driftCount, 1);
    assert.equal(arch.violations[0]?.severity, 'info');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('assessArchitecture enforces fenced unshit-arch JSON contract at error severity and honors allow', async () => {
  const dir = await makeTempRepo();
  try {
    await mkdir(join(dir, 'src/domain'), { recursive: true });
    await mkdir(join(dir, 'src/infrastructure'), { recursive: true });
    await writeFile(join(dir, 'src/infrastructure/repo.ts'), 'export const repo = 1;\n');
    await writeFile(join(dir, 'src/domain/order.ts'), "import { repo } from '../infrastructure/repo.js';\nexport const o = repo;\n");
    await writeFile(
      join(dir, 'ARCHITECTURE.md'),
      '# Architecture\n\n```unshit-arch\n{"pattern":"clean-hexagonal","ranks":{"domain":0,"infrastructure":2}}\n```\n',
    );

    const doc = await inspectArchitectureDoc(dir);
    assert.equal(doc.status, 'contract');

    const code = await main(['structure', dir, '--format', 'json', '--fail-on', 'error']);
    assert.equal(code, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('inspectArchitectureDoc handles prose-only and invalid-contract safely', async () => {
  const dir = await makeTempRepo();
  try {
    await writeFile(join(dir, 'ARCHITECTURE.md'), '# Architecture\nThis repo has layers.\n');
    const prose = await inspectArchitectureDoc(dir);
    assert.equal(prose.status, 'prose-only');

    await writeFile(join(dir, 'ARCHITECTURE.md'), '# Architecture\n```unshit-arch\n{bad json\n```\n');
    const bad = await inspectArchitectureDoc(dir);
    assert.equal(bad.status, 'invalid-contract');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('assessArchitecture evaluates monorepo subpackages independently with per-package presets', async () => {
  const dir = await makeTempRepo();
  try {
    // Package 1: Node backend using mvc-layered (models -> services drift)
    await mkdir(join(dir, 'chix_backend/models'), { recursive: true });
    await mkdir(join(dir, 'chix_backend/services'), { recursive: true });
    await mkdir(join(dir, 'chix_backend/controllers'), { recursive: true });
    await writeFile(join(dir, 'chix_backend/package.json'), JSON.stringify({ name: 'chix_backend' }));
    await writeFile(join(dir, 'chix_backend/services/auth.js'), 'export const auth = 1;\n');
    await writeFile(
      join(dir, 'chix_backend/models/user.js'),
      "import { auth } from '../services/auth.js';\nexport const user = auth;\n",
    );
    await writeFile(
      join(dir, 'chix_backend/controllers/user.js'),
      "import { auth } from '../services/auth.js';\nexport const ctrl = auth;\n",
    );

    // Package 2: Flutter app using feature-modular (core -> features drift)
    await mkdir(join(dir, 'chix-app/lib/core'), { recursive: true });
    await mkdir(join(dir, 'chix-app/lib/features/auth'), { recursive: true });
    await writeFile(join(dir, 'chix-app/pubspec.yaml'), 'name: chix_app\n');
    await writeFile(join(dir, 'chix-app/lib/features/auth/login.dart'), 'class Login {}\n');
    await writeFile(
      join(dir, 'chix-app/lib/core/router.dart'),
      "import '../features/auth/login.dart';\nclass Router {}\n",
    );

    // Package 3: package named `shared` using mvc-layered (prefix must not hijack layer classification)
    await mkdir(join(dir, 'packages/shared/src/models'), { recursive: true });
    await mkdir(join(dir, 'packages/shared/src/services'), { recursive: true });
    await writeFile(join(dir, 'packages/shared/package.json'), JSON.stringify({ name: '@repo/shared' }));
    await writeFile(join(dir, 'packages/shared/src/services/calc.ts'), 'export const calc = 1;\n');
    await writeFile(
      join(dir, 'packages/shared/src/models/item.ts'),
      "import { calc } from '../services/calc.js';\nexport const item = calc;\n",
    );

    // Per-package contract on chix_backend upgrades its drift to error while others stay info
    await writeFile(
      join(dir, 'chix_backend/ARCHITECTURE.md'),
      '```unshit-arch\n{"pattern":"mvc-layered","ranks":{"models":0,"services":2,"controllers":3}}\n```\n',
    );

    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    const graph = buildImportGraph({ rootDir: dir, config: DEFAULT_CONFIG, files: scan.files, manifests: scan.manifests });
    const arch = await assessArchitecture(dir, scan.files, graph, 1, scan.manifests);

    assert.ok(arch.packages);
    assert.equal(arch.packages.length, 3);

    const byPkg = new Map(arch.packages.map((p) => [p.package, p]));
    assert.equal(byPkg.get('chix-app')?.preset, 'feature-modular');
    assert.equal(byPkg.get('chix-app')?.driftCount, 1);
    assert.equal(byPkg.get('chix-app')?.violations[0]?.severity, 'info');

    assert.equal(byPkg.get('chix_backend')?.preset, 'mvc-layered');
    assert.equal(byPkg.get('chix_backend')?.docStatus, 'contract');
    assert.equal(byPkg.get('chix_backend')?.driftCount, 1);
    assert.equal(byPkg.get('chix_backend')?.violations[0]?.severity, 'error');

    assert.equal(byPkg.get('packages/shared')?.preset, 'mvc-layered');
    assert.equal(byPkg.get('packages/shared')?.driftCount, 1);
    assert.equal(byPkg.get('packages/shared')?.violations[0]?.fromLayer, 'models');
    assert.equal(byPkg.get('packages/shared')?.violations[0]?.toLayer, 'services');

    assert.equal(arch.driftCount, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('assessArchitecture ignores cross-package edges for intra-package Rank-DAG checks', async () => {
  const dir = await makeTempRepo();
  try {
    await mkdir(join(dir, 'packages/a/models'), { recursive: true });
    await mkdir(join(dir, 'packages/a/services'), { recursive: true });
    await mkdir(join(dir, 'packages/b/services'), { recursive: true });
    await writeFile(join(dir, 'packages/a/package.json'), JSON.stringify({ name: 'pkg-a' }));
    await writeFile(join(dir, 'packages/b/package.json'), JSON.stringify({ name: 'pkg-b' }));
    await writeFile(join(dir, 'packages/b/services/helper.ts'), 'export const helper = 1;\n');
    await writeFile(join(dir, 'packages/a/services/local.ts'), 'export const local = 1;\n');
    // Cross-package import from a/models to b/services should not be treated as intra-package MVC drift
    await writeFile(
      join(dir, 'packages/a/models/user.ts'),
      "import { helper } from '../../b/services/helper.js';\nexport const user = helper;\n",
    );

    const scan = await runScan(dir, DEFAULT_CONFIG, [], { noCache: true });
    const graph = buildImportGraph({ rootDir: dir, config: DEFAULT_CONFIG, files: scan.files, manifests: scan.manifests });
    const arch = await assessArchitecture(dir, scan.files, graph, 1);

    assert.equal(arch.driftCount, 0);
    assert.equal(arch.packages?.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
