import { readFileSync, readdirSync, type Dirent } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import type { DetectorContext, FileEntry } from '../../contracts.js';

export const IDENT_RE = /\b[A-Za-z_$][\w$]*\b/g;
export const FRAMEWORK_EXPORTS = new Set([
  'metadata', 'generateMetadata', 'generateStaticParams', 'dynamic', 'revalidate', 'runtime',
  'viewport', 'generateViewport', 'dynamicParams', 'fetchCache', 'preferredRegion', 'maxDuration',
  'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'config', 'loader', 'action', 'meta', 'links',
]);

export const TS_LIKE = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

const PKG_TARGET_KEYS = ['exports', 'main', 'module', 'types', 'typings', 'bin', 'workspaces'] as const;
const PKG_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

export const SCRIPT_RUNNER_RE = /\b(?:node|tsx|ts-node|vite-node)\b[ \t]+([^\s&|;<>"']+)/g;
export const CONFIG_FILE_RE = /(^|\/)(vite|vitest|jest|webpack|rollup|next|nuxt|astro|svelte|tailwind|postcss|eslint|playwright|cypress|drizzle|prisma)\.config\.[cm]?[jt]s$/i;
export const CONFIG_SETUP_RE = /\b(setupFiles|globalSetup|globalSetupFile|input)\s*:\s*(?:\[([^\]]*)\]|"([^"]+)"|'([^']+)')/g;
export const CONFIG_SETUP_QUOTED_RE = /["']([^"']+)["']/g;
export const ASSET_SPEC_RE = /\.(json|css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp[34]|webm|wasm|md|txt|html|ya?ml|csv)(\?.*)?$/i;
export const STAR = '*';

export function posixDirname(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? '' : relPath.slice(0, idx);
}

export function posixJoin(fromRel: string, rel: string): string {
  const parts = fromRel.split('/').slice(0, -1);
  for (const seg of rel.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/') + (rel.endsWith('/') ? '/' : '');
}

export function readManifest(rootDir: string, rel: string): Record<string, unknown> | null {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, rel), 'utf8')) as Record<string, unknown>;
    return pkg && typeof pkg === 'object' && !Array.isArray(pkg) ? pkg : null;
  } catch {
    return null;
  }
}

export function safeReaddir(dir: string): Dirent[] | null {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
}

export function resolveSpecToFile(dirRel: string, spec: string, fileSet: Set<string>): string | null {
  const clean = (spec.split('?')[0] ?? spec).replace(/^<rootDir>\/?/, '');
  if (!clean) return null;
  const rootRelative = clean.startsWith('/');
  const bases = [posixJoin(dirRel ? `${dirRel}/x` : 'x', rootRelative ? clean.slice(1) : clean)];
  if (rootRelative) bases.push(clean.slice(1));
  for (const base of bases) {
    for (const suffix of ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']) {
      const candidate = base + suffix;
      if (fileSet.has(candidate)) return candidate;
    }
  }
  return null;
}

/** Prefix used in consumed sets: `${TYPE_MARK}Name` consumes `Name` only if it is a type export. */
export const TYPE_MARK = 'type:';
/** Consumes every type export of a file (but no value export). */
export const TYPES_STAR = `${TYPE_MARK}*`;
/** Consumes every value export of a file (but no type export). */
export const VALUES_STAR = 'value:*';

const TARGET_EXT_RE = /\.(d\.)?[cm]?[jt]sx?$/;
const DECL_TARGET_RE = /\.d\.[cm]?ts$/;
const TEST_PATH_RE = /(^|\/)(tests?|__tests__|__mocks__|e2e)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$/;

interface PkgTarget { target: string; typesOnly: boolean }

function collectPkgTargets(pkg: Record<string, unknown>): PkgTarget[] {
  const out: PkgTarget[] = [];
  const walk = (value: unknown, typesCond: boolean): void => {
    if (typeof value === 'string') out.push({ target: value, typesOnly: typesCond || DECL_TARGET_RE.test(value) });
    else if (Array.isArray(value)) for (const v of value) walk(v, typesCond);
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, typesCond || k === 'types' || k === 'typings');
    }
  };
  for (const key of PKG_TARGET_KEYS) walk(pkg[key], key === 'types' || key === 'typings');
  return out;
}

