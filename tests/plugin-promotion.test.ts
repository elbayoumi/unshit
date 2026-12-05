import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '..', '..');

function makeZip(pluginJson: string): Buffer {
  const data = Buffer.from(pluginJson);
  const name = Buffer.from('.claude-plugin/plugin.json');
  const lh = Buffer.alloc(30 + name.length);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4);
  lh.writeUInt16LE(0, 6);
  lh.writeUInt16LE(0, 8);
  lh.writeUInt16LE(0, 10);
  lh.writeUInt16LE(0, 12);
  lh.writeUInt32LE(0, 14);
  lh.writeUInt32LE(data.length, 18);
  lh.writeUInt32LE(data.length, 22);
  lh.writeUInt16LE(name.length, 26);
  lh.writeUInt16LE(0, 28);
  name.copy(lh, 30);
  const ch = Buffer.alloc(46 + name.length);
  ch.writeUInt32LE(0x02014b50, 0);
  ch.writeUInt16LE(0x0314, 4);
  ch.writeUInt16LE(20, 6);
  ch.writeUInt16LE(0, 8);
  ch.writeUInt16LE(0, 10);
  ch.writeUInt16LE(0, 12);
  ch.writeUInt16LE(0, 14);
  ch.writeUInt32LE(0, 16);
  ch.writeUInt32LE(data.length, 20);
  ch.writeUInt32LE(data.length, 24);
  ch.writeUInt16LE(name.length, 28);
  ch.writeUInt16LE(0, 30);
  ch.writeUInt16LE(0, 32);
  ch.writeUInt16LE(0, 34);
  ch.writeUInt16LE(0, 36);
  ch.writeUInt32LE(0, 38);
  ch.writeUInt32LE(0, 42);
  name.copy(ch, 46);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(ch.length, 12);
  eocd.writeUInt32LE(lh.length + data.length, 16);
  return Buffer.concat([lh, data, ch, eocd]);
}

function makeMocks(version: string, pluginVersion: string, overrides: any = {}) {
  const zipBuf = makeZip(JSON.stringify({ name: 'unshit', version: pluginVersion }));
  const zipHash = createHash('sha256').update(zipBuf).digest('hex');
  const shaText = zipHash + '  unshit-plugin-' + version + '.zip\n';
  const base: any = {
    npmView: async () => version,
    ghReleaseView: async () => ({
      isDraft: false,
      isPrerelease: false,
      assets: [
        { name: 'unshit-plugin-' + version + '.zip', digest: 'sha256:' + zipHash },
        { name: 'unshit-plugin-' + version + '.zip.sha256' },
      ],
    }),
    downloadAsset: async (_tag: string, name: string) => name.endsWith('.sha256') ? Buffer.from(shaText) : zipBuf,
  };
  return { ...base, ...overrides, _zipHash: zipHash, _zipBuf: zipBuf, _shaText: shaText };
}

async function loadPromotion() {
  const mod: any = await import(pathToFileURL(join(ROOT, 'scripts', 'promote-plugin.mjs')).href);
  return mod.runPromotion;
}

const SEEDED_CATALOG = JSON.stringify({
  name: 'unshit',
  owner: { name: 'existing' },
  plugins: [
    { name: 'other', source: { source: 'archive', url: 'https://example.com/other.zip', sha256: 'b'.repeat(64) }, extra: 42 },
  ],
}, null, 2) + '\n';

function seedCatalog(dir: string): string {
  const p = join(dir, 'marketplace.json');
  writeFileSync(p, SEEDED_CATALOG, 'utf8');
  return p;
}

