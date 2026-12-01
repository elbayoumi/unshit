import ts from 'typescript';
import type { DetectorContext, FileEntry } from '../contracts.js';
import { basenameOf, directoryOf } from '../core/project-paths.js';
import { createSourceFileForEntry } from '../walker.js';

// ONE shared walker + exact resolver for explicit relative code-path literals handed to calls
// (e.g. `unstable_dev('./worker.ts')`). `ts/unused-file` uses every match; `ts/unused-export` uses
// only matches from OTHER callees, because `import(...)` and bare `require(...)` are already
// modeled precisely by `handleCallExpression`/`handleDynamicImport`. Conservative rule: the string
// must be `ts.isStringLiteralLike` (no `${}` substitution), a call argument, explicit `./`/`../`,
// carry a JS/TS code extension, resolve exactly to a scanned file (then retry from package root);
// a literal merely assigned to a variable, a bare specifier, or an unresolved path protects nothing.
// NOT every path literal is a load: `console.log`/`fs.readFileSync`/`path.join`/test fixtures count.
// All exports are protected, not just `default`; dynamic or unscanned paths are invisible.

/** Explicit relative paths with a code extension; bare specifiers never match. */
const CODE_PATH_REF_RE = /^\.\.?\/[^\n"'`]*\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i;

const CODE_REF_LIKE = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);

interface PathLiteralRef {
  /** Resolved scanned-file target (POSIX relPath), or null when unresolved. */
  target: string | null;
  /** Call is itself module loading: `import(...)` or bare `require(...)`. */
  isModuleLoading: boolean;
  /** Target came from `path.join(__dirname|import.meta.dirname, ...literals)`; `ts/unused-file` only, not `ts/unused-export`. */
  viaPathJoin?: boolean;
}

