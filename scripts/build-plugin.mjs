#!/usr/bin/env node
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { join, relative, resolve, sep } from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = resolve(import.meta.dirname, '..');

function parseArgs(argv) {
  const out = { outDir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out-dir' || a === '--output-dir' || a === '--outdir') {
      out.outDir = argv[++i];
    } else if (a.startsWith('--out-dir=')) {
      out.outDir = a.slice('--out-dir='.length);
    } else if (a.startsWith('--output-dir=')) {
      out.outDir = a.slice('--output-dir='.length);
    }
  }
  return out;
}

function fail(message) {
  console.error(`build-plugin: ${message}`);
  process.exit(1);
}

const args = parseArgs(process.argv.slice(2));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`invalid version ${version}`);

const outDir = resolve(args.outDir ?? join(ROOT, 'dist'));
mkdirSync(outDir, { recursive: true });

// Clean staging directory.
const stage = join(outDir, '.plugin-stage');
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

// Compile CLI into staging dist/src using the build tsconfig (never reuse dist/).
const tsconfigBuild = join(ROOT, 'tsconfig.build.json');
const stageDistSrc = join(stage, 'dist', 'src');
mkdirSync(stageDistSrc, { recursive: true });
const tscBin = require.resolve('typescript/bin/tsc', { paths: [ROOT] });
execFileSync(process.execPath, [tscBin, '-p', tsconfigBuild, '--outDir', stageDistSrc], {
  cwd: ROOT,
  stdio: 'inherit',
});

// Copy bin/, package.json, LICENSE, NOTICE.
cpSync(join(ROOT, 'bin'), join(stage, 'bin'), { recursive: true });
writeFileSync(join(stage, 'package.json'), readFileSync(join(ROOT, 'package.json')));
if (existsSync(join(ROOT, 'LICENSE'))) cpSync(join(ROOT, 'LICENSE'), join(stage, 'LICENSE'));
if (existsSync(join(ROOT, 'NOTICE'))) cpSync(join(ROOT, 'NOTICE'), join(stage, 'NOTICE'));

// Copy plugin sources into stage root.
const pluginSrc = join(ROOT, 'plugin');
copyDir(pluginSrc, stage);

// Resolve installed typescript (real dir behind pnpm symlink) and verify lock version.
const tsPkgPath = require.resolve('typescript/package.json', { paths: [ROOT] });
const tsRealDir = resolve(tsPkgPath, '..');
// Resolve symlinks to real path.
const tsReal = realpathSync(tsRealDir);
const tsPkg = JSON.parse(readFileSync(join(tsReal, 'package.json'), 'utf8'));
const lockText = readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8');
const lockMatch = lockText.match(/typescript:\s*\n\s*specifier:[^\n]*\n\s*version:\s*([^\s]+)/);
const lockVersion = lockMatch ? lockMatch[1] : null;
if (!lockVersion) fail('could not resolve typescript version from pnpm-lock.yaml');
if (tsPkg.version !== lockVersion) {
  fail(`typescript version mismatch: installed ${tsPkg.version}, lock ${lockVersion}`);
}
mkdirSync(join(stage, 'node_modules', 'typescript'), { recursive: true });
cpSync(tsReal, join(stage, 'node_modules', 'typescript'), { recursive: true });

// Inject version into staged plugin.json.
const pluginJsonPath = join(stage, '.claude-plugin', 'plugin.json');
const pluginJson = JSON.parse(readFileSync(pluginJsonPath, 'utf8'));
pluginJson.version = version;
writeFileSync(pluginJsonPath, `${JSON.stringify(pluginJson, null, 2)}\n`);

// Prepare unpacked output directory.
const unpacked = join(outDir, 'plugin');
rmSync(unpacked, { recursive: true, force: true });
mkdirSync(unpacked, { recursive: true });
cpSync(stage, unpacked, { recursive: true });

