#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = resolve(import.meta.dirname, '..');
const CATALOG_REL = '.claude-plugin/marketplace.json';
const DEFAULT_CATALOG_PATH = join(ROOT, CATALOG_REL);
const REPO = 'elbayoumi/unshit';
const PKG_NAME = 'unshit';

function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) return null;
  return m.slice(1).map(Number);
}

function cmpVersion(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function fail(message) {
  throw new Error(message);
}

function readCatalog(catalogPath) {
  if (!existsSync(catalogPath)) return null;
  let raw;
  try {
    raw = readFileSync(catalogPath, 'utf8');
  } catch (err) {
    throw new Error(`cannot read catalog: ${err instanceof Error ? err.message : String(err)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`catalog is corrupt: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('catalog has unrecognized shape');
  }
  if (!Array.isArray(parsed.plugins)) {
    throw new Error('catalog has unrecognized shape');
  }
  return { raw, parsed };
}

function currentCatalogVersion(catalog) {
  if (!catalog) return null;
  const entry = catalog.parsed.plugins.find((p) => p && typeof p === 'object' && p.name === PKG_NAME);
  if (!entry) return null;
  if (!entry.source || typeof entry.source !== 'object' || typeof entry.source.url !== 'string') {
    throw new Error('catalog entry has unrecognized shape');
  }
  const m = entry.source.url.match(/\/releases\/download\/v(\d+\.\d+\.\d+)\/unshit-plugin-(\d+\.\d+\.\d+)\.zip$/);
  if (!m || m[1] !== m[2]) {
    throw new Error('catalog entry has unrecognized shape');
  }
  return m[1];
}

function releaseAssetNames(version) {
  return {
    zip: `unshit-plugin-${version}.zip`,
    sha256: `unshit-plugin-${version}.zip.sha256`,
  };
}

function findAsset(assets, name) {
  if (!Array.isArray(assets)) return null;
  for (const a of assets) {
    if (!a) continue;
    if (typeof a === 'string') {
      if (a === name) return { name: a };
    } else if (a.name === name || a.filename === name) {
      return a;
    }
  }
  return null;
}

function assetDigest(asset) {
  if (!asset) return null;
  const d = asset.digest ?? asset.sha256;
  if (typeof d === 'string') {
    const m = d.match(/([0-9a-fA-F]{64})/);
    return m ? m[1].toLowerCase() : null;
  }
  return null;
}

async function defaultNpmView(name, version) {
  try {
    return execFileSync('npm', ['view', `${name}@${version}`, 'version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    const msg = err && err.stderr ? String(err.stderr) : String(err);
    if (msg.includes('E404') || msg.includes('not found') || msg.includes('E404')) return '';
    throw err;
  }
}

async function defaultGhReleaseView(tag) {
  const out = execFileSync('gh', ['release', 'view', tag, '--json', 'tagName,isDraft,isPrerelease,assets'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(out);
}

async function defaultDownloadAsset(tag, name) {
  const url = `https://github.com/${REPO}/releases/download/${tag}/${name}`;
  if (typeof fetch === 'function') {
    const res = await fetch(url);
    if (!res || !res.ok) throw new Error(`failed to download ${name}: ${res ? res.status : 'no response'}`);
    const ab = await res.arrayBuffer();
    return Buffer.from(ab);
  }
  const { mkdtempSync } = await import('node:fs');
  const { rmSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'unshit-promote-'));
  try {
    execFileSync('gh', ['release', 'download', tag, '-n', name, '-D', dir], { stdio: 'inherit' });
    return readFileSync(join(dir, name));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function parseSha256Asset(text) {
  const m = text.match(/([0-9a-fA-F]{64})/);
  return m ? m[1].toLowerCase() : null;
}

async function readPluginJsonFromZip(buf) {
  const { inflateRawSync } = await import('node:zlib');
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('invalid zip: EOCD not found');
  const entryCount = buf.readUInt16LE(eocdOffset + 8);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  let pos = cdOffset;
  const entries = [];
  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('invalid central directory');
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.slice(pos + 46, pos + 46 + nameLen).toString('utf8');
    entries.push({ name, method, compSize, localOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  const target = entries.find((e) => e.name === '.claude-plugin/plugin.json' || e.name.endsWith('.claude-plugin/plugin.json'));
  if (!target) throw new Error('plugin.json not found in zip');
  const lp = target.localOffset;
  if (buf.readUInt32LE(lp) !== 0x04034b50) throw new Error('invalid local header');
  const nameLen = buf.readUInt16LE(lp + 26);
  const extraLen = buf.readUInt16LE(lp + 28);
  const dataOffset = lp + 30 + nameLen + extraLen;
  const compData = buf.slice(dataOffset, dataOffset + target.compSize);
  let raw;
  if (target.method === 0) {
    raw = compData;
  } else if (target.method === 8) {
    raw = inflateRawSync(compData);
  } else {
    throw new Error(`unsupported compression method ${target.method}`);
  }
  return JSON.parse(raw.toString('utf8'));
}

async function runPromotion(version, options = {}, deps = {}) {
  const opts = options || {};
  const d = deps || {};
  const yes = opts.yes === true;
  const catalogPath = opts.catalogPath || DEFAULT_CATALOG_PATH;

  const npmView = typeof d.npmView === 'function' ? d.npmView : defaultNpmView;
  const ghReleaseView = typeof d.ghReleaseView === 'function' ? d.ghReleaseView : defaultGhReleaseView;
  const downloadAsset = typeof d.downloadAsset === 'function' ? d.downloadAsset : defaultDownloadAsset;

  if (typeof version !== 'string' || !parseVersion(version)) {
    fail('version must be plain X.Y.Z');
  }

  const names = releaseAssetNames(version);
  const tag = `v${version}`;

  // npm check
  const npmRes = await npmView(PKG_NAME, version);
  if (String(npmRes).trim() !== version) {
    fail(`npm does not show ${PKG_NAME}@${version}`);
  }

  // gh release
  const release = await ghReleaseView(tag);
  if (!release || typeof release !== 'object') fail(`GitHub Release ${tag} not found`);
  if (release.isDraft === true || release.draft === true) fail(`GitHub Release ${tag} is a draft`);
  if (release.isPrerelease === true || release.prerelease === true) fail(`GitHub Release ${tag} is a prerelease`);

  const assets = release.assets ?? [];
  const zipAsset = findAsset(assets, names.zip);
  const shaAsset = findAsset(assets, names.sha256);
  if (!zipAsset) fail(`missing asset ${names.zip}`);
  if (!shaAsset) fail(`missing asset ${names.sha256}`);

  // download
  const zipBuf = await downloadAsset(tag, names.zip);
  const shaBuf = await downloadAsset(tag, names.sha256);
  const zipHash = sha256Buffer(zipBuf);
  const shaAssetHash = parseSha256Asset(shaBuf.toString('utf8'));
  if (!shaAssetHash) fail('could not parse sha256 asset');
  if (shaAssetHash !== zipHash) fail('zip sha256 does not match .sha256 asset');

  const ghDigest = assetDigest(zipAsset);
  if (ghDigest && ghDigest !== zipHash) fail('zip sha256 does not match GitHub asset digest');

  // plugin.json
  const pluginJson = await readPluginJsonFromZip(zipBuf);
  if (!pluginJson || pluginJson.name !== PKG_NAME) fail('plugin.json name is not unshit');
  if (pluginJson.version !== version) fail(`plugin.json version is ${pluginJson.version}, expected ${version}`);

  // catalog
  const catalog = readCatalog(catalogPath);
  const current = currentCatalogVersion(catalog);
  if (current && cmpVersion(current, version) > 0) {
    fail(`catalog already promotes newer version ${current}`);
  }

  const url = `https://github.com/${REPO}/releases/download/${tag}/${names.zip}`;

  let nextCatalog;
  if (catalog) {
    nextCatalog = JSON.parse(JSON.stringify(catalog.parsed));
  } else {
    nextCatalog = {
      name: PKG_NAME,
      owner: { name: 'Mohamed Ashraf (Crewloom)' },
      plugins: [],
    };
  }
  if (!Array.isArray(nextCatalog.plugins)) {
    throw new Error('catalog has unrecognized shape');
  }

  const idx = nextCatalog.plugins.findIndex((p) => p && typeof p === 'object' && p.name === PKG_NAME);
  const existing = idx >= 0 ? nextCatalog.plugins[idx] : null;
  const newEntry = existing
    ? {
        ...existing,
        name: PKG_NAME,
        source: {
          ...(existing.source && typeof existing.source === 'object' ? existing.source : {}),
          source: 'archive',
          url,
          sha256: zipHash,
        },
      }
    : {
        name: PKG_NAME,
        source: {
          source: 'archive',
          url,
          sha256: zipHash,
        },
      };
  if (idx >= 0) nextCatalog.plugins[idx] = newEntry;
  else nextCatalog.plugins.push(newEntry);

  if (!yes) {
    console.log(`Dry run: ${PKG_NAME} ${version} promotion checks passed.`);
    return { ok: true, wrote: false, version };
  }

  const dir = join(catalogPath, '..');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpFile = join(dir, `.marketplace.json.tmp-${process.pid}`);
  writeFileSync(tmpFile, `${JSON.stringify(nextCatalog, null, 2)}\n`, 'utf8');
  renameSync(tmpFile, catalogPath);

  console.log(`Promoted ${PKG_NAME} ${version} to ${catalogPath}.`);
  return { ok: true, wrote: true, version };
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const args = argv.filter((a) => a !== '--');
  const yes = args.includes('--yes');
  const version = args.find((a) => !a.startsWith('-'));
  // catalogPath from --catalog? support optional
  let catalogPath;
  const ci = args.indexOf('--catalog');
  if (ci >= 0) catalogPath = args[ci + 1];
  if (!version) {
    console.error('Usage: promote-plugin.mjs <X.Y.Z> [--yes]');
    process.exit(2);
  }
  const opts = { yes };
  if (catalogPath) opts.catalogPath = catalogPath;
  try {
    await runPromotion(version, opts, deps);
  } catch (err) {
    console.error(`promote-plugin: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

export { runPromotion };
export default runPromotion;

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main();
}
