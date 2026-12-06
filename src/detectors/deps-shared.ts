import { existsSync, readFileSync, readdirSync, type Dirent } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import ts from 'typescript';
import type { Detector, DetectorContext, FileEntry, Finding } from '../contracts.js';
import { createSourceFileForEntry } from '../walker.js';
import { mentionsToken, withoutCommentLines } from './deps-usage.js';
import { isToolLoadedFile } from './dead-exports/utils.js';

/* ------------------------------------------------------------------ *
 * Shared helpers
 * ------------------------------------------------------------------ */

interface SpecLoc {
  text: string;
  line: number;
  column: number;
  kind?: 'dynamic-import' | 'import-type';
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function positionOf(content: string, index: number): { line: number; column: number } {
  const before = content.slice(0, index);
  const line = before.split('\n').length;
  const column = index - (before.lastIndexOf('\n') + 1) + 1;
  return { line, column };
}

/** 1-based line/column of the `"key":` occurrence for `key` in a JSON manifest. */
export function keyLine(text: string, key: string): { line: number; column: number } | null {
  const m = new RegExp(`^(\\s*)"${escapeRegExp(key)}"`, 'm').exec(text);
  if (!m) return null;
  return positionOf(text, (m.index ?? 0) + (m[1] ?? '').length);
}

export function readJson(rootDir: string, rel: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(join(rootDir, rel), 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function safeReadText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

export function safeReaddirNames(rootDir: string): string[] {
  try {
    return readdirSync(rootDir).filter((name) => name !== 'node_modules');
  } catch {
    return [];
  }
}

/** Package name a module specifier refers to: `lodash` → `lodash`, `@s/pkg/sub` → `@s/pkg`. */
export function packageName(spec: string): string | null {
  if (!spec) return null;
  if (spec.startsWith('@')) {
    const parts = spec.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
  }
  return spec.split('/')[0] || null;
}

const BUILTINS = new Set(builtinModules.map((name) => name.split('/')[0] ?? name));

// `npm:` is Deno's npm-package protocol, resolved outside package.json.
const RUNTIME_BUILTIN_PROTOCOLS = new Set(['node', 'bun', 'deno', 'jsr', 'npm', 'cloudflare', 'workerd', 'edge-runtime', 'virtual']);

/** Bare specifier = not relative, not absolute, not `#` imports, not a runtime builtin. */
export function isBareSpec(spec: string): boolean {
  if (!spec) return false;
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('#')) return false;
  const protocol = /^([a-z][a-z0-9+.-]*):/i.exec(spec)?.[1]?.toLowerCase();
  if (protocol && RUNTIME_BUILTIN_PROTOCOLS.has(protocol)) return false;
  return !BUILTINS.has(spec.split('/')[0] ?? spec);
}

/* ------------------------------------------------------------------ *
 * Module specifier collection
 * ------------------------------------------------------------------ */

function specLocFromNode(sf: ts.SourceFile, node: ts.StringLiteralLike): SpecLoc {
  const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return { text: node.text, line: pos.line + 1, column: pos.character + 1 };
}

/** Static imports, `export … from`, import-equals and dynamic `import()`/`require()` via AST. */
export function collectSpecsFromAst(sf: ts.SourceFile): SpecLoc[] {
  const out: SpecLoc[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      out.push({ ...specLocFromNode(sf, node.argument.literal), kind: 'import-type' });
    } else if (ts.isCallExpression(node)) {
      const arg0 = node.arguments[0];
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (isDynamicImport && arg0 && ts.isStringLiteralLike(arg0)) {
        out.push({ ...specLocFromNode(sf, arg0), kind: 'dynamic-import' });
      } else if (isRequire && arg0 && ts.isStringLiteralLike(arg0)) {
        out.push(specLocFromNode(sf, arg0));
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      out.push(specLocFromNode(sf, stmt.moduleSpecifier));
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      out.push(specLocFromNode(sf, stmt.moduleSpecifier));
    } else if (
      ts.isImportEqualsDeclaration(stmt)
      && ts.isExternalModuleReference(stmt.moduleReference)
      && ts.isStringLiteral(stmt.moduleReference.expression)
    ) {
      out.push(specLocFromNode(sf, stmt.moduleReference.expression));
    }
  }
  visit(sf);
  return out;
}

/** Fallback for non-TS files: quoted module-specifier strings after import/from/require keywords. */
function collectSpecsFromRegex(content: string): SpecLoc[] {
  const out: SpecLoc[] = [];
  const patterns = [
    /\bimport\s+["']([^"'\n]+)["']/g,
    /\bfrom\s+["']([^"'\n]+)["']/g,
    /\bimport\s*\(\s*["']([^"'\n]+)["']/g,
    /\brequire\s*\(\s*["']([^"'\n]+)["']/g,
  ];
  for (const re of patterns) {
    for (const m of content.matchAll(re)) {
      const text = m[1] ?? '';
      if (!text) continue;
      out.push({ text, ...positionOf(content, m.index + m[0].indexOf(text)) });
    }
  }
  return out;
}

const specCache = new WeakMap<FileEntry, SpecLoc[]>();

export function collectModuleSpecs(file: FileEntry): SpecLoc[] {
  const cached = specCache.get(file);
  if (cached) return cached;
  const sf = file.sourceFile ?? createSourceFileForEntry(file);
  const specs = sf ? collectSpecsFromAst(sf) : collectSpecsFromRegex(file.content);
  specCache.set(file, specs);
  return specs;
}

export function collectModuleSpecsFromContext(ctx: DetectorContext): SpecLoc[] {
  const out: SpecLoc[] = [];
  for (const file of ctx.files) {
    out.push(...collectModuleSpecs(file));
    if (/\.(css|scss|sass|less)$/i.test(file.relPath)) {
      for (const m of file.content.matchAll(/@(?:plugin|import|config|use|require)\s+["']([^"']+)["']/g)) {
        const text = (m[1] ?? '').replace(/^~/, '');
        if (text) out.push({ text, line: 1, column: 1 } as SpecLoc);
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * deps/unused-dependency
 * ------------------------------------------------------------------ */

/** Small list of common tooling: rarely imported as a module but present as dev deps. */
const TOOLING_PREFIXES = [
  'typescript', 'vitest', 'jest', 'tsx', 'ts-node', 'prettier', 'eslint', 'stylelint', 'tailwindcss', 'tailwind',
];

export function isCommonTooling(name: string): boolean {
  return TOOLING_PREFIXES.some((prefix) => name === prefix || name.startsWith(`${prefix}-`));
}

/** Package name of the `webpack` CLI: the `webpack` binary ships in this package, not in `webpack`. */
const WEBPACK_CLI_PACKAGE = 'webpack-cli';
/** Shell command name provided by `webpack-cli`. */
const WEBPACK_COMMAND = 'webpack';

/** Package runners whose next word can be a package/binary name. */
const SCRIPT_RUNNER_WORDS = new Set(['npx', 'npm', 'pnpm', 'yarn', 'bun', 'bunx', 'pnpx']);
/** Explicit "execute this package's binary" subcommands of npm/pnpm/yarn/bun. `run`/`run-script` are NOT included. */
const RUNNER_EXEC_SUBCOMMANDS = new Set(['exec', 'x', 'dlx']);
/** Shell env assignment prefix, e.g. `NODE_ENV=production`. */
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_COMMAND_SPLIT_RE = /&&|\|\||;|\||&|\n|\r|\(|\)/;

function unquoteToken(token: string): string {
  if (token.length >= 2) {
    const first = token[0];
    const last = token[token.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return token.slice(1, -1);
  }
  return token;
}

function skipRunnerFlags(tokens: string[], start: number): number {
  let j = start;
  while (j < tokens.length && tokens[j]!.startsWith('-')) {
    if (tokens[j] === '--') return j + 1;
    j++;
  }
  return j;
}

/**
 * True when `value` (a package.json script) invokes `command` as a shell
 * command: `command` at a command position (start of the script or after
 * `&&`, `||`, `;`, `|`, `&`, `(`, `)`, a newline, with leading `VAR=value`
 * env assignments skipped), or `command` as the package name passed to
 * `npx`, `npm exec`/`npm x`, `pnpm exec`/`pnpm dlx`, `yarn exec`/`yarn dlx`
 * or `bunx`/`bun x`, or `yarn X`/`pnpm X`. `npm run X`, `npm X`, `pnpm run X`, `echo X` and
 * occurrences inside larger words or quoted strings-as-data do not count.
 */
export function scriptInvokesCommand(value: string, command: string): boolean {
  for (const segment of value.split(SHELL_COMMAND_SPLIT_RE)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean).map(unquoteToken);
    let i = 0;
    // `cross-env A=1 webpack` is the portable spelling of `A=1 webpack`.
    while (i < tokens.length && (tokens[i] === 'cross-env' || ENV_ASSIGN_RE.test(tokens[i]!))) i++;
    if (i >= tokens.length) continue;
    const first = tokens[i]!;
    if (first === command) return true;
    if (!SCRIPT_RUNNER_WORDS.has(first)) continue;
    let j = i + 1;
    // `npx webpack` / `bunx webpack`: package name directly; `npm exec webpack`, `pnpm dlx webpack`, …: explicit exec subcommand.
    if (first === 'npx' || first === 'bunx' || first === 'pnpx') {
      j = skipRunnerFlags(tokens, j);
      if (j < tokens.length && tokens[j] === command) return true;
      continue;
    }
    if (j < tokens.length && RUNNER_EXEC_SUBCOMMANDS.has(tokens[j]!)) {
      j = skipRunnerFlags(tokens, j + 1);
      if (j < tokens.length && tokens[j] === command) return true;
    } else if ((first === 'yarn' || first === 'pnpm' || first === 'bun') && tokens[j] === command) {
      // `yarn webpack` / `pnpm webpack` / `bun webpack` run the binary (the caller rules out a same-named script).
      return true;
    }
  }
  return false;
}

/**
 * True when a command names the package or runs one of its binaries. `scripts`
 * rules out `yarn x` / `pnpm x` that run a script called `x`.
 */
export function commandsReference(
  commands: readonly string[],
  scripts: Record<string, unknown>,
  name: string,
  bins: readonly string[],
): boolean {
  if (commands.some((value) => mentionsToken(value, name))) return true;
  // `webpack-cli` ships the `webpack` binary: a script that runs the `webpack`
  // command requires `webpack-cli`, even when the package name never appears.
  const provided = name === WEBPACK_CLI_PACKAGE ? [...bins, WEBPACK_COMMAND] : bins;
  return provided.some((bin) => !Object.hasOwn(scripts, bin)
    // `dotenv -c -- biome check` runs `biome` after the wrapper's `--`.
    && commands.some((value) => value.split(/\s--\s/).some((part) => scriptInvokesCommand(part, bin))));
}

/** Known tools whose documented top-level package.json key differs from the package name. */
const CONFIG_KEY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  eslint: ['eslintConfig'],
  prettier: ['prettier'],
  jest: ['jest'],
  '@babel/core': ['babel'],
  stylelint: ['stylelint'],
  commitlint: ['commitlint'],
  'lint-staged': ['lint-staged'],
  nyc: ['nyc'],
  ava: ['ava'],
  c8: ['c8'],
  xo: ['xo'],
  browserslist: ['browserslist'],
  'remark-cli': ['remarkConfig'],
  // `core` is too generic a word to credit by itself.
  '@swc/core': ['swcrc'],
};

/**
 * Standard package.json fields. A dependency that happens to share one of
 * these names (e.g. a package called `module` next to a `"module"` entry
 * point field) is not configured by it.
 */
const STANDARD_PACKAGE_FIELDS: ReadonlySet<string> = new Set([
  'name', 'version', 'description', 'keywords', 'homepage', 'bugs', 'license',
  'author', 'contributors', 'funding', 'files', 'main', 'module', 'browser',
  'types', 'typings', 'type', 'exports', 'imports', 'bin', 'man', 'directories',
  'repository', 'scripts', 'config', 'dependencies', 'devDependencies',
  'peerDependencies', 'peerDependenciesMeta', 'optionalDependencies',
  'bundleDependencies', 'bundledDependencies', 'overrides', 'resolutions',
  'engines', 'os', 'cpu', 'private', 'publishConfig', 'workspaces',
  'packageManager', 'sideEffects',
]);

function hasTopLevelConfigKey(pkg: Record<string, unknown>, key: string): boolean {
  if (STANDARD_PACKAGE_FIELDS.has(key)) return false;
  return Object.prototype.hasOwnProperty.call(pkg, key);
}

/** True when `name` (or a documented config-key alias for it) is an exact top-level key of `pkg`. */
export function configuredByTopLevelKey(pkg: Record<string, unknown>, name: string): boolean {
  if (hasTopLevelConfigKey(pkg, name)) return true;
  const aliases = CONFIG_KEY_ALIASES[name];
  if (aliases) {
    for (const key of aliases) if (hasTopLevelConfigKey(pkg, key)) return true;
  }
  return false;
}

function isLockFileName(name: string): boolean {
  if (name.endsWith('.lock') || name.endsWith('.lockb')) return true;
  const lower = name.toLowerCase();
  return lower === 'package-lock.json'
    || lower === 'npm-shrinkwrap.json'
    || lower === 'shrinkwrap.json'
    || lower === 'pnpm-lock.yaml'
    || lower === 'pnpm-lock.yml'
    || lower === 'yarn.lock'
    || lower === 'bun.lock';
}

const UPDATE_BOT_CONFIG_RE = /^(\.?renovate(rc)?(\.(json5?|jsonc))?|dependabot\.ya?ml)$/i;

function isToolConfigFile(fileName: string): boolean {
  if (isLockFileName(fileName)) return false;
  if (fileName === 'package.json') return false;
  // Update bots name packages to schedule or ignore them, which is not use.
  if (UPDATE_BOT_CONFIG_RE.test(fileName)) return false;
  if (/(config|rc)(\.|$)/i.test(fileName)) return true;
  if (isToolLoadedFile(fileName)) return true;
  if (/\.toml$/i.test(fileName)) return true;
  if (/\.ya?ml$/i.test(fileName)) return true;
  if (/\.(json|jsonc|json5)$/i.test(fileName)) return true;
  if (/^Dockerfile(\..+)?$/i.test(fileName) || /\.dockerfile$/i.test(fileName)) return true;
  if (/^Containerfile(\..+)?$/i.test(fileName)) return true;
  if (/^Procfile(\..+)?$/i.test(fileName)) return true;
  return false;
}

interface ToolConfigFile {
  relPath: string;
  fileName: string;
  content: string;
}

const COMMON_CONFIG_DIRS = [
  '.github/workflows',
  '.github',
  '.circleci',
  '.buildkite',
  '.woodpecker',
  '.gitlab',
  '.config',
  'config',
  'deploy',
  'docker',
  'ci',
] as const;

export function collectToolConfigFiles(
  rootDir: string,
  targetDir: string = '',
  manifests: readonly string[] = [],
): ToolConfigFile[] {
  const dirs = new Set<string>(['']);
  if (targetDir) {
    let cur = targetDir;
    while (cur) {
      dirs.add(cur);
      const next = cur.includes('/') ? cur.slice(0, cur.lastIndexOf('/')) : '';
      cur = next;
    }
  }
  for (const m of manifests) {
    const d = m.includes('/') ? m.slice(0, m.lastIndexOf('/')) : '';
    dirs.add(d);
  }
  for (const sub of COMMON_CONFIG_DIRS) {
    dirs.add(sub);
    if (targetDir) dirs.add(`${targetDir}/${sub}`);
  }

  const results: ToolConfigFile[] = [];
  const seenPaths = new Set<string>();

  for (const d of dirs) {
    const absDir = d ? join(rootDir, d) : rootDir;
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      if (!isToolConfigFile(entry.name)) continue;
      const relPath = d ? `${d}/${entry.name}` : entry.name;
      if (seenPaths.has(relPath)) continue;
      seenPaths.add(relPath);
      const fullPath = join(absDir, entry.name);
      const raw = safeReadText(fullPath);
      if (!raw) continue;
      const content = withoutCommentLines(entry.name, raw);
      results.push({ relPath, fileName: entry.name, content });
    }
  }
  return results;
}

/** Dep referenced by name in a root config-file name, e.g. `xo.config.js` → dep `xo`. */
export function isConfigFileNamed(base: string, name: string): boolean {
  if (new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(name)}([^A-Za-z0-9]|$)`).test(base)) return true;
  const aliases = CONFIG_KEY_ALIASES[name];
  if (aliases) {
    for (const alias of aliases) {
      if (new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(alias)}([^A-Za-z0-9]|$)`).test(base)) return true;
    }
  }
  if (name.startsWith('@') && !name.startsWith('@types/')) {
    const unScoped = name.slice(name.indexOf('/') + 1).replace(/^eslint-plugin-?/, '').replace(/-cli$/, '');
    // Only the tool's own file (`biome.json`, `.swcrc`) counts, not any name containing the word.
    if (unScoped && !GENERIC_PACKAGE_WORDS.has(unScoped)
      && new RegExp(`^\\.?${escapeRegExp(unScoped)}(rc)?(\\.|$)`, 'i').test(base)) return true;
  }
  return false;
}

const GENERIC_PACKAGE_WORDS: ReadonlySet<string> = new Set(['cli', 'core', 'node', 'config', 'types', 'app', 'package']);

export function collectUsedNames(specs: SpecLoc[]): Set<string> {
  const names = new Set<string>();
  for (const spec of specs) {
    if (spec.text.startsWith('node:')) {
      const rest = spec.text.slice('node:'.length);
      names.add(rest.split('/')[0] ?? rest);
      names.add('node');
      continue;
    }
    const name = packageName(spec.text);
    if (name) names.add(name);
  }
  return names;
}

/**
 * Flags packages declared in root package.json `dependencies`/`devDependencies`
 * that nothing imports/requires and no script or root config file references.
 */
