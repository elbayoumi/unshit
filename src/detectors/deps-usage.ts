import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

/*
 * Ways a package.json dependency is used without being imported by name:
 * a script runs its binary, a tool flag or option loads it, a config file
 * names it by its short form, or another package shares its config.
 */

type Json = Record<string, unknown>;

function asObject(value: unknown): Json | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
}

function readParsed(path: string): Json | undefined {
  try {
    return asObject(JSON.parse(readFileSync(path, 'utf8')) as unknown);
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ *
 * Binaries
 * ------------------------------------------------------------------ */

/** Binaries whose name differs from the package, for projects with nothing installed. */
const KNOWN_BINS: Readonly<Record<string, readonly string[]>> = {
  '@biomejs/biome': ['biome'],
  '@changesets/cli': ['changeset'],
  '@commitlint/cli': ['commitlint'],
  '@svgr/cli': ['svgr'],
  '@typescript/native-preview': ['tsgo'],
  'dotenv-cli': ['dotenv'],
  'npm-run-all': ['npm-run-all', 'run-s', 'run-p'],
  'npm-run-all2': ['npm-run-all', 'run-s', 'run-p'],
};

/** Bin names that are also shell builtins or programs found without any dependency. */
const AMBIGUOUS_BINS: ReadonlySet<string> = new Set(['echo', 'test', 'node', 'npm', 'sh', 'bash', 'cd', 'env']);

/** Command names the package provides, from its installed manifest or the table above. */
export function binNames(name: string, pkgDirAbs: string, rootDir: string): string[] {
  const root = resolve(rootDir);
  let dir = resolve(pkgDirAbs);
  for (;;) {
    const pkg = readParsed(join(dir, 'node_modules', name, 'package.json'));
    if (pkg) {
      const bin = pkg.bin;
      const names = typeof bin === 'string' ? [name.slice(name.indexOf('/') + 1)] : Object.keys(asObject(bin) ?? {});
      return names.filter((n) => !AMBIGUOUS_BINS.has(n));
    }
    const rel = relative(root, dir);
    if (rel === '' || rel.startsWith('..')) break;
    dir = dirname(dir);
  }
  return [...(KNOWN_BINS[name] ?? [])];
}

/** Shell command strings a manifest runs: its scripts and its lint-staged entries. */
export function manifestCommands(pkg: Json): string[] {
  const out: string[] = [];
  for (const field of ['scripts', 'lint-staged'] as const) {
    for (const value of Object.values(asObject(pkg[field]) ?? {})) {
      for (const item of Array.isArray(value) ? value : [value]) if (typeof item === 'string') out.push(item);
    }
  }
  return out;
}

/** Lines of a CI file as shell commands, without the YAML list dash, `run:` key, block marker and scalar quotes. */
export function ciCommandLines(text: string): string[] {
  return text.split('\n')
    .map((line) => line.replace(/^\s*(?:-\s+)?(?:run:\s*)?(?:[|>][-+]?\s*)?/, '').replace(/^(["'])(.*)\1(?:\s+#.*)?\s*$/, '$2'))
    .filter(Boolean);
}

/* ------------------------------------------------------------------ *
 * Dependencies a tool loads on its own
 * ------------------------------------------------------------------ */

export interface ImpliedContext {
  /** Names declared by the same package.json. */
  declared: ReadonlySet<string>;
  /** Shell commands of that package. */
  commands: readonly string[];
  /** Config file contents of that package. */
  configTexts: readonly string[];
  /** The parsed package.json. */
  manifest: Json;
  /** Absolute directory of that package, then of the workspaces it speaks for (the root speaks for all). */
  dirs: readonly string[];
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

const hasFile = (ctx: ImpliedContext, re: RegExp): boolean => ctx.dirs.some((dir) => listDir(dir).some((f) => re.test(f)));

const NEXT_ROOT_FILE_RE = /^(next\.config|middleware|proxy|instrumentation|instrumentation-client)\.[cm]?[jt]sx?$/;
const NEXT_APP_ROUTE_RE = /^(page|layout|route|_app|_document)\.[cm]?[jt]sx?$/;
const NEXT_PAGES_ROUTE_RE = /\.[cm]?[jt]sx?$/;
const NESTED_DEPTH = 8;
const NESTED_SKIP = new Set(['node_modules', 'dist', 'build', 'coverage']);

/** True when `dir` or a folder below it holds a file whose name matches `re`. */
function hasNested(dir: string, re: RegExp, depth = NESTED_DEPTH): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((e) => (e.isDirectory()
    ? depth > 0 && !e.name.startsWith('.') && !NESTED_SKIP.has(e.name) && hasNested(join(dir, e.name), re, depth - 1)
    : re.test(e.name)));
}

/** A file Next.js loads by name: at the app root or in `src/`, or a route in `app/` or `pages/`. */
function looksLikeNextApp(ctx: ImpliedContext): boolean {
  const has = (dir: string, re: RegExp): boolean => listDir(dir).some((f) => re.test(f));
  return ctx.dirs.some((dir) => [dir, join(dir, 'src')].some((base) =>
    has(base, NEXT_ROOT_FILE_RE)
    || hasNested(join(base, 'app'), NEXT_APP_ROUTE_RE)
    || hasNested(join(base, 'pages'), NEXT_PAGES_ROUTE_RE)));
}

/** The generators whose output imports `@prisma/client`. Spaces only: `\s*` backtracks across blank lines. */
const PRISMA_JS_GENERATOR_RE = /^[ \t]*provider[ \t]*=[ \t]*"prisma-client(?:-js)?"/m;

function isJsPrismaSchema(path: string): boolean {
  try {
    return PRISMA_JS_GENERATOR_RE.test(readFileSync(path, 'utf8'));
  } catch {
    return false;
  }
}

/** A schema anywhere below the package, or at the path its `prisma.schema` field names. */
function generatesPrismaClient(ctx: ImpliedContext): boolean {
  const configured = asObject(ctx.manifest.prisma)?.schema;
  return ctx.dirs.some((dir) => {
    if (typeof configured === 'string') {
      const target = join(dir, configured);
      if (isJsPrismaSchema(target)) return true;
      if (listDir(target).some((f) => f.endsWith('.prisma') && isJsPrismaSchema(join(target, f)))) return true;
    }
    return hasJsPrismaSchemaBelow(dir, 4);
  });
}

function hasJsPrismaSchemaBelow(dir: string, depth: number): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((e) => (e.isDirectory()
    ? depth > 0 && !e.name.startsWith('.') && !NESTED_SKIP.has(e.name) && hasJsPrismaSchemaBelow(join(dir, e.name), depth - 1)
    : e.name.endsWith('.prisma') && isJsPrismaSchema(join(dir, e.name))));
}

/** `--coverage` in a command or workflow, or a `coverage` block in a config file. */
function usesCoverage(ctx: ImpliedContext): boolean {
  const flag = /(^|\s)--coverage(\s|=|\.|$)/m;
  return ctx.commands.some((c) => flag.test(c))
    || ctx.configTexts.some((t) => flag.test(t) || /\bcoverage["']?\s*:\s*\{/.test(t));
}

/** Docusaurus resolves `'classic'` in its config to `@docusaurus/preset-classic`, and likewise themes and plugins. */
function usesDocusaurusShorthand(name: string, ctx: ImpliedContext): boolean {
  const short = /^@docusaurus\/(?:preset|theme|plugin)-([\w-]+)$/.exec(name)?.[1];
  if (!short || !ctx.declared.has('@docusaurus/core')) return false;
  const re = new RegExp(`['"\`]${short}['"\`]`);
  return ctx.configTexts.some((t) => re.test(t));
}

/** True when a tool the package declares or runs needs `name` without naming it. */
export function isImplicitlyRequired(name: string, ctx: ImpliedContext): boolean {
  const runsVitest = ctx.declared.has('vitest') || ctx.commands.some((c) => /(^|[\s;&|])vitest(\s|$)/.test(c));
  if (runsVitest && name === '@vitest/ui') return ctx.commands.some((c) => /(^|\s)--ui(\s|=|$)/.test(c));
  if (runsVitest && (name === '@vitest/coverage-v8' || name === '@vitest/coverage-istanbul')) return usesCoverage(ctx);
  if (usesDocusaurusShorthand(name, ctx)) return true;
  if (name === 'tslib') {
    return ctx.declared.has('@rollup/plugin-typescript') || ctx.configTexts.some((t) => /"importHelpers"\s*:\s*true/.test(t));
  }
  // The Docusaurus template dependencies: MDX rendering and the types of its virtual modules.
  if (name === '@mdx-js/react' || name === '@docusaurus/module-type-aliases') return ctx.declared.has('@docusaurus/core');
  if (name === '@prisma/client') return generatesPrismaClient(ctx);
  // size-limit loads every plugin the package.json lists; its config never names them.
  if (name.startsWith('@size-limit/')) {
    return ctx.manifest['size-limit'] !== undefined || hasFile(ctx, /^\.size-limit(\.|$)/);
  }
  // A tool with a config file of its own is set up here, even if nothing runs it yet.
  if (name === 'lint-staged') return hasFile(ctx, /^(\.lintstagedrc(\.|$)|lint-staged\.config\.)/);
  // A framework's config file marks an app of that framework, whatever runs it.
  if (name === 'next') return looksLikeNextApp(ctx);
  if (name === '@docusaurus/core') return hasFile(ctx, /^docusaurus\.config\.[cm]?[jt]s$/);
  // These frameworks require React as a peer, even before any file names it.
  if (name === 'react' || name === 'react-dom') return ['next', 'gatsby', '@docusaurus/core'].some((n) => ctx.declared.has(n));
  // The preview UI that `email dev` loads from the project.
  if (name === '@react-email/ui') return ctx.declared.has('react-email');
  return false;
}

/* ------------------------------------------------------------------ *
 * ESLint short names
 * ------------------------------------------------------------------ */

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `@s/eslint-plugin` is written `@s` in an ESLint config: `plugins`, `plugin:@s/…` or a rule key. */
export function eslintShorthandUsed(name: string, eslintTexts: readonly string[]): boolean {
  const scoped = /^(@[^/]+)\/eslint-plugin(?:-(.+))?$/.exec(name);
  if (!scoped) return false;
  const short = escapeRegExp(scoped[2] ? `${scoped[1]}/${scoped[2]}` : scoped[1]!);
  const re = new RegExp(`plugin:${short}/|['"]${short}(?:['"]|/[\\w-]+['"]\\s*:)`);
  return eslintTexts.some((t) => re.test(t));
}

/* ------------------------------------------------------------------ *
 * Config outside the scanned sources
 * ------------------------------------------------------------------ */

/** package.json keys whose value can name a shared config or plugin package. */
const TOOL_CONFIG_KEYS = [
  'ava', 'babel', 'c8', 'commitlint', 'eslintConfig', 'jest', 'lint-staged', 'nyc',
  'prettier', 'release', 'remarkConfig', 'stylelint', 'xo',
] as const;

/** The tool settings written inside a package.json, as one JSON text. */
export function toolKeyText(manifest: Json): string {
  return JSON.stringify(TOOL_CONFIG_KEYS.map((key) => manifest[key] ?? null));
}

/** Dot directories that hold caches or generated bundles, which mention everything. */
const GENERATED_DOT_DIRS: ReadonlySet<string> = new Set([
  '.git', '.next', '.nuxt', '.yarn', '.cache', '.turbo', '.svelte-kit', '.docusaurus',
  '.vercel', '.output', '.expo', '.pnpm-store', '.claude',
]);
const MAX_CONFIG_BYTES = 256 * 1024;

/** Code files directly inside a tool's dot directory (`.tool/config.ts`), comment lines removed. */
export function dotDirCodeTexts(pkgDirAbs: string): string[] {
  const out: string[] = [];
  for (const dir of listDir(pkgDirAbs)) {
    if (!dir.startsWith('.') || GENERATED_DOT_DIRS.has(dir)) continue;
    for (const file of listDir(join(pkgDirAbs, dir))) {
      if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
      const path = join(pkgDirAbs, dir, file);
      try {
        const stat = statSync(path);
        if (stat.isFile() && stat.size <= MAX_CONFIG_BYTES) out.push(withoutCommentLines(file, readFileSync(path, 'utf8')));
      } catch { /* unreadable */ }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Mentions by name
 * ------------------------------------------------------------------ */

/** Drops whole-line and block comments, so a name mentioned only in prose is not a use. */
export function withoutCommentLines(fileName: string, text: string): string {
  if (/\.(ya?ml|sh|toml)$/i.test(fileName) || /^Dockerfile/i.test(fileName) || /^Containerfile/i.test(fileName) || /^Procfile/i.test(fileName)) {
    return text.replace(/^\s*#.*$/gm, '');
  }
  if (!/\.([cm]?[jt]s|json|jsonc|json5)$|rc$/i.test(fileName)) return text;
  return text.replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '');
}

/**
 * `name` as a whole token of a config, workflow or command: `pg` is not
 * mentioned by `pg-boss`, `@types/pg` or `jpg`.
 */
export function mentionsToken(text: string, name: string): boolean {
  if (!text.includes(name)) return false;
  const re = new RegExp(`(?:node_modules/|(?<![\\w@.\\/-]))${escapeRegExp(name)}(?![\\w-]|\\.(?![cm]?js\\b)\\w)`);
  return re.test(text);
}

/** `name` or one of its subpaths written as a string in source code. */
export function mentionsString(text: string, name: string): boolean {
  if (!text.includes(name)) return false;
  return new RegExp(`(?:['"\`]~?|node_modules/)${escapeRegExp(name)}(?=['"\`/?!])`).test(text);
}

/** Packages reached by path (`../node_modules/name/file`) instead of by import. */
export function nodeModulesPaths(text: string): string[] {
  if (!text.includes('node_modules/')) return [];
  return [...text.matchAll(/node_modules\/((?:@[\w.-]+\/)?[\w-][\w.-]*)/g)].map((m) => m[1]!);
}

/* ------------------------------------------------------------------ *
 * Shared workspace configs
 * ------------------------------------------------------------------ */

function exportTarget(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  const obj = asObject(value);
  if (!obj) return undefined;
  for (const key of ['import', 'require', 'default']) {
    const found = exportTarget(obj[key]);
    if (found) return found;
  }
  return undefined;
}

/**
 * Contents of the workspace config files that these config texts import or
 * extend (`@acme/config/postcss`). A tool loads the plugins named there from
 * the package that uses the shared config.
 */
export function sharedConfigTexts(configTexts: readonly string[], workspaces: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const [workspace, dirAbs] of workspaces) {
    const re = new RegExp(`['"]${escapeRegExp(workspace)}(/[^'"]+)?['"]`, 'g');
    for (const text of configTexts) {
      for (const match of text.matchAll(re)) {
        const sub = match[1] ?? '';
        if (!sub) continue;
        const exported = asObject(readParsed(join(dirAbs, 'package.json'))?.exports)?.[`.${sub}`];
        const target = resolve(dirAbs, exportTarget(exported) ?? `.${sub}`);
        if (seen.has(target) || relative(dirAbs, target).startsWith('..') || basename(target) === 'package.json') continue;
        seen.add(target);
        try {
          const stat = statSync(target);
          if (stat.isFile() && stat.size <= MAX_CONFIG_BYTES) out.push(readFileSync(target, 'utf8'));
        } catch { /* not a file in the workspace */ }
      }
    }
  }
  return out;
}