test('dry run writes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'promo-'));
  const catalogPath = join(dir, 'marketplace.json');
  try {
    const m = makeMocks('1.2.3', '1.2.3');
    const runPromotion = await loadPromotion();
    const r = await runPromotion('1.2.3', { yes: false, catalogPath }, m);
    assert.equal(r.wrote, false);
    assert.ok(!existsSync(catalogPath));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('successful promotion writes catalog', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'promo-'));
  const catalogPath = join(dir, 'marketplace.json');
  try {
    const m = makeMocks('1.2.3', '1.2.3');
    const runPromotion = await loadPromotion();
    const r = await runPromotion('1.2.3', { yes: true, catalogPath }, m);
    assert.equal(r.wrote, true);
    const cat = JSON.parse(readFileSync(catalogPath, 'utf8'));
    assert.equal(cat.plugins[0].source.source, 'archive');
    assert.equal(cat.plugins[0].source.sha256, m._zipHash);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function failureCase(name: string, mutate: (m: any) => any, seed = true) {
  test(name, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'promo-'));
    const catalogPath = seed ? seedCatalog(dir) : join(dir, 'marketplace.json');
    const before = seed ? readFileSync(catalogPath, 'utf8') : null;
    try {
      const m = makeMocks('1.2.3', '1.2.3');
      const bad = mutate(m);
      const runPromotion = await loadPromotion();
      await assert.rejects(() => runPromotion('1.2.3', { yes: true, catalogPath }, bad));
      if (seed) {
        assert.equal(readFileSync(catalogPath, 'utf8'), before);
      } else {
        assert.ok(!existsSync(catalogPath));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

failureCase('npm missing version fails', (m) => ({ ...m, npmView: async () => '' }));
failureCase('missing release fails', (m) => ({ ...m, ghReleaseView: async () => { throw new Error('not found'); } }));
failureCase('missing asset fails', (m) => ({ ...m, ghReleaseView: async () => ({ isDraft: false, isPrerelease: false, assets: [] }) }));
failureCase('digest mismatch (sha256 file) fails', (m) => ({ ...m, downloadAsset: async (_t: string, name: string) => name.endsWith('.sha256') ? Buffer.from('0'.repeat(64) + '\n') : m._zipBuf }));
failureCase('github asset digest mismatch fails', (m) => ({ ...m, ghReleaseView: async () => ({ isDraft: false, isPrerelease: false, assets: [{ name: 'unshit-plugin-1.2.3.zip', digest: 'sha256:' + '0'.repeat(64) }, { name: 'unshit-plugin-1.2.3.zip.sha256' }] }) }));
failureCase('wrong version inside zip fails', (m) => makeMocks('1.2.3', '9.9.9'));
failureCase('draft release fails', (m) => ({ ...m, ghReleaseView: async () => ({ isDraft: true, isPrerelease: false, assets: [{ name: 'unshit-plugin-1.2.3.zip' }, { name: 'unshit-plugin-1.2.3.zip.sha256' }] }) }));
failureCase('prerelease fails', (m) => ({ ...m, ghReleaseView: async () => ({ isDraft: false, isPrerelease: true, assets: [{ name: 'unshit-plugin-1.2.3.zip' }, { name: 'unshit-plugin-1.2.3.zip.sha256' }] }) }));

test('stale older promotion fails and leaves catalog unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'promo-'));
  const catalogPath = seedCatalog(dir);
  // make seeded catalog a newer version
  const newer = JSON.parse(SEEDED_CATALOG);
  newer.plugins.push({ name: 'unshit', source: { source: 'archive', url: 'https://github.com/elbayoumi/unshit/releases/download/v2.0.0/unshit-plugin-2.0.0.zip', sha256: 'a'.repeat(64) } });
  writeFileSync(catalogPath, JSON.stringify(newer, null, 2) + '\n', 'utf8');
  const before = readFileSync(catalogPath, 'utf8');
  try {
    const m = makeMocks('1.2.3', '1.2.3');
    const runPromotion = await loadPromotion();
    await assert.rejects(() => runPromotion('1.2.3', { yes: true, catalogPath }, m));
    assert.equal(readFileSync(catalogPath, 'utf8'), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('corrupt catalog fails and leaves file unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'promo-'));
  const catalogPath = join(dir, 'marketplace.json');
  writeFileSync(catalogPath, '{ not json', 'utf8');
  const before = readFileSync(catalogPath, 'utf8');
  try {
    const m = makeMocks('1.2.3', '1.2.3');
    const runPromotion = await loadPromotion();
    await assert.rejects(() => runPromotion('1.2.3', { yes: true, catalogPath }, m));
    assert.equal(readFileSync(catalogPath, 'utf8'), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unrecognized catalog shape fails and leaves file unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'promo-'));
  const catalogPath = join(dir, 'marketplace.json');
  writeFileSync(catalogPath, JSON.stringify({ foo: 'bar' }), 'utf8');
  const before = readFileSync(catalogPath, 'utf8');
  try {
    const m = makeMocks('1.2.3', '1.2.3');
    const runPromotion = await loadPromotion();
    await assert.rejects(() => runPromotion('1.2.3', { yes: true, catalogPath }, m));
    assert.equal(readFileSync(catalogPath, 'utf8'), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('promotion preserves other entries and fields', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'promo-'));
  const catalogPath = seedCatalog(dir);
  const before = readFileSync(catalogPath, 'utf8');
  try {
    const m = makeMocks('1.2.3', '1.2.3');
    const runPromotion = await loadPromotion();
    await runPromotion('1.2.3', { yes: true, catalogPath }, m);
    const cat = JSON.parse(readFileSync(catalogPath, 'utf8'));
    // other entry preserved
    assert.ok(cat.plugins.some((p: any) => p.name === 'other'));
    const other = cat.plugins.find((p: any) => p.name === 'other');
    assert.equal(other.extra, 42);
    // top-level preserved
    assert.equal(cat.owner.name, 'existing');
    // unshit added
    assert.ok(cat.plugins.some((p: any) => p.name === 'unshit'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('retry after failure succeeds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'promo-'));
  const catalogPath = join(dir, 'marketplace.json');
  try {
    const runPromotion = await loadPromotion();
    const bad = makeMocks('1.2.3', '1.2.3', { npmView: async () => '' });
    await assert.rejects(() => runPromotion('1.2.3', { yes: true, catalogPath }, bad));
    const good = makeMocks('1.2.3', '1.2.3');
    const r = await runPromotion('1.2.3', { yes: true, catalogPath }, good);
    assert.equal(r.wrote, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('idempotent re-run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'promo-'));
  const catalogPath = join(dir, 'marketplace.json');
  try {
    const runPromotion = await loadPromotion();
    const m1 = makeMocks('1.2.3', '1.2.3');
    await runPromotion('1.2.3', { yes: true, catalogPath }, m1);
    const before = readFileSync(catalogPath, 'utf8');
    const m2 = makeMocks('1.2.3', '1.2.3');
    await runPromotion('1.2.3', { yes: true, catalogPath }, m2);
    const after = readFileSync(catalogPath, 'utf8');
    assert.equal(before, after);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unrecognized catalog url shape fails and leaves file unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'promo-'));
  const catalogPath = join(dir, 'marketplace.json');
  const badCatalog = {
    name: 'unshit',
    owner: { name: 'existing' },
    plugins: [
      { name: 'unshit', source: { source: 'archive', url: 'https://example.com/not-a-release.zip', sha256: 'a'.repeat(64) } },
    ],
  };
  writeFileSync(catalogPath, JSON.stringify(badCatalog, null, 2) + '\n', 'utf8');
  const before = readFileSync(catalogPath, 'utf8');
  try {
    const m = makeMocks('1.2.3', '1.2.3');
    const runPromotion = await loadPromotion();
    await assert.rejects(() => runPromotion('1.2.3', { yes: true, catalogPath }, m));
    assert.equal(readFileSync(catalogPath, 'utf8'), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid version rejected', async () => {
  const runPromotion = await loadPromotion();
  await assert.rejects(() => runPromotion('1.2.3-rc1', { yes: false }, {}));
});

test('cli entry guard runs with spaced path', async () => {
  const { execFileSync } = await import('node:child_process');
  const { cpSync } = await import('node:fs');
  const spacedDir = mkdtempSync(join(tmpdir(), 'spaced dir '));
  const scriptCopy = join(spacedDir, 'promote-plugin.mjs');
  cpSync(join(ROOT, 'scripts', 'promote-plugin.mjs'), scriptCopy);
  try {
    let code = 0;
    try {
      execFileSync(process.execPath, [scriptCopy, 'not-a-version', '--yes'], { stdio: 'pipe' });
    } catch (e: any) {
      code = e.status ?? 1;
    }
    assert.notEqual(code, 0);
  } finally {
    rmSync(spacedDir, { recursive: true, force: true });
  }
});