/**
 * Source directories (relative to the repo root, no trailing slash, '' for root) that a
 * build-output path prefix such as `dist/types/element/src/` most likely mirrors. Tries the
 * longest segment suffixes first, under the package dir and its `src/`, so
 * `dist/types/<pkg>/src/` maps to `<pkg dir>/src/` and `dist/` maps to `src/` when it exists.
 */
function sourcePrefixCandidates(dir: string, segments: string[]): string[] {
  const join2 = (a: string, b: string): string => (a && b ? `${a}/${b}` : a || b);
  const out: string[] = [];
  const parent = dir ? posixDirname(dir) : null;
  for (let i = 0; i <= segments.length; i++) {
    const rest = segments.slice(i).join('/');
    if (rest) {
      out.push(join2(dir, rest), join2(join2(dir, 'src'), rest));
      // Sibling workspace package bundled into this one: `dist/types/<sibling>/src/`.
      if (parent !== null && rest.includes('/')) out.push(join2(parent, rest));
    }
    else out.push(join2(dir, 'src'), dir);
  }
  return [...new Set(out)];
}

function isSourceFile(rel: string): boolean {
  return TARGET_EXT_RE.test(rel) && !DECL_TARGET_RE.test(rel);
}

function hasFileUnder(files: Set<string>, prefix: string): boolean {
  const p = prefix ? `${prefix}/` : '';
  for (const f of files) if (f.startsWith(p) && isSourceFile(f)) return true;
  return false;
}