// Build deterministic zip from unpacked directory.
const zipName = `unshit-plugin-${version}.zip`;
const zipPath = join(outDir, zipName);
const entries = collectFiles(unpacked);
entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

const localParts = [];
const centralParts = [];
let offset = 0;
for (const entry of entries) {
  const data = readFileSync(entry.abs);
  const crc = crc32(data);
  const deflated = deflateRawSync(data, { level: 9 });
  const nameBuf = Buffer.from(entry.rel, 'utf8');
  const now = dosDateTime(1980, 1, 1, 0, 0, 0);
  // Local header
  const local = Buffer.alloc(30 + nameBuf.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // version needed
  local.writeUInt16LE(0, 6); // flags
  local.writeUInt16LE(8, 8); // method deflate
  local.writeUInt16LE(now.time, 10);
  local.writeUInt16LE(now.date, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(deflated.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28); // extra len
  nameBuf.copy(local, 30);
  localParts.push(local);
  localParts.push(deflated);

  // Central header
  const central = Buffer.alloc(46 + nameBuf.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(0x0314, 4); // version made by (Unix)
  central.writeUInt16LE(20, 6); // version needed
  central.writeUInt16LE(0, 8); // flags
  central.writeUInt16LE(8, 10); // method
  central.writeUInt16LE(now.time, 12);
  central.writeUInt16LE(now.date, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(deflated.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt16LE(0, 30); // extra
  central.writeUInt16LE(0, 32); // comment
  central.writeUInt16LE(0, 34); // disk start
  central.writeUInt16LE(0, 36); // internal attrs
  central.writeUInt32LE((0o100644 * 0x10000) >>> 0, 38); // external attrs
  central.writeUInt32LE(offset, 42);
  nameBuf.copy(central, 46);
  centralParts.push(central);

  offset += local.length + deflated.length;
}

const centralDir = Buffer.concat(centralParts);
const localBlob = Buffer.concat(localParts);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(0, 4);
eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(entries.length, 8);
eocd.writeUInt16LE(entries.length, 10);
eocd.writeUInt32LE(centralDir.length, 12);
eocd.writeUInt32LE(localBlob.length, 16);
eocd.writeUInt16LE(0, 20);

const zipBuffer = Buffer.concat([localBlob, centralDir, eocd]);
writeFileSync(zipPath, zipBuffer);

// sha256
const hash = createHash('sha256').update(zipBuffer).digest('hex');
writeFileSync(join(outDir, `${zipName}.sha256`), `${hash}  ${zipName}\n`);

// Clean staging
rmSync(stage, { recursive: true, force: true });

console.log(`Built plugin ${version}`);
console.log(`  unpacked: ${unpacked}`);
console.log(`  zip:      ${zipPath}`);
console.log(`  sha256:   ${hash}`);

function copyDir(src, dest) {
  for (const name of readdirSync(src)) {
    const s = join(src, name);
    const d = join(dest, name);
    const st = lstatSync(s);
    if (st.isSymbolicLink()) {
      // Skip symlinks entirely.
      continue;
    }
    if (st.isDirectory()) {
      mkdirSync(d, { recursive: true });
      copyDir(s, d);
    } else if (st.isFile()) {
      cpSync(s, d);
    }
  }
}

function collectFiles(root) {
  const out = [];
  function walk(dir) {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(abs);
      else if (st.isFile()) {
        const rel = relative(root, abs).split(sep).join('/');
        out.push({ abs, rel });
      }
    }
  }
  walk(root);
  return out;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k++) {
      if (crc & 1) crc = 0xedb88320 ^ (crc >>> 1);
      else crc = crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(y, m, d, hh, mm, ss) {
  const time = ((hh & 0x1f) << 11) | ((mm & 0x3f) << 5) | ((Math.floor(ss / 2)) & 0x1f);
  const date = (((y - 1980) & 0x7f) << 9) | ((m & 0x0f) << 5) | (d & 0x1f);
  return { time, date };
}
