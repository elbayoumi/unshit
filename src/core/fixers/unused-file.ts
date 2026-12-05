import { builtinModules } from 'node:module';
import { gitReadOnly } from '../git-readonly.js';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import ts from 'typescript';
import type { DetectorContext, FileEntry, Finding } from '../../contracts.js';
import { entryPointFileSet } from '../../detectors/dead-exports.js';
import { standaloneFiles } from '../../detectors/standalone-files.js';
import { buildImportGraph, createTsSpecResolver, jsdocImportSpecs, referencePathSpec } from '../import-graph.js';
import { runtimeSiblingsOf } from '../declaration-file.js';
import { folderLoadedFiles } from '../dynamic-loaders.js';
import { LINKED_REASON, symlinkedFiles } from './export-guards.js';
import { TS_SUFFIXES } from '../import-graph/constants.js';
import type { ScanResult } from '../scanner.js';
import { sourceFilesOf } from '../source-files.js';

const RULE = 'ts/unused-file';

export function isUnusedFileRule(ruleId: string): boolean {
  return ruleId === RULE;
}

export interface UnusedFileDeletion {
  relPath: string;
  absPath: string;
  content: string;
  ruleId: string;
  line: number;
}

interface UnusedFileSkip {
  file: string;
  ruleId: string;
  line: number;
  reason: string;
}

interface UnusedFilePlan {
  deletions: UnusedFileDeletion[];
  skipped: UnusedFileSkip[];
}

/** Paths a fixer must never delete, even if a stale finding says otherwise. */
const PROTECTED_PATH_RE = /(?:^|\/)(?:__tests__|__mocks__|tests?|e2e|cypress|playwright|bin|scripts)\/|(?:^|\/)(?:bench|benches|benchmarks?|type-tests?|test-d)\/|\.(?:test|spec|d|bench|benchmark|test-d|spec-d)\.[cm]?[jt]sx?$|(?:^|\/)[\w.-]+\.(?:config|rc)\.[cm]?[jt]sx?$|(?:^|\/)vitest\.workspace\.[cm]?[jt]s$|^docs\/|^benchmarks?\/|^examples?\/|^fixtures?\/|^__fixtures__\//i;

function posixDirname(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? '' : relPath.slice(0, idx);
}

function posixJoin(dir: string, spec: string): string {
  const parts = [...(dir ? dir.split('/') : []), ...spec.split('/')];
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/** Targets of static imports, re-exports, require, side-effect imports and dynamic import(). */
/**
 * Every file an extensionless specifier that resolved to `target` could also
 * mean (`x.js`, `x.tsx`, `x/index.*`). Bundlers order extensions differently,
 * so none of them is known to be the unused one.
 */
function sameSpecifierFiles(spec: string, target: string, fileSet: ReadonlySet<string>): string[] {
  let stem = target.replace(/\.[^./]+$/, '');
  const explicit = TS_SUFFIXES.find((suffix) => suffix.startsWith('.') && spec.endsWith(suffix));
  // `./x.js` resolves to `x.ts`, but Node and some bundlers load the `x.js` it names.
  if (explicit) return fileSet.has(stem + explicit) ? [stem + explicit] : [];
  if (stem.endsWith('/index') && !/(^|\/)index$/.test(spec)) stem = stem.slice(0, -'/index'.length);
  return TS_SUFFIXES.map((suffix) => stem + suffix).filter((path) => fileSet.has(path));
}

const EXPORTS_RE = /^\s*export\b|\bmodule\.exports\b|\bexports(?:\.\w+|\[[^\]]*\])\s*=/m;
const SPECIFIER_RE = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g;
/**
 * Signs a file was written to be launched by hand even when it also exports: a main-module
 * guard, `import.meta.main`, or an explicit exit code.
 */
const ENTRY_GUARD_RE = /\brequire\.main\s*===\s*module\b|\bimport\.meta\.main\b|\bimport\.meta\.(?:url|filename)\s*===|\bprocess\.exit(?:Code)?\b|\bprocess\.stdin\b/;
const BUILTINS: ReadonlySet<string> = new Set(builtinModules);

