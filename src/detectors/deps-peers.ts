import { readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/*
 * Peer-dependency credit for deps/unused-dependency.
 *
 * A package that is declared only so a used dependency's peer requirement is
 * met is not unused: removing it breaks the install (or the dependency at run
 * time). Peer data comes from installed package.json files under node_modules,
 * read without executing anything. With no node_modules there is no credit.
 *
 * - A required peer (not marked optional in peerDependenciesMeta) is credited.
 * - An optional peer is credited only with evidence of use: the dependency's
 *   entry file imports or requires it by name, or it is a CSS preprocessor
 *   (sass, sass-embedded, less, stylus) and the package has files written in
 *   that language.
 */

type Json = Record<string, unknown>;

/** Parsed manifests for one detector run; a longer-lived cache would go stale after an install. */
export type ManifestCache = Map<string, Json | null>;

function readManifest(path: string, manifestCache: ManifestCache): Json | null {
  if (manifestCache.has(path)) return manifestCache.get(path)!;
  let value: Json | null = null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed as Json;
  } catch { /* missing or unreadable */ }
  manifestCache.set(path, value);
  return value;
}

/** Finds `node_modules/<name>` from `fromDir` up to and including `rootDir`. */
function resolveInstalledPackage(name: string, fromDir: string, rootDir: string, cache: ManifestCache): { dir: string; pkg: Json } | null {
  const root = resolve(rootDir);
  let dir = resolve(fromDir);
  for (;;) {
    const candidate = join(dir, 'node_modules', name);
    const pkg = readManifest(join(candidate, 'package.json'), cache);
    if (pkg) return { dir: candidate, pkg };
    const rel = relative(root, dir);
    if (rel === '' || rel.startsWith('..')) return null;
    dir = dirname(dir);
  }
}

function objectField(pkg: Json, key: string): Json | undefined {
  const value = pkg[key];
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
}

function isOptionalPeer(pkg: Json, name: string): boolean {
  const meta = objectField(pkg, 'peerDependenciesMeta')?.[name];
  return Boolean(meta && typeof meta === 'object' && (meta as Json).optional === true);
}

function firstExportTarget(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstExportTarget(item);
      if (found) return found;
    }
    return undefined;
  }
  if (value && typeof value === 'object') {
    const obj = value as Json;
    for (const key of ['import', 'module', 'node', 'require', 'default']) {
      const found = firstExportTarget(obj[key]);
      if (found && !found.endsWith('.d.ts')) return found;
    }
  }
  return undefined;
}

function entryFiles(pkg: Json): string[] {
  const out: string[] = [];
  const exportsField = pkg.exports;
  const root = typeof exportsField === 'string' || Array.isArray(exportsField)
    ? exportsField
    : exportsField && typeof exportsField === 'object' && '.' in (exportsField as Json)
      ? (exportsField as Json)['.']
      : exportsField;
  const fromExports = firstExportTarget(root);
  if (fromExports) out.push(fromExports);
  for (const key of ['module', 'main']) {
    const value = pkg[key];
    if (typeof value === 'string') out.push(value);
  }
  if (out.length === 0) out.push('index.js');
  return [...new Set(out)];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const MAX_ENTRY_BYTES = 4 * 1024 * 1024;

/** True when an entry file of the installed package statically imports or requires `name`. */
function entryImports(dir: string, pkg: Json, name: string): boolean {
  const spec = `['"]${escapeRegExp(name)}(?:/[^'"]*)?['"]`;
  const re = new RegExp(`(?:\\bfrom\\s*${spec}|\\bimport\\s*${spec}|\\brequire\\s*\\(\\s*${spec}\\s*\\))`);
  for (const rel of entryFiles(pkg)) {
    const path = join(dir, rel);
    try {
      if (statSync(path).size > MAX_ENTRY_BYTES) continue;
      if (re.test(readFileSync(path, 'utf8'))) return true;
    } catch { /* missing entry */ }
  }
  return false;
}

/** Peers that a package needs only when the project has files in the matching language. */
const PREPROCESSOR_LANGS: Readonly<Record<string, readonly string[]>> = {
  sass: ['scss', 'sass'],
  'sass-embedded': ['scss', 'sass'],
  less: ['less'],
  stylus: ['styl', 'stylus'],
};

export interface PeerContext {
  rootDir: string;
  /** Absolute directory of the package.json that declares the dependencies. */
  pkgDirAbs: string;
  /** Relative paths and contents of the files owned by that package. */
  files: ReadonlyArray<{ relPath: string; content: string }>;
  manifestCache: ManifestCache;
}

function usesStyleLanguage(ctx: PeerContext, langs: readonly string[]): boolean {
  const ext = new RegExp(`\\.(?:${langs.join('|')})$`, 'i');
  const langAttr = new RegExp(`<style\\b[^>]*\\blang\\s*=\\s*["'](?:${langs.join('|')})["']`, 'i');
  return ctx.files.some((f) => ext.test(f.relPath) || (/\.(vue|svelte|astro)$/i.test(f.relPath) && langAttr.test(f.content)));
}

/** A style compiler is used by the files it compiles, which no import names. */
export function compilesOwnStyles(ctx: PeerContext, name: string): boolean {
  const langs = PREPROCESSOR_LANGS[name];
  return langs !== undefined && usesStyleLanguage(ctx, langs);
}

/**
 * Returns the names in `candidates` that some package in `providers` needs as
 * a peer (see the module comment for the rules).
 */
export function peerCredited(ctx: PeerContext, providers: Iterable<string>, candidates: ReadonlySet<string>): Set<string> {
  const credited = new Set<string>();
  if (candidates.size === 0) return credited;
  for (const provider of providers) {
    const installed = resolveInstalledPackage(provider, ctx.pkgDirAbs, ctx.rootDir, ctx.manifestCache);
    if (!installed) continue;
    const peers = objectField(installed.pkg, 'peerDependencies');
    if (!peers) continue;
    for (const name of Object.keys(peers)) {
      if (!candidates.has(name) || credited.has(name)) continue;
      if (!isOptionalPeer(installed.pkg, name)) {
        credited.add(name);
        continue;
      }
      const langs = PREPROCESSOR_LANGS[name];
      if (langs ? usesStyleLanguage(ctx, langs) : entryImports(installed.dir, installed.pkg, name)) credited.add(name);
    }
  }
  return credited;
}
