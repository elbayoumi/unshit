import { join } from 'node:path';
import ts from 'typescript';
import type { DetectorContext, FileEntry } from '../contracts.js';

/**
 * Shared collection of explicit relative code-path literals handed to calls.
 *
 * ONE implementation, used by both `ts/unused-file` and `ts/unused-export`:
 * a scanned source file named by an explicit relative string literal passed as
 * a call argument (e.g. `unstable_dev('./worker.ts')`, `load('../entry.ts')`)
 * has consumers static analysis cannot see, so deadness of the file (and of
 * its exports) must not be asserted.
 *
 * Rule, kept deliberately conservative:
 * - Only literals starting with `./` or `../` (no bare specifiers, no absolute
 *   paths, no `#` imports, no protocols) and carrying a JS/TS code extension
 *   (`.ts .tsx .js .jsx .mjs .cjs .mts .cts`, case-insensitive) qualify.
 * - The literal must be an argument of a call expression (`ts.isStringLiteralLike`:
 *   plain strings and no-substitution templates). Substitution templates
 *   (`${...}` inside backticks) are not string literals with a known value and
 *   are ignored; a non-literal argument (identifier, expression, computed
 *   value) is ignored; a literal merely assigned to a variable, or used in any
 *   other non-call position, is data, not a reference, and is ignored.
 * - Only scanned TS/JS sources are scanned for such literals.
 * - Resolution is exact: strip a query suffix, join onto the referencing
 *   file's directory, normalize `.`/`..`, require an exact match in the
 *   scanned-file set; if that fails, retry once from the nearest enclosing
 *   package root (or scan root). No substring, glob, basename-only, or
 *   extension-adding matching; an unresolved path protects nothing.
 *
 * Known remaining limits (over-protection in the safe direction, never a
 * false "dead"): NOT every path literal is a load. `console.log('./x.ts')`,
 * `fs.readFileSync('./x.ts', ...)`, `path.join('./a', './x.ts')`,
 * `path.resolve`, test-fixture strings, and any other call argument that
 * happens to match also count; a string matching the shape is not proof a
 * runtime loads the file, and the callee is not inspected. Conversely paths
 * built dynamically, passed through variables, or pointing at files outside
 * the scanned set are invisible. `path.join('./a', './x.ts')` can resolve
 * `./x.ts` against the referencing directory even when the joined value
 * would live elsewhere. Protection covers the file; it cannot see WHICH
 * exports a runtime would read, so all exports are conservatively kept.
 */

/** Explicit relative paths with a code extension; bare specifiers never match. */
const CODE_PATH_REF_RE = /^\.\.?\/[^\n"'`]*\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i;

const CODE_REF_LIKE = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);

export function basenameOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? relPath : relPath.slice(idx + 1);
}

export function posixDirname(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? '' : relPath.slice(0, idx);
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

/**
 * Exact relative-path resolution only: strips an optional leading `./`, joins
 * onto the referencing file's directory and requires the result to be one of
 * the scanned files. No substring, glob or basename-only matching.
 */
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
function packageRootDirs(ctx: DetectorContext): Set<string> {
  const roots = new Set<string>();
  for (const rel of ctx.manifests ?? []) {
    if (/(^|\/)package\.json$/.test(rel)) roots.add(posixDirname(rel));
  }
  for (const file of ctx.files) {
    if (basenameOf(file.relPath) === 'package.json') roots.add(posixDirname(file.relPath));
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
    current = posixDirname(current);
  }
}

const pathLitRefCache = new WeakMap<DetectorContext, Set<string>>();

/**
 * Side table of absolute paths known to be path-literal load targets, keyed
 * for fix-time defense in depth. Accumulating across scans only ever makes
 * callers more conservative (refuse to act), never less.
 */
const protectedAbsPaths = new Set<string>();

function normAbsPath(p: string): string {
  return p.replaceAll('\\', '/').replace(/\/+$/, '');
}

/**
 * Explicit relative code-path literals passed to calls in scanned JS/TS files
 * (e.g. `unstable_dev('./worker.ts')`). A literal merely assigned to a variable
 * is data, not a reference, and is deliberately not counted. Resolution is
 * tried from the referencing file's directory, then from its nearest package
 * root (or the scan root). Substitution templates are not string literals and
 * are ignored because their value is not statically known.
 *
 * Shared by `ts/unused-file` and `ts/unused-export`; memoized per context.
 */
export function collectPathLiteralRefTargets(ctx: DetectorContext): Set<string> {
  const cached = pathLitRefCache.get(ctx);
  if (cached) return cached;
  const used = new Set<string>();
  const fileSet = new Set(ctx.files.map((f) => f.relPath));
  const roots = packageRootDirs(ctx);
  const rootMemo = new Map<string, string>();
  const addLiteral = (file: FileEntry, literal: string): void => {
    if (literal.includes('${') || !CODE_PATH_REF_RE.test(literal)) return;
    const fileDir = posixDirname(file.relPath);
    const fromFile = resolveExactRef(fileDir, literal, fileSet);
    if (fromFile) {
      used.add(fromFile);
      return;
    }
    const packageRoot = nearestPackageRoot(fileDir, roots, rootMemo);
    const fromRoot = resolveExactRef(packageRoot, literal, fileSet);
    if (fromRoot) used.add(fromRoot);
  };
  for (const file of ctx.files) {
    if (!CODE_REF_LIKE.has(file.ext) || !file.sourceFile) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        for (const arg of node.arguments) {
          if (ts.isStringLiteralLike(arg)) addLiteral(file, arg.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file.sourceFile);
  }
  // Register absolute targets so `unshit fix` can refuse to un-export them
  // even if a stale or externally supplied finding names a protected file.
  for (const rel of used) protectedAbsPaths.add(normAbsPath(join(ctx.rootDir, rel)));
  pathLitRefCache.set(ctx, used);
  return used;
}

/**
 * Whether `file` is a known path-literal load target collected by
 * `collectPathLiteralRefTargets`. Used as fix-time defense in depth; always
 * safe to answer `true` more often than less.
 */
export function isPathLiteralLoadTarget(file: FileEntry): boolean {
  return protectedAbsPaths.has(normAbsPath(file.absPath));
}
