import { readFileSync, statSync } from 'node:fs';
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
}

/** True when a tool the package declares or runs needs `name` without naming it. */
export function isImplicitlyRequired(name: string, ctx: ImpliedContext): boolean {
  const runsVitest = ctx.declared.has('vitest') || ctx.commands.some((c) => /(^|[\s;&|])vitest(\s|$)/.test(c));
  if (runsVitest && name === '@vitest/ui') return ctx.commands.some((c) => /(^|\s)--ui(\s|=|$)/.test(c));
  if (runsVitest && name === '@vitest/coverage-v8') return ctx.commands.some((c) => /(^|\s)--coverage(\s|=|\.|$)/.test(c));
  if (name === 'tslib') {
    return ctx.declared.has('@rollup/plugin-typescript') || ctx.configTexts.some((t) => /"importHelpers"\s*:\s*true/.test(t));
  }
  // The Docusaurus template dependencies: MDX rendering and the types of its virtual modules.
  if (name === '@mdx-js/react' || name === '@docusaurus/module-type-aliases') return ctx.declared.has('@docusaurus/core');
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
 * Mentions by name
 * ------------------------------------------------------------------ */

/** Drops whole-line and block comments, so a name mentioned only in prose is not a use. */
export function withoutCommentLines(fileName: string, text: string): string {
  if (/\.(ya?ml|sh)$/i.test(fileName)) return text.replace(/^\s*#.*$/gm, '');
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

const MAX_CONFIG_BYTES = 256 * 1024;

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