/**
 * A file that exports nothing and has a shebang, reads its arguments or uses a
 * Node built-in is something a person can run by path (`node tools/reset.js`),
 * which leaves no trace in the project.
 */
function looksRunDirectly(content: string): boolean {
  if (ENTRY_GUARD_RE.test(content)) return true;
  if (EXPORTS_RE.test(content)) return false;
  if (content.startsWith('#!') || /\bprocess\.argv\b/.test(content)) return true;
  return [...content.matchAll(SPECIFIER_RE)].some((m) => m[1]!.startsWith('node:') || BUILTINS.has(m[1]!));
}

function referencedFiles(scan: ScanResult): Set<string> {
  const ctx: DetectorContext = {
    rootDir: scan.rootDir,
    config: scan.config,
    files: scan.files,
    manifests: scan.manifests,
    usageSources: scan.usageSources,
  };
  const refs = new Set<string>();
  const graph = buildImportGraph(ctx);
  for (const file of scan.files) {
    for (const source of graph.incomingOf(file.relPath)) refs.add(file.relPath);
  }

  const resolve = createTsSpecResolver(ctx);
  const consider = (spec: string, from: FileEntry): void => {
    const res = resolve(spec, from);
    if (!res.internal || !res.target) return;
    refs.add(res.target);
    for (const other of sameSpecifierFiles(spec, res.target, fileSet)) refs.add(other);
  };
  const fileSet = new Set(scan.files.map((f) => f.relPath));
  const visit = (file: FileEntry, node: ts.Node): void => {
    if (ts.isSourceFile(node)) {
      for (const ref of node.referencedFiles) consider(referencePathSpec(ref.fileName), file);
      for (const spec of jsdocImportSpecs(node)) consider(spec, file);
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteral(node.argument.literal)) {
      consider(node.argument.literal.text, file);
    } else if (ts.isExternalModuleReference(node) && ts.isStringLiteral(node.expression)) {
      consider(node.expression.text, file);
    } else if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier
      && ts.isStringLiteral(node.moduleSpecifier)) {
      consider(node.moduleSpecifier.text, file);
    } else if (ts.isCallExpression(node)) {
      const arg = node.arguments[0];
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if ((isImport || isRequire) && arg && ts.isStringLiteralLike(arg)) consider(arg.text, file);
    }
    ts.forEachChild(node, (child) => visit(file, child));
  };
  const fallback = (spec: string, from: FileEntry): void => {
    if (!spec.startsWith('.')) return;
    const base = posixJoin(posixDirname(from.relPath), spec);
    for (const suffix of TS_SUFFIXES) {
      if (fileSet.has(base + suffix)) refs.add(base + suffix);
    }
  };
  for (const file of [...scan.files, ...(scan.usageSources ?? [])]) {
    const sources = sourceFilesOf(file);
    if (sources.length > 0) {
      for (const sf of sources) visit(file, sf);
    } else {
      for (const m of file.content.matchAll(/\b(?:import|require|from)\s*\(?\s*["']([^"']+)["']/g)) {
        fallback(m[1] ?? '', file);
      }
    }
    for (const m of file.content.matchAll(/import\.meta\.glob\(\s*["']([^"']+)["']/g)) {
      fallback(m[1] ?? '', file);
    }
  }
  for (const target of folderLoadedFiles(scan.files)) refs.add(target);
  for (const target of [...refs]) {
    for (const sibling of runtimeSiblingsOf(target, fileSet)) refs.add(sibling);
  }
  return refs;
}

/**
 * Repo-root-relative paths with any uncommitted change (staged, unstaged or
 * untracked). Returns an empty set outside a git repository, and `null` when
 * the status of a repository cannot be read, so callers skip deletions.
 */
export async function gitDirtyFiles(rootDir: string): Promise<Set<string> | null> {
  const dirty = new Set<string>();
  let prefix = '';
  let isGit = false;
  try {
    const { stdout } = await gitReadOnly(rootDir, ['rev-parse', '--show-toplevel']);
    isGit = true;
    const rel = relative(stdout.trim(), rootDir).replaceAll('\\', '/');
    if (rel && rel !== '.') prefix = rel;
  } catch {
    // Not a git repository (or git unavailable): nothing is dirty.
    return dirty;
  }
  try {
    const { stdout } = await gitReadOnly(
      rootDir,
      ['status', '--porcelain', '-z', '--untracked-files=all'],
      { maxBuffer: 32 * 1024 * 1024 },
    );
    for (const entry of stdout.split('\0')) {
      if (!entry || entry.length < 4) continue;
      let file = entry.slice(3).replaceAll('\\', '/');
      if (prefix) {
        const p = `${prefix}/`;
        if (file.startsWith(p)) file = file.slice(p.length);
      }
      if (file) dirty.add(file);
    }
  } catch {
    // Inside a git repository but the dirty state could not be determined.
    if (isGit) return null;
    return dirty;
  }
  return dirty;
}

function liveFileReason(
  file: FileEntry,
  entries: Set<string>,
  standalone: Set<string>,
  refs: Set<string>,
  dirtyFiles: Set<string>,
): string | null {
  if (entries.has(file.relPath)) return 'entry point, config, script or test file';
  if (standalone.has(file.relPath)) return 'runs without an import (shebang script or public/ asset)';
  if (PROTECTED_PATH_RE.test(file.relPath)) return 'protected path (config, test, docs or script directory)';
  if (looksRunDirectly(file.content)) return 'looks like a script that is run directly (exports nothing)';
  if (refs.has(file.relPath)) return 'still referenced by a scanned file (import, require, re-export or dynamic import)';
  if (dirtyFiles.has(file.relPath)) return 'git working tree is dirty for this file';
  return null;
}

/**
 * Plans deletions for files the detector flagged, re-checking every reason a
 * file might still be alive at fix time. No file is removed here.
 */
export function planUnusedFileDeletions(
  scan: ScanResult,
  findings: Finding[],
  dirtyFiles: Set<string> | null,
  patchedFiles: Set<string>,
): UnusedFilePlan {
  const deletions: UnusedFileDeletion[] = [];
  const skipped: UnusedFileSkip[] = [];
  if (findings.length === 0) return { deletions, skipped };

  const skip = (finding: Finding, reason: string): void => {
    skipped.push({ file: finding.file, ruleId: finding.ruleId, line: finding.span.line, reason });
  };
  const ctx: DetectorContext = {
    rootDir: scan.rootDir,
    config: scan.config,
    files: scan.files,
    manifests: scan.manifests,
    usageSources: scan.usageSources,
  };
  const entries = entryPointFileSet(ctx, scan.files);
  const standalone = standaloneFiles(ctx);
  const refs = referencedFiles(scan);
  const linked = symlinkedFiles(scan);
  const fileMap = new Map(scan.files.map((f) => [f.relPath, f]));
  const seen = new Set<string>();
  const dirtyUnknown = dirtyFiles === null;

  for (const finding of findings) {
    if (seen.has(finding.file)) continue;
    seen.add(finding.file);
    // A file another deterministic fix edits in this run is not a deletion
    // candidate: let that fix land first and re-scan before considering it.
    if (patchedFiles.has(finding.file)) continue;
    const file = fileMap.get(finding.file);
    if (!file) {
      skip(finding, 'file is no longer part of the scanned file set');
      continue;
    }
    if (dirtyUnknown) {
      skip(finding, 'git working tree dirty state could not be determined (git status failed)');
      continue;
    }
    const reason = linked.has(file.relPath)
      ? LINKED_REASON
      : liveFileReason(file, entries, standalone, refs, dirtyFiles ?? new Set<string>());
    if (reason) {
      skip(finding, reason);
      continue;
    }
    let current: string;
    try {
      current = readFileSync(file.absPath, 'utf8');
    } catch {
      skip(finding, 'file could not be read from disk');
      continue;
    }
    if (current !== file.content) {
      skip(finding, 'file changed on disk since the scan');
    } else {
      deletions.push({
        relPath: file.relPath,
        absPath: file.absPath,
        content: file.content,
        ruleId: finding.ruleId,
        line: finding.span.line,
      });
    }
  }
  return { deletions, skipped };
}