function posixJoinRel(from: string, to: string): string {
  const parts: string[] = [];
  for (const segment of [...from.split('/'), ...to.split('/')]) {
    if (!segment || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return parts.join('/');
}

/** Exact relative-path resolution only; no substring, glob or basename-only matching. */
export function resolveExactRef(baseRel: string, spec: string, fileSet: Set<string>): string | null {
  const clean = (spec ?? '').trim().split('?')[0] ?? '';
  let target = clean;
  if (target.startsWith('./')) target = target.slice(2);
  if (!target || target === '.') return null;
  const joined = posixJoinRel(baseRel, target);
  if (!joined) return null;
  return fileSet.has(joined) ? joined : null;
}

/** Directories containing a package.json (scanned files are always POSIX-relative). */
export function packageRootDirs(ctx: DetectorContext): Set<string> {
  const roots = new Set<string>();
  for (const rel of ctx.manifests ?? []) {
    if (/(^|\/)package\.json$/.test(rel)) roots.add(directoryOf(rel));
  }
  for (const file of ctx.files) {
    if (basenameOf(file.relPath) === 'package.json') roots.add(directoryOf(file.relPath));
  }
  return roots;
}

/** Nearest enclosing package root, or the scan root (`''`) when there is none. */
function nearestPackageRoot(dir: string, roots: Set<string>, memo: Map<string, string>): string {
  let current = dir;
  const visited: string[] = [];
  for (;;) {
    const cached = memo.get(current);
    if (cached !== undefined) {
      for (const seen of visited) memo.set(seen, cached);
      return cached;
    }
    visited.push(current);
    if (roots.has(current) || current === '') {
      for (const seen of visited) memo.set(seen, current);
      return current;
    }
    current = directoryOf(current);
  }
}

/** `import(...)` or bare `require(...)` — already modeled precisely by `handleDynamicImport`. */
function isModuleLoadingCall(node: ts.CallExpression): boolean {
  return node.expression.kind === ts.SyntaxKind.ImportKeyword
    || (ts.isIdentifier(node.expression) && node.expression.text === 'require');
}

/* ------------------------------------------------------------------ *
 * `path.join(BASE, ...literalSegments)`
 *
 * `path.join` (the `path.join` member call on the `path` identifier, i.e.
 * Node's `path` module in real code) where BASE is EXACTLY the file's own
 * directory — the `__dirname` identifier, or `import.meta.dirname` —
 * followed by one or more string-literal segments (no `${}` substitution,
 * no non-literal segment) names a concrete path relative to this file.
 * Segments must be non-empty, must not be `.`/`..` or contain `..`, must
 * not be absolute, and must not contain `\` or NUL; the joined path
 * resolves EXACTLY against a scanned file (no substring, no basename-only
 * matching). `__dirname + 'x'`, `path.resolve`, `path.join` on any other
 * base (`process.cwd()`, `os.tmpdir()`, a variable, `''`, `'.'`, `'..'`,
 * `__dirname + '/x'`, `path.dirname(__dirname)`, …) and any non-literal
 * segment protect nothing.
 * ------------------------------------------------------------------ */

const DIRNAME_BASE_NAMES = new Set(['__dirname']);

/** `__dirname` or `import.meta.dirname`. */
function isOwnDirectoryBase(node: ts.Node): boolean {
  if (ts.isIdentifier(node)) return DIRNAME_BASE_NAMES.has(node.text);
  return ts.isPropertyAccessExpression(node)
    && node.name.text === 'dirname'
    && ts.isMetaProperty(node.expression)
    && node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
    && node.expression.name.text === 'meta';
}

/** Exact `path.join(...)` callee on the `path` identifier. */
function isPathJoinCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  return ts.isPropertyAccessExpression(callee)
    && callee.name.text === 'join'
    && ts.isIdentifier(callee.expression)
    && callee.expression.text === 'path';
}

/** String-literal segments after the base; null when any segment is non-literal or unsafe. */
function literalJoinSegments(args: readonly ts.Expression[]): string[] | null {
  const segments: string[] = [];
  for (const arg of args) {
    if (!ts.isStringLiteralLike(arg)) return null; // non-literal segment
    const seg = arg.text;
    if (seg.length === 0 || seg.includes('\\') || seg.includes('\0') || seg.startsWith('/')) return null;
    // no `.`/`..` normalization; exact sub-paths only
    if (seg.split('/').some((part) => part === '..' || part === '.')) return null;
    segments.push(seg);
  }
  return segments;
}

/** Resolved scanned target of `path.join(BASE, ...literals)`, or null. */
function nodePathJoinTarget(node: ts.CallExpression, file: FileEntry, fileSet: Set<string>): string | null {
  if (!isPathJoinCall(node)) return null;
  const args = node.arguments;
  if (args.length < 2) return null; // need base + at least one segment
  if (!isOwnDirectoryBase(args[0]!)) return null;
  const segments = literalJoinSegments(args.slice(1));
  if (segments === null || segments.length === 0) return null;
  return resolveExactRef(directoryOf(file.relPath), segments.join('/'), fileSet);
}

const refsCache = new WeakMap<DetectorContext, PathLiteralRef[]>();

/**
 * Shared walker + resolver: every explicit relative code-path literal passed to a call in a scanned
 * JS/TS source, with its resolution and whether the call is itself module loading. Memoized per ctx.
 */
function collectPathLiteralRefs(ctx: DetectorContext): PathLiteralRef[] {
  const cached = refsCache.get(ctx);
  if (cached) return cached;
  const out: PathLiteralRef[] = [];
  const fileSet = new Set(ctx.files.map((f) => f.relPath));
  const roots = packageRootDirs(ctx);
  const rootMemo = new Map<string, string>();
  const addLiteral = (file: FileEntry, literal: string, isModuleLoading: boolean): void => {
    if (literal.includes('${') || !CODE_PATH_REF_RE.test(literal)) return;
    const fileDir = directoryOf(file.relPath);
    const fromFile = resolveExactRef(fileDir, literal, fileSet);
    let target = fromFile;
    if (!target) {
      const packageRoot = nearestPackageRoot(fileDir, roots, rootMemo);
      target = resolveExactRef(packageRoot, literal, fileSet);
    }
    out.push({ target, isModuleLoading });
  };
  for (const file of ctx.files) {
    if (!CODE_REF_LIKE.has(file.ext)) continue;
    const sf = file.sourceFile ?? createSourceFileForEntry(file);
    if (!sf) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const isModuleLoading = isModuleLoadingCall(node);
        for (const arg of node.arguments) {
          if (ts.isStringLiteralLike(arg)) addLiteral(file, arg.text, isModuleLoading);
        }
        // `path.join(__dirname|import.meta.dirname, ...literals)` naming an exact scanned file.
        const joined = nodePathJoinTarget(node, file, fileSet);
        if (joined) out.push({ target: joined, isModuleLoading: false, viaPathJoin: true });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  refsCache.set(ctx, out);
  return out;
}

/** Verbatim `ts/unused-file` set: resolved targets from ALL calls, incl. `import`/`require`. */
export function collectPathLiteralRefTargets(ctx: DetectorContext): Set<string> {
  const used = new Set<string>();
  for (const ref of collectPathLiteralRefs(ctx)) if (ref.target) used.add(ref.target);
  return used;
}

/** Export side: resolved targets from calls that are NOT `import(...)`/bare `require(...)`. */
export function collectNonModuleLoadingPathTargets(ctx: DetectorContext): Set<string> {
  const used = new Set<string>();
  for (const ref of collectPathLiteralRefs(ctx)) if (ref.target && !ref.isModuleLoading && !ref.viaPathJoin) used.add(ref.target);
  return used;
}