/** Maps one wildcard export target (`./dist/types/x/*.d.ts`) to the source files it publishes. */
export function wildcardTargetFiles(files: Set<string>, dir: string, target: string): string[] {
  const clean = target.replace(/^\.\//, '');
  const star = clean.indexOf('*');
  if (star === -1 || clean.indexOf('*', star + 1) !== -1) return [];
  const before = clean.slice(0, star);
  const slash = before.lastIndexOf('/');
  const prefixDir = slash === -1 ? '' : before.slice(0, slash);
  const namePrefix = slash === -1 ? before : before.slice(slash + 1);
  const after = clean.slice(star + 1).replace(TARGET_EXT_RE, '');
  const segments = prefixDir ? prefixDir.split('/') : [];
  const root = sourcePrefixCandidates(dir, segments).find((c) => hasFileUnder(files, c));
  if (root === undefined) return [];
  const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${esc(root ? `${root}/` : '')}${esc(namePrefix)}.+${esc(after)}$`);
  const out: string[] = [];
  for (const f of files) {
    // Test code is not shipped even when a wildcard would match its path.
    if (!isSourceFile(f) || TEST_PATH_RE.test(f)) continue;
    if (re.test(f.replace(TARGET_EXT_RE, ''))) out.push(f);
  }
  return out;
}

function addExplicitTarget(entries: Set<string>, files: Set<string>, dir: string, target: string, published: boolean): void {
  const clean = target.replace(/^\.\//, '').replace(TARGET_EXT_RE, '');
  const stripped = clean.replace(/^(dist|build|lib|out)\//, '');
  const variants = [clean, stripped, `src/${stripped}`];
  let found = false;
  for (const variant of variants) {
    const base = dir ? `${dir}/${variant}` : variant;
    for (const ext of PKG_EXTS) {
      const candidate = base + ext;
      if (files.has(candidate)) { entries.add(candidate); found = true; }
    }
  }
  if (found || !published) return;
  // Published build output such as `dist/types/<pkg>/src/foo.d.ts` or `dist/dev/foo.js`:
  // fall back to the longest source path suffix that exists.
  const segments = clean.split('/');
  const name = segments.pop() ?? '';
  for (const prefix of sourcePrefixCandidates(dir, segments)) {
    const base = prefix ? `${prefix}/${name}` : name;
    const hit = PKG_EXTS.map((ext) => base + ext).find((c) => files.has(c));
    if (hit) { entries.add(hit); return; }
  }
}

/**
 * Adds the files a package.json publishes. `entries` receives files whose every export is
 * public; `typeEntries` receives files published only through a types-only wildcard subpath
 * (`"./*": { "types": "./dist/types/*.d.ts" }`), whose type exports are public but whose values
 * cannot be loaded at runtime. Wildcards and build-output path fallbacks apply only to
 * packages that are not `private`, since only those have a public API to protect.
 */
export function addPkgEntryTargets(
  entries: Set<string>,
  files: Set<string>,
  dir: string,
  pkg: Record<string, unknown>,
  typeEntries?: Set<string>,
): void {
  const published = pkg.private !== true;
  for (const { target, typesOnly } of collectPkgTargets(pkg)) {
    if (!target.includes('*')) {
      addExplicitTarget(entries, files, dir, target, published);
      continue;
    }
    if (!published) continue;
    const matched = wildcardTargetFiles(files, dir, target);
    for (const f of matched) {
      if (!typesOnly) entries.add(f);
      else typeEntries?.add(f);
    }
  }
}

function scriptGlobToRegExp(glob: string): RegExp | null {
  try {
    let re = '^';
    for (let i = 0; i < glob.length; i++) {
      const ch = glob[i]!;
      if (ch === '*') {
        if (glob[i + 1] === '*') { re += '.*'; i++; }
        else re += '[^/]*';
      } else if (ch === '?') re += '[^/]';
      else if (ch === '!' && glob[i + 1] === '(') {
        // extglob !(foo|bar) - match one segment not equal to alternatives
        const end = glob.indexOf(')', i + 2);
        if (end === -1) return null;
        const alts = glob.slice(i + 2, end).split('|').map((s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&'));
        re += `(?:(?!${alts.join('|')}$)[^/]*)`;
        i = end;
      } else if ('+^${}()|[]\\.'.includes(ch)) re += `\\${ch}`;
      else re += ch;
    }
    re += '$';
    return new RegExp(re);
  } catch {
    return null;
  }
}

function resolveScriptGlob(dirRel: string, raw: string, fileSet: Set<string>): string[] {
  const clean = raw.replace(/^['"]|['"]$/g, '');
  if (!clean || clean.startsWith('-')) return [];
  if (!/[*?!]/.test(clean)) {
    const target = resolveSpecToFile(dirRel, clean, fileSet);
    return target ? [target] : [];
  }
  const normalized = clean.replace(/^\.\//, '');
  const prefix = dirRel ? `${dirRel}/${normalized}` : normalized;
  const re = scriptGlobToRegExp(prefix);
  if (!re) return [];
  const out: string[] = [];
  for (const f of fileSet) {
    if (re.test(f)) out.push(f);
  }
  return out;
}

function addNodeTestScriptTargets(entries: Set<string>, files: Set<string>, dir: string, value: string): void {
  if (!/\bnode\b[ \t]+(?:[^\s&|;]*[ \t]+)*--test\b/.test(value)) return;
  for (const token of value.matchAll(/(?:^|[\s])("[^"]+"|'[^']+'|[^\s&|;]+)/g)) {
    const raw = (token[1] ?? '').replace(/^['"]|['"]$/g, '');
    if (!raw || raw.startsWith('-')) continue;
    if (!raw.includes('/') && !raw.includes('*') && !/\.[cm]?[jt]sx?$/.test(raw)) continue;
    for (const t of resolveScriptGlob(dir, raw, files)) entries.add(t);
  }
}

export function addScriptEntryTargets(
  entries: Set<string>,
  files: Set<string>,
  dir: string,
  pkg: Record<string, unknown>,
): void {
  const scripts = pkg.scripts;
  if (!scripts || typeof scripts !== 'object') return;
  for (const value of Object.values(scripts)) {
    if (typeof value !== 'string') continue;
    for (const m of value.matchAll(SCRIPT_RUNNER_RE)) {
      const raw = m[1] ?? '';
      if (!raw || raw.startsWith('-')) continue;
      const target = resolveSpecToFile(dir, raw, files);
      if (target) entries.add(target);
    }
    addNodeTestScriptTargets(entries, files, dir, value);
  }
}

export function identifierCount(content: string, name: string): number {
  const escaped = name.replace(/[$]/g, '\\$');
  const re = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, 'g');
  return (content.match(re) ?? []).length;
}

export function isPluginOrIntegrationFile(relPath: string): boolean {
  return /(^|\/)integrations?\//.test(relPath);
}

export function isFrameworkEntryPath(relPath: string): boolean {
  return /(^|\/)(pages|app|layouts|middleware|plugins|server)\//.test(relPath)
    || /(^|\/)src\/routes\/(?:[^/]+\/)*\+[^/]*$/.test(relPath)
    || /(^|\/)middleware\.(ts|js|tsx|jsx|mts|cts)$/i.test(relPath);
}

const NEXT_CONVENTION_RE = /^(?:src\/)?(?:middleware|proxy|instrumentation|instrumentation-client)\.[cm]?[jt]sx?$/;

/**
 * Files Next.js loads by name from an app's root or its `src` directory. An app
 * is any folder with a next.config file or a package.json that depends on next.
 */
export function nextConventionFiles(ctx: DetectorContext): Set<string> {
  const roots = new Set<string>();
  for (const rel of new Set(['package.json', ...(ctx.manifests ?? [])])) {
    if (!rel.endsWith('package.json')) continue;
    const pkg = readManifest(ctx.rootDir, rel);
    const deps = Object.assign({}, ...['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
      .map((section) => pkg?.[section])) as object;
    if (Object.hasOwn(deps, 'next')) roots.add(posixDirname(rel));
  }
  for (const file of ctx.files) {
    if (/(^|\/)next\.config\.[cm]?[jt]s$/.test(file.relPath)) roots.add(posixDirname(file.relPath));
  }
  const prefixes = [...roots].map((dir) => (dir === '' || dir === '.' ? '' : `${dir}/`));
  return new Set(ctx.files.map((f) => f.relPath).filter((rel) =>
    prefixes.some((prefix) => rel.startsWith(prefix) && NEXT_CONVENTION_RE.test(rel.slice(prefix.length)))));
}

const TOOL_LOADED_RE =
  /(^|\/)(gatsby-(?:config|node|browser|ssr)|ember-cli-build|testem|(?:karma|protractor|nightwatch|wdio)(?:\.[\w-]+)?\.conf)\.[cm]?[jt]sx?$/;

/** Files a tool finds by their name and loads without any import. */
export function isToolLoadedFile(relPath: string): boolean {
  return TOOL_LOADED_RE.test(relPath);
}

export function isTestConventionEntry(relPath: string): boolean {
  return /(^|\/)(__mocks__|__tests__)\//.test(relPath)
    || /(^|\/)(e2e|cypress|playwright)\//.test(relPath)
    || /(^|\/)\.storybook\//.test(relPath)
    || /[^/]*\.stories?\.[cm]?[jt]sx?$/.test(relPath);
}

export function isConventionalDefaultFile(relPath: string): boolean {
  return /(^|\/)(app|pages|routes|api|stories|\.storybook|e2e|migrations|scripts|plugins|middleware|layouts|views)\//.test(relPath)
    || /\.(stories|story|config|setup|workspace)\.[cm]?[jt]sx?$/.test(relPath)
    || /(^|\/)(page|layout|route|loading|error|not-found|template|default|middleware|instrumentation|\+page|\+layout)\.[cm]?[jt]sx?$/.test(relPath)
    || /(^|\/)[\w.-]*\.(config|rc)\.[cm]?[jt]s$/.test(relPath);
}

/**
 * Benchmark scripts and type-level tests are run by a tool (a bench runner, tsd, expect-type,
 * vitest typecheck), never imported: `bench/`, `benchmarks/`, `type-tests/` at any depth,
 * `*.bench.*`, `*.benchmark.*`, `*.test-d.*` and `*.spec-d.*` files.
 */
const BENCH_OR_TYPE_TEST_RE = /(^|\/)(bench|benches|benchmark|benchmarks|type-tests?|types-tests?|test-d)\//i;
const BENCH_FILE_RE = /\.(bench|benchmark|test-d|spec-d)\.[cm]?[jt]sx?$/i;

export function isRootEntry(relPath: string): boolean {
  return /^(src\/)?(index|main|cli|app|server|bin)\.[cm]?[jt]sx?$/i.test(relPath)
    || /^(docs|benchmark|benchmarks|examples?|fixtures|__fixtures__)\//.test(relPath)
    || BENCH_OR_TYPE_TEST_RE.test(relPath)
    || BENCH_FILE_RE.test(relPath)
    || CONFIG_FILE_RE.test(relPath)
    || /\.(test|spec|test-d|d)\.[cm]?[jt]sx?$/.test(relPath)
    || /(^|\/)(bin|scripts)\//.test(relPath);
}

export function leftmost(name: ts.EntityName): string {
  return ts.isIdentifier(name) ? name.text : leftmost(name.left);
}

export function isDeclarationName(node: ts.Identifier): boolean {
  const p = node.parent;
  return (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isBindingElement(p)) && p.name === node;
}
