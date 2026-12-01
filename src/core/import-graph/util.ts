import path from 'node:path';
import ts from 'typescript';
import { JS_EXTS, DOCUSAURUS_CONFIG_NAMES } from './constants.js';

export function normalizeRel(p: string): string {
  return p.replaceAll('\\', '/');
}

export function toRel(rootDir: string, absPath: string): string | null {
  const rel = path.relative(rootDir, absPath).replaceAll('\\', '/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel;
}

/** Finds the nearest Docusaurus site root directory (relative to `rootDir`, `''` for root) or `null`. */
export function findNearestDocusaurusSiteDir(
  startDir: string,
  rootDir: string,
  fileSet: Set<string>,
  manifestSet: Set<string>,
  cache: Map<string, string | null>,
): string | null {
  const boundary = path.resolve(rootDir);
  const startAbs = path.resolve(startDir);
  const cacheKey = `${boundary}\u0000${startAbs}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey)!;

  let current = startAbs;
  let found: string | null = null;
  for (;;) {
    const relDir = toRel(boundary, current);
    if (relDir !== null) {
      for (const name of DOCUSAURUS_CONFIG_NAMES) {
        const relCandidate = relDir ? `${relDir}/${name}` : name;
        if (fileSet.has(relCandidate) || manifestSet.has(relCandidate) || ts.sys.fileExists(path.join(current, name))) {
          found = relDir;
          break;
        }
      }
      if (found !== null) break;
    }
    if (current === boundary) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  cache.set(cacheKey, found);
  return found;
}

/** Finds the nearest config file at or above `startDir`, stopping at `rootDir`. */
export function findNearestConfigFile(startDir: string, rootDir: string, filename: string): string | null {
  let current = path.resolve(startDir);
  const boundary = path.resolve(rootDir);
  for (;;) {
    const candidate = path.join(current, filename);
    if (ts.sys.fileExists(candidate)) return candidate;
    if (current === boundary) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/** TypeScript source files that NodeNext resolves from an explicit ESM/CJS JS specifier. */
const JS_TO_TS_SOURCES: Record<string, readonly string[]> = {
  '.mjs': ['.mts', '.d.mts'],
  '.cjs': ['.cts', '.d.cts'],
};

export function resolveFromBase(
  baseRel: string,
  target: string,
  fileSet: Set<string>,
  suffixes: string[],
): string | null {
  const cand = normalizeRel(path.posix.normalize(path.posix.join(baseRel, target)));
  for (const suffix of suffixes) {
    const candidate = cand + suffix;
    if (fileSet.has(candidate)) return candidate;
  }
  const ext = path.posix.extname(cand);
  if (JS_EXTS.has(ext)) {
    const stem = cand.slice(0, -ext.length);
    const sourceExts = JS_TO_TS_SOURCES[ext];
    if (sourceExts) {
      for (const sourceExt of sourceExts) {
        const candidate = stem + sourceExt;
        if (fileSet.has(candidate)) return candidate;
      }
      return null;
    }
    for (const suffix of suffixes) {
      const candidate = stem + suffix;
      if (fileSet.has(candidate)) return candidate;
    }
  }
  return null;
}

/** `/// <reference path="x.ts">` is relative to the referencing file, with or without `./`. */
export function referencePathSpec(path: string): string {
  return path.startsWith('.') || path.startsWith('/') ? path : `./${path}`;
}

/** Modules a JavaScript file names only in JSDoc (`import('./x')`, `@import`), which `checkJs` resolves. */
export function jsdocImportSpecs(sf: ts.SourceFile): string[] {
  if (!/\.[cm]?jsx?$/.test(sf.fileName)) return [];
  const specs: string[] = [];
  for (const [comment] of sf.text.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
    for (const match of comment.matchAll(/(?:\bimport\(\s*|@import\b[^'"@]*?\bfrom\s*)['"]([^'"\n]+)['"]/g)) specs.push(match[1]!);
  }
  return specs;
}
