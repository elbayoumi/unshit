import ts from 'typescript';
import { join } from 'node:path';
import type { Detector, DetectorContext, FileEntry, Finding } from '../contracts.js';
import { createSourceFileForEntry } from '../walker.js';
import { isDeclarationFile, runtimeSiblingsOf } from '../core/declaration-file.js';
import { folderLoadedFiles } from '../core/dynamic-loaders.js';
import { buildImportGraph, createTsSpecResolver, jsdocImportSpecs, referencePathSpec } from '../core/import-graph.js';
import { COMPONENT_EXTS, MDX_EXTS } from '../core/import-graph/constants.js';
import { extractScriptBlocks } from '../core/import-graph/ts.js';
import { entryPointFileSet } from './dead-exports.js';
import { collectModuleSpecs, safeReadText } from './deps-shared.js';
import { collectPathLiteralRefTargets, resolveExactRef } from './path-literals.js';
import { collectIndirectRefTargets } from './unused-file-refs.js';
import { basenameOf, directoryOf as posixDirname } from '../core/project-paths.js';
import { standaloneFiles } from './standalone-files.js';

const TS_LIKE = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

const SCRIPT_TOKEN_SPLIT_RE = /[\s"'`]+/;

/**
 * Basename matcher for tooling configs that may carry path string literals,
 * e.g. `vitest.config.ts`. Dotfile rc configs are never walked, so plain
 * sources whose names merely contain `rc.` (`src.ts`, `torc.ts`) must not match.
 */
const CONFIG_BASENAME_RE = /\.config\./;

const scriptRefCache = new WeakMap<DetectorContext, Set<string>>();
const configRefCache = new WeakMap<DetectorContext, Set<string>>();

function packageScriptsOf(content: string): Record<string, unknown> | null {
  let pkg: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      pkg = parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  const scripts = pkg?.scripts;
  if (!scripts || typeof scripts !== 'object') return null;
  return scripts as Record<string, unknown>;
}

/**
 * esbuild named-entry-point token `name=path`: `name` is the output name,
 * `path` is an exact input path relative to the package. `name` must be
 * non-empty and not start with `-` (a `--flag=value` is never an entry point);
 * `path` must resolve exactly against scanned files. Returns `path`, or null.
 */
function esbuildNamedEntryPath(token: string): string | null {
  const eq = token.indexOf('=');
  if (eq <= 0 || eq === token.length - 1) return null; // no `=`, empty name, or empty path
  const name = token.slice(0, eq);
  if (name.startsWith('-')) return null; // `--flag=value`, not a named entry point
  return token.slice(eq + 1);
}

/** Every scanned-file path a single package's script values point at. */
function scriptTargetsFor(dir: string, scripts: Record<string, unknown>, fileSet: Set<string>): Set<string> {
  const found = new Set<string>();
  for (const value of Object.values(scripts)) {
    if (typeof value !== 'string') continue;
    for (const token of value.split(SCRIPT_TOKEN_SPLIT_RE)) {
      const target = resolveExactRef(dir, token, fileSet);
      if (target) found.add(target);
      // esbuild named entry points `name=path`: resolve `path` exactly; `name` itself is irrelevant.
      const namedPath = esbuildNamedEntryPath(token);
      if (namedPath !== null) {
        const namedTarget = resolveExactRef(dir, namedPath, fileSet);
        if (namedTarget) found.add(namedTarget);
      }
    }
  }
  return found;
}

function collectScriptRefTargets(ctx: DetectorContext): Set<string> {
  const cached = scriptRefCache.get(ctx);
  if (cached) return cached;
  const used = new Set<string>();
  const fileSet = new Set(ctx.files.map((f) => f.relPath));
  const sources = new Map<string, string>();
  for (const rel of ctx.manifests ?? []) sources.set(rel, safeReadText(join(ctx.rootDir, rel)));
  for (const file of ctx.files) {
    if (!/(^|\/)package\.json$/.test(file.relPath)) continue;
    sources.set(file.relPath, file.content);
  }
  for (const [rel, content] of sources) {
    const scripts = packageScriptsOf(content);
    if (!scripts) continue;
    for (const target of scriptTargetsFor(posixDirname(rel), scripts, fileSet)) used.add(target);
  }
  scriptRefCache.set(ctx, used);
  return used;
}

function collectConfigRefTargets(ctx: DetectorContext): Set<string> {
  const cached = configRefCache.get(ctx);
  if (cached) return cached;
  const used = new Set<string>();
  const fileSet = new Set(ctx.files.map((f) => f.relPath));
  const stringLiteralRe = /["'`]([^"'`\n]*)["'`]/g;
  for (const file of ctx.files) {
    if (!CONFIG_BASENAME_RE.test(basenameOf(file.relPath))) continue;
    const dir = posixDirname(file.relPath);
    for (const m of file.content.matchAll(stringLiteralRe)) {
      const target = resolveExactRef(dir, m[1] ?? '', fileSet);
      if (target) used.add(target);
    }
  }
  configRefCache.set(ctx, used);
  return used;
}

function sourceFilesOf(file: FileEntry): ts.SourceFile[] {
  if (file.sourceFile) return [file.sourceFile];
  if (COMPONENT_EXTS.has(file.ext) || MDX_EXTS.has(file.ext)) {
    const blocks = extractScriptBlocks(file).map((b) => b.sourceFile);
    if (blocks.length > 0) return blocks;
  }
  const created = createSourceFileForEntry(file);
  return created ? [created] : [];
}

/** Resolved targets of `import()` calls and `import('./x').T` types, reusing the memoized spec collection. */
function dynamicImportTargets(ctx: DetectorContext): Set<string> {
  const resolve = createTsSpecResolver(ctx);
  const targets = new Set<string>();
  for (const file of [...ctx.files, ...(ctx.usageSources ?? [])]) {
    if (file.sourceFile) {
      for (const spec of collectModuleSpecs(file)) {
        if (!spec.kind) continue;
        const res = resolve(spec.text, file);
        if (res.internal && res.target) targets.add(res.target);
      }
      continue;
    }
    const sfs = sourceFilesOf(file);
    const entries: FileEntry[] = sfs.length > 0 ? sfs.map((sf) => ({ ...file, sourceFile: sf })) : [file];
    for (const entry of entries) {
      for (const spec of collectModuleSpecs(entry)) {
        if (!spec.kind) continue;
        const res = resolve(spec.text, file);
        if (res.internal && res.target) targets.add(res.target);
      }
    }
  }
  return targets;
}

function isAllTypeOnlyImport(clause: ts.ImportClause | undefined): boolean {
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const namedBindings = clause.namedBindings;
  if (!namedBindings || !ts.isNamedImports(namedBindings) || clause.name) return false;
  return namedBindings.elements.length > 0 && namedBindings.elements.every((el) => el.isTypeOnly);
}

function isAllTypeOnlyExport(stmt: ts.ExportDeclaration): boolean {
  if (stmt.isTypeOnly) return true;
  const clause = stmt.exportClause;
  if (!clause || !ts.isNamedExports(clause)) return false;
  return clause.elements.length > 0 && clause.elements.every((el) => el.isTypeOnly);
}

/**
 * Resolved targets of type-only imports/exports. The runtime import graph
 * intentionally skips them, but a file referenced only by `import type` is
 * still used and must not be reported as unused.
 */
function typeOnlyImportTargets(ctx: DetectorContext): Set<string> {
  const resolve = createTsSpecResolver(ctx);
  const targets = new Set<string>();
  const add = (spec: string, file: FileEntry): void => {
    const res = resolve(spec, file);
    if (res.internal && res.target) targets.add(res.target);
  };
  for (const file of [...ctx.files, ...(ctx.usageSources ?? [])]) {
    for (const sf of sourceFilesOf(file)) {
      for (const ref of sf.referencedFiles) add(referencePathSpec(ref.fileName), file);
      for (const spec of jsdocImportSpecs(sf)) add(spec, file);
      for (const stmt of sf.statements) {
        if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
          if (isAllTypeOnlyImport(stmt.importClause)) add(stmt.moduleSpecifier.text, file);
        } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
          if (isAllTypeOnlyExport(stmt)) add(stmt.moduleSpecifier.text, file);
        } else if (ts.isImportEqualsDeclaration(stmt) && ts.isExternalModuleReference(stmt.moduleReference)
          && ts.isStringLiteral(stmt.moduleReference.expression)) {
          add(stmt.moduleReference.expression.text, file); // `import type x = require()` has no graph edge
        }
      }
    }
  }
  return targets;
}

/**
 * Flags source files that no other scanned file imports (static, dynamic,
 * `require`, export-from or side-effect imports), that no scanned package.json
 * script or tooling config string literal points at, that no explicit relative
 * code-path literal passed to a call in a scanned JS/TS file resolves to, that
 * no folder loader (`readdir` plus computed `require`/`import()`) picks up, that
 * neither start with a shebang nor sit in a package's `public/` folder, and that
 * are not entry points.
 */
export const unusedFileDetector: Detector = {
  id: 'ts/unused-file',
  category: 'dead-code',
  tier: 'structural',
  severity: 'warn',
  scope: 'project',
  description: 'Flags source files that no other scanned file imports and that are not entry points.',
  detect(ctx: DetectorContext): Finding[] {
    const graph = buildImportGraph(ctx);
    const entries = entryPointFileSet(ctx, ctx.files);
    const dynamic = dynamicImportTargets(ctx);
    const typeOnly = typeOnlyImportTargets(ctx);
    const fileSet = new Set(ctx.files.map((f) => f.relPath));
    for (const targets of [dynamic, typeOnly]) {
      for (const target of [...targets]) {
        for (const sibling of runtimeSiblingsOf(target, fileSet)) targets.add(sibling);
      }
    }
    const scriptRefs = collectScriptRefTargets(ctx);
    const configRefs = collectConfigRefTargets(ctx);
    const pathLitRefs = collectPathLiteralRefTargets(ctx);
    const isReferenced = (rel: string): boolean => entries.has(rel)
      || graph.incomingOf(rel).length > 0 || dynamic.has(rel) || typeOnly.has(rel)
      || scriptRefs.has(rel) || configRefs.has(rel) || pathLitRefs.has(rel);
    const indirect = collectIndirectRefTargets(ctx, isReferenced);
    const folderLoaded = folderLoadedFiles(ctx.files);
    const standalone = standaloneFiles(ctx);
    const findings: Finding[] = [];
    for (const file of ctx.files) {
      if (!TS_LIKE.has(file.ext) || isDeclarationFile(file.relPath)) continue;
      if (isReferenced(file.relPath) || indirect.has(file.relPath)
        || folderLoaded.has(file.relPath) || standalone.has(file.relPath)) continue;
      findings.push({
        ruleId: this.id,
        category: 'dead-code',
        tier: 'structural',
        severity: 'warn',
        fixability: 'ai',
        confidence: 0.8,
        file: file.relPath,
        span: { line: 1, column: 1 },
        message: 'File is never imported by any other scanned file.',
        evidence: 'no incoming imports',
      });
    }
    findings.sort((a, b) => a.file.localeCompare(b.file));
    return findings;
  },
};
