import ts from 'typescript';
import { join, posix } from 'node:path';
import type { DetectorContext } from '../contracts.js';
import { basenameOf, directoryOf } from '../core/project-paths.js';
import { safeReadText } from './deps-shared.js';
import { isToolLoadedFile, nextConventionFiles, safeReaddir } from './dead-exports/utils.js';
import { resolveExactRef } from './path-literals.js';

// Extra reference channels used ONLY by `ts/unused-file`. Each one models a way a project loads a
// source file without importing it: a runner script globbing files, a directory handed to a loader
// (migrations, seeds), a command line inside a string or a Dockerfile, a file loaded by framework
// convention. Everything is parsed statically; nothing here executes project code.

const CODE_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

/** Runner words whose next token is a script path. */
const RUNNER_RE = /(?:^|[\s"'`(;&|])(?:node|tsx|ts-node|vite-node|bun|deno run)\s+((?:--?[\w-]+(?:=\S+)?\s+)*)([^\s&|;<>"'`$]+)/g;
/** Node loader flags whose value is a module path: `--import=./x.ts`, `--require ./x.js`. */
const LOADER_FLAG_RE = /(?:^|[\s"'`])(?:--import|--require|--loader|--experimental-loader|-r)(?:=|\s+)([^\s&|;<>"'`$]+)/g;

/** Property names whose string values list files to skip, not to load. */
const NEGATIVE_KEY_RE = /ignore|exclude|skip|blacklist|denylist|watchPathIgnore/i;
/** Configs of linters/formatters: their globs select files to check, never to load. */
const CHECKER_CONFIG_RE = /^(?:eslint|\.eslintrc|prettier|\.prettierrc|stylelint|\.stylelintrc|lint-staged|\.lintstagedrc|commitlint|knip|biome|oxlint|tsup|tsconfig|typedoc|jsdoc|cspell|vitest\.workspace)\b/i;

/**
 * Minimum share of a glob or directory match that must be otherwise unreferenced before the match
 * counts as a loader. A glob over files the import graph already reaches (`src/**\/*.ts` in an i18n
 * or coverage script) is a checker, and must not hide the few real orphans it happens to cover.
 */
const ORPHAN_SHARE = 0.5;

/* ------------------------------------------------------------------ *
 * Package roots
 * ------------------------------------------------------------------ */

function packageRoots(ctx: DetectorContext): Set<string> {
  const roots = new Set<string>(['']);
  for (const rel of ctx.manifests ?? []) if (basenameOf(rel) === 'package.json') roots.add(directoryOf(rel));
  for (const f of ctx.files) if (basenameOf(f.relPath) === 'package.json') roots.add(directoryOf(f.relPath));
  return roots;
}

function nearestRoot(dir: string, roots: Set<string>): string {
  let current = dir;
  for (;;) {
    if (roots.has(current) || current === '') return current;
    current = directoryOf(current);
  }
}

/** Candidate base directories for a relative path written in `fileDir`: the file's dir, its package, the scan root. */
function bases(fileDir: string, roots: Set<string>): string[] {
  return [...new Set([fileDir, nearestRoot(fileDir, roots), ''])];
}

/* ------------------------------------------------------------------ *
 * Glob matching
 * ------------------------------------------------------------------ */

/** Glob to an anchored regex: `**`, `*`, `?`, `{a,b}`. Returns null for unsupported syntax. */
export function globToRegExp(glob: string): RegExp | null {
  let out = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          out += '(?:[^/]+/)*';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') out += '[^/]';
    else if (c === '{') {
      braces++;
      out += '(?:';
    } else if (c === '}' && braces > 0) {
      braces--;
      out += ')';
    } else if (c === ',' && braces > 0) out += '|';
    else if (c === '[' || c === ']') return null;
    else out += c.replace(/[.+^$()|\\]/g, '\\$&');
  }
  if (braces !== 0) return null;
  try {
    return new RegExp(`^${out}$`);
  } catch {
    return null;
  }
}

/** A literal that looks like a file glob: has a wildcard and a path separator or a code extension. */
function looksLikeGlob(text: string): boolean {
  if (!text.includes('*') || /\s/.test(text) || text.startsWith('!') || text.includes('${')) return false;
  if (text.startsWith('/') || /^[a-z][\w+.-]*:/i.test(text)) return false; // absolute, URLs
  return text.includes('/') || /\.\{?[cm]?[jt]sx?\b/.test(text);
}

/** A literal naming a relative directory: `./db/migrations`, `../seeds`, `db/migrations`. */
function looksLikeDirPath(text: string): boolean {
  if (!text || /[\s*?{}[\]$<>|:;,'"`\\]/.test(text) || text.startsWith('/') || text.startsWith('-')) return false;
  const trimmed = text.replace(/\/+$/, '');
  const last = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  if (!last || last === '.' || last === '..') return false; // `./`, `../..`: names no specific directory
  if (/\.[A-Za-z0-9]+$/.test(last)) return false; // has an extension: a file
  return trimmed.startsWith('./') || trimmed.startsWith('../') || trimmed.includes('/');
}

/* ------------------------------------------------------------------ *
 * AST walk over string literals
 * ------------------------------------------------------------------ */

/**
 * Property keys the literal sits under, nearest first: `{ entry: { main: 'x' } }` gives
 * `['main', 'entry']`, `config.entry = 'x'` gives `['entry']`. Walks through arrays and object
 * literals only, a few levels up.
 */
function owningKeys(node: ts.Node): string[] {
  const keys: string[] = [];
  let current: ts.Node = node;
  for (let depth = 0; depth < 6 && current.parent; depth++) {
    const parent: ts.Node = current.parent;
    if (ts.isPropertyAssignment(parent) && parent.initializer === current) {
      const name = parent.name;
      keys.push(ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : '');
    } else if (ts.isBinaryExpression(parent) && parent.right === current && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (ts.isPropertyAccessExpression(parent.left)) keys.push(parent.left.name.text);
      break;
    } else if (!ts.isArrayLiteralExpression(parent) && !ts.isObjectLiteralExpression(parent)) break;
    current = parent;
  }
  return keys;
}

/** Bundler entry keys (`entry`, `input`): an extensionless relative path there names a module to build. */
const ENTRY_KEY_RE = /^(?:entry|entries|entryPoints|input)$/;
const RESOLVE_SUFFIXES = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'];

/** Module specifiers are modeled by the import graph; skip them here. */
function isModuleSpecifier(node: ts.Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if ((ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) && parent.moduleSpecifier === node) return true;
  if (ts.isExternalModuleReference(parent)) return true;
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression;
    return callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require');
  }
  return ts.isImportTypeNode(parent) || ts.isLiteralTypeNode(parent);
}

interface LiteralRefs {
  globs: { dirs: string[]; re: RegExp }[];
  dirs: { candidates: string[] }[];
  exact: Set<string>;
}

function commandTargets(text: string, fileDirs: string[], fileSet: Set<string>, out: Set<string>): void {
  const tryAdd = (token: string): void => {
    if (!token || token.startsWith('-')) return;
    for (const base of fileDirs) {
      const target = resolveExactRef(base, token, fileSet);
      if (target) {
        out.add(target);
        return;
      }
    }
  };
  for (const m of text.matchAll(RUNNER_RE)) tryAdd(m[2] ?? '');
  for (const m of text.matchAll(LOADER_FLAG_RE)) tryAdd(m[1] ?? '');
}

function collectLiteralRefs(ctx: DetectorContext, roots: Set<string>, fileSet: Set<string>): LiteralRefs {
  const refs: LiteralRefs = { globs: [], dirs: [], exact: new Set() };
  for (const file of ctx.files) {
    if (!CODE_EXTS.has(file.ext) || !file.sourceFile) continue;
    if (CHECKER_CONFIG_RE.test(basenameOf(file.relPath))) continue;
    const fileDir = directoryOf(file.relPath);
    const fileBases = bases(fileDir, roots);
    const onText = (node: ts.Node, text: string): void => {
      if (isModuleSpecifier(node)) return;
      const keys = owningKeys(node);
      if (keys.length > 0 && NEGATIVE_KEY_RE.test(keys[0]!)) return;
      if (keys.some((k) => ENTRY_KEY_RE.test(k)) && /^\.\.?\//.test(text)) {
        for (const suffix of ['', ...RESOLVE_SUFFIXES]) {
          const target = fileBases.map((b) => resolveExactRef(b, text + suffix, fileSet)).find((t) => t);
          if (target) {
            refs.exact.add(target);
            break;
          }
        }
      }
      if (/\s/.test(text)) {
        commandTargets(text, fileBases, fileSet, refs.exact);
        return;
      }
      if (looksLikeGlob(text)) {
        const re = globToRegExp(text.replace(/^\.\//, ''));
        if (re) refs.globs.push({ dirs: fileBases, re });
        return;
      }
      commandTargets(` ${text}`, fileBases, fileSet, refs.exact); // `--import=./x.ts` as a single literal
      if (looksLikeDirPath(text)) {
        refs.dirs.push({ candidates: fileBases.map((b) => joinRel(b, text)).filter((d): d is string => !!d) });
      }
    };
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node)) onText(node, node.text);
      else if (ts.isTemplateExpression(node)) onText(node, node.getText(file.sourceFile).slice(1, -1));
      ts.forEachChild(node, visit);
    };
    visit(file.sourceFile);
  }
  return refs;
}

function joinRel(base: string, rel: string): string | null {
  const parts = base ? base.split('/') : [];
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/');
}

/* ------------------------------------------------------------------ *
 * Dockerfiles
 * ------------------------------------------------------------------ */

const DOCKERFILE_RE = /^(?:Dockerfile(?:\..+)?|.+\.dockerfile|Containerfile)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', '.nuxt', '.turbo', '.cache']);

function findDockerfiles(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string, depth: number): void => {
    if (depth > 6) return;
    const entries = safeReaddir(rel ? join(rootDir, rel) : rootDir);
    if (!entries) return;
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) walk(childRel, depth + 1);
      } else if (entry.isFile() && DOCKERFILE_RE.test(entry.name)) out.push(childRel);
    }
  };
  walk('', 0);
  return out;
}

/** Code files a Dockerfile runs (`node x.js`) or copies into the image (`COPY x.js …`). */
function dockerfileTargets(ctx: DetectorContext, fileSet: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const rel of findDockerfiles(ctx.rootDir)) {
    const content = safeReadText(join(ctx.rootDir, rel)).replace(/\\\r?\n/g, ' ');
    const dockerBases = [...new Set([directoryOf(rel), ''])];
    commandTargets(content.replace(/[[\],]/g, ' '), dockerBases, fileSet, out);
    for (const line of content.split(/\r?\n/)) {
      const m = /^\s*(?:COPY|ADD)\s+(.*)$/i.exec(line);
      if (!m) continue;
      const tokens = (m[1] ?? '').replace(/[[\],"]/g, ' ').split(/\s+/).filter((t) => t && !t.startsWith('--'));
      for (const token of tokens.slice(0, -1)) {
        for (const base of dockerBases) {
          const target = resolveExactRef(base, token, fileSet);
          if (target) out.add(target);
        }
      }
    }
  }
  return out;
}

/**
 * Where each repository file named by a `COPY` / `ADD` lands, relative to the `WORKDIR` in force.
 * Copies from another stage, and destinations outside that directory or built from variables, are left out.
 */
export function dockerCopies(ctx: DetectorContext, fileSet: Set<string>): Array<{ source: string; destination: string }> {
  const out: Array<{ source: string; destination: string }> = [];
  for (const rel of findDockerfiles(ctx.rootDir)) {
    const dockerBases = [...new Set([directoryOf(rel), ''])];
    let workdir = '/';
    for (const line of safeReadText(join(ctx.rootDir, rel)).replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
      if (/^\s*FROM\s/i.test(line)) workdir = '/';
      const moved = /^\s*WORKDIR\s+(\S+)/i.exec(line)?.[1];
      if (moved) workdir = posix.resolve(workdir, moved.replace(/"/g, ''));
      const m = /^\s*(?:COPY|ADD)\s+(.*)$/i.exec(line);
      if (!m || /--from=/.test(m[1] ?? '')) continue;
      const tokens = (m[1] ?? '').replace(/[[\],"]/g, ' ').split(/\s+/).filter((t) => t && !t.startsWith('--'));
      const target = tokens.pop();
      if (!target || target.includes('$')) continue;
      for (const token of tokens) {
        for (const base of dockerBases) {
          const source = resolveExactRef(base, token, fileSet);
          if (!source) continue;
          const isDirectory = target.endsWith('/') || tokens.length > 1 || posix.extname(target) === '';
          const landed = posix.resolve(workdir, target, isDirectory ? basenameOf(source) : '.');
          const destination = posix.relative(workdir, landed);
          if (!destination.startsWith('..')) out.push({ source, destination });
        }
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Framework and tool conventions
 * ------------------------------------------------------------------ */

function dependencyNames(rootDir: string, pkgDir: string): Set<string> {
  const names = new Set<string>();
  try {
    const pkg = JSON.parse(safeReadText(join(rootDir, pkgDir, 'package.json'))) as Record<string, unknown>;
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies']) {
      const deps = pkg[key];
      if (deps && typeof deps === 'object') for (const name of Object.keys(deps)) names.add(name);
    }
  } catch {
    // not a readable manifest
  }
  return names;
}

/** True when the nearest package.json at or above `relPath` declares `name`. */
export function nearestPackageDeclares(rootDir: string, relPath: string, name: string): { dir: string } | null {
  for (let dir = directoryOf(relPath); ; dir = directoryOf(dir)) {
    if (safeReadText(join(rootDir, dir, 'package.json'))) return dependencyNames(rootDir, dir).has(name) ? { dir } : null;
    if (dir === '') return null;
  }
}

/** Docusaurus swizzled theme components in `src/theme/**` replace theme modules by path. */
export function isSwizzledThemeFile(rootDir: string, relPath: string): boolean {
  const pkg = nearestPackageDeclares(rootDir, relPath, '@docusaurus/core');
  return pkg !== null && (pkg.dir ? relPath.slice(pkg.dir.length + 1) : relPath).startsWith('src/theme/');
}

/** `<tool>.config.<ext>` at a package root: tools find these by name, never by import. */
const TOOL_CONFIG_RE = /^[\w.-]+\.config\.[cm]?[jt]sx?$/;

function conventionEntries(ctx: DetectorContext, roots: Set<string>): Set<string> {
  const out = new Set<string>();
  const depsMemo = new Map<string, Set<string>>();
  const depsOf = (dir: string): Set<string> => {
    let deps = depsMemo.get(dir);
    if (!deps) {
      deps = dependencyNames(ctx.rootDir, dir);
      depsMemo.set(dir, deps);
    }
    return deps;
  };
  for (const file of ctx.files) {
    if (!CODE_EXTS.has(file.ext)) continue;
    const dir = directoryOf(file.relPath);
    const base = basenameOf(file.relPath);
    const pkg = nearestRoot(dir, roots);
    const inPkg = pkg ? file.relPath.slice(pkg.length + 1) : file.relPath;
    if (roots.has(dir) && TOOL_CONFIG_RE.test(base)) out.add(file.relPath);
    if (isToolLoadedFile(file.relPath)) out.add(file.relPath);
    // Docusaurus swizzled theme components in `src/theme/**` replace theme modules by path.
    if (inPkg.startsWith('src/theme/') && depsOf(pkg).has('@docusaurus/core')) out.add(file.relPath);
  }
  // Next.js loads middleware, proxy and the instrumentation hooks by name.
  for (const rel of nextConventionFiles(ctx)) out.add(rel);
  return out;
}

/* ------------------------------------------------------------------ *
 * Public entry point
 * ------------------------------------------------------------------ */

const cache = new WeakMap<DetectorContext, Set<string>>();

/**
 * Files kept alive by indirect references. `isReferenced` reports whether the base channels (import
 * graph, entries, scripts, …) already reach a file; it drives the orphan-share guard for globs and
 * directory literals.
 */
export function collectIndirectRefTargets(ctx: DetectorContext, isReferenced: (rel: string) => boolean): Set<string> {
  const cached = cache.get(ctx);
  if (cached) return cached;
  const roots = packageRoots(ctx);
  const codeFiles = ctx.files.filter((f) => CODE_EXTS.has(f.ext)).map((f) => f.relPath);
  const fileSet = new Set(ctx.files.map((f) => f.relPath));
  const literals = collectLiteralRefs(ctx, roots, fileSet);
  const used = new Set<string>([...literals.exact, ...dockerfileTargets(ctx, fileSet), ...conventionEntries(ctx, roots)]);

  const protectIfLoader = (matched: string[]): void => {
    if (matched.length === 0) return;
    const orphans = matched.filter((rel) => !isReferenced(rel) && !used.has(rel));
    if (orphans.length / matched.length >= ORPHAN_SHARE) for (const rel of orphans) used.add(rel);
  };

  for (const glob of literals.globs) {
    for (const base of glob.dirs) {
      const prefix = base ? `${base}/` : '';
      const matched = codeFiles.filter((rel) => rel.startsWith(prefix) && glob.re.test(rel.slice(prefix.length)));
      if (matched.length > 0) {
        protectIfLoader(matched);
        break;
      }
    }
  }

  const byDir = new Map<string, string[]>();
  for (const rel of codeFiles) {
    const dir = directoryOf(rel);
    const list = byDir.get(dir);
    if (list) list.push(rel);
    else byDir.set(dir, [rel]);
  }
  for (const ref of literals.dirs) {
    for (const dir of ref.candidates) {
      const matched = byDir.get(dir);
      if (matched) {
        protectIfLoader(matched);
        break;
      }
    }
  }

  cache.set(ctx, used);
  return used;
}
