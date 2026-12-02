import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import type { FileEntry, UnshitConfig } from './contracts.js';
import { createComponentSourceFile } from './core/component-script.js';
import { matchesExclude } from './core/exclude.js';

const TS_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const GENERATED_FILE_RE = /\.min\.(?:css|[cm]?js)$|\.bundle\.js$|\.(?:g|freezed|gr)\.dart$|_pb2(?:_grpc)?\.py$/i;
const READ_BATCH_SIZE = 32;
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;
const MANIFEST_NAMES = new Set([
  'package.json',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'Cargo.toml',
  'pubspec.yaml',
  'pyproject.toml',
  'angular.json',
]);
const DOCUSAURUS_CONFIG_RE = /^docusaurus\.config\.[cm]?[jt]s$/i;

/** Component formats whose script blocks can import packages but are not scanned as sources by default. */
const COMPONENT_EXTS = new Set(['.vue', '.svelte', '.astro']);
const MDX_EXTS = new Set(['.mdx', '.md']);
const SCRIPT_BLOCK_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
/** A `<script>` open tag, self-closing or not. */
const SCRIPT_TAG_RE = /<script\b((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;
const SCRIPT_SRC_RE = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const LOCAL_SPEC_RE = /^(?:\.{1,2}\/|[@~#]\/)/;

/**
 * `<script src="./x">` hands the whole of `x` to the component, so it counts as
 * re-exporting every export of `x`, the default one included. Returns that as
 * single-line statements with the offset of each tag.
 */
export function scriptSrcReferences(content: string): Array<{ index: number; statements: string }> {
  const references: Array<{ index: number; statements: string }> = [];
  for (const m of content.matchAll(SCRIPT_TAG_RE)) {
    const src = SCRIPT_SRC_RE.exec(m[1] ?? '');
    const spec = src?.[1] ?? src?.[2] ?? src?.[3];
    if (!spec || !LOCAL_SPEC_RE.test(spec)) continue;
    const quoted = JSON.stringify(spec);
    references.push({ index: m.index, statements: `export * from ${quoted};export { default } from ${quoted};` });
  }
  return references;
}

/**
 * Returns the script text of a .vue/.svelte/.astro file: every `<script>` block
 * and, for Astro, the leading `---` frontmatter. Other text is blanked so line
 * numbers stay the same.
 */
export function extractComponentScript(content: string, ext: string): { text: string; lang: 'ts' | 'js' } {
  const kept = new Array<boolean>(content.length).fill(false);
  let lang: 'ts' | 'js' = 'js';
  const keep = (start: number, end: number): void => { for (let i = start; i < end; i += 1) kept[i] = true; };
  if (ext === '.astro') {
    const fm = /^\uFEFF?\s*---\r?\n([\s\S]*?)\r?\n---/.exec(content);
    if (fm) {
      const bodyStart = fm.index + fm[0].indexOf('\n') + 1;
      keep(bodyStart, bodyStart + fm[1]!.length);
      lang = 'ts';
    }
  }
  for (const m of content.matchAll(SCRIPT_BLOCK_RE)) {
    const attrs = m[1] ?? '';
    if (/\bsrc\s*=/.test(attrs) || /\btype\s*=\s*["'](?!module|text\/javascript|text\/typescript)/i.test(attrs)) continue;
    if (/\blang\s*=\s*(?:"(?:tsx?|typescript)"|'(?:tsx?|typescript)'|tsx?\b)/i.test(attrs)) lang = 'ts';
    const bodyStart = (m.index ?? 0) + m[0].indexOf('>') + 1;
    keep(bodyStart, bodyStart + (m[2] ?? '').length);
  }
  const inserted = new Map(scriptSrcReferences(content).map((r) => [r.index, r.statements]));
  let text = '';
  for (let i = 0; i < content.length; i += 1) {
    text += inserted.get(i) ?? '';
    const ch = content[i]!;
    text += kept[i] || ch === '\n' || ch === '\r' ? ch : ' ';
  }
  return { text, lang };
}

function isValidMdxImportChunk(chunk: string): boolean {
  const sf = ts.createSourceFile('mdx-chunk.tsx', chunk, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const diags = (sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
  if (diags && diags.length > 0) return false;
  if (sf.statements.length === 0) return false;
  return sf.statements.every((stmt) =>
    (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier))
    || (ts.isExportDeclaration(stmt) && !!stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)));
}

/**
 * Extracts valid top-level ESM import/re-export statements from an MDX/MD file,
 * ignoring YAML frontmatter and fenced code blocks while preserving line numbers.
 */
export function extractMdxScript(content: string): { text: string; lang: 'ts' } {
  const lines = content.split(/\r?\n/);
  const keptLines = new Array<boolean>(lines.length).fill(false);
  let i = 0;
  // Skip YAML frontmatter at start of file.
  if (lines[0]?.replace(/^\uFEFF/, '').trim() === '---') {
    let end = 1;
    while (end < lines.length && lines[end]!.trim() !== '---') end++;
    if (end < lines.length) i = end + 1;
  }

  let fenceChar = '';
  let fenceLen = 0;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!fenceChar) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && !(fenceMatch[2] ?? '').trim()) {
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar) continue;
    if (!/^ {0,3}(?:import|export)(?:\s|[*{'"`])/.test(line)) continue;

    // Collect a possibly multi-line import/export statement.
    let end = i;
    let braceDepth = 0;
    const countBraces = (s: string): void => {
      for (const ch of s) {
        if (ch === '{') braceDepth++;
        else if (ch === '}' && braceDepth > 0) braceDepth--;
      }
    };
    countBraces(line);
    while (end + 1 < lines.length) {
      const cur = lines.slice(i, end + 1).join('\n');
      if (braceDepth === 0 && (cur.trimEnd().endsWith(';') || /\bfrom\s*["'][^"']+["']/.test(cur) || /^\s*import\s*["'][^"']+["']/.test(cur))) {
        break;
      }
      const next = lines[end + 1]!;
      if (braceDepth === 0 && (!next.trim() || /^ {0,3}(?:`{3,}|~{3,}|#|<)/.test(next))) break;
      end++;
      countBraces(next);
    }

    const chunk = lines.slice(i, end + 1).join('\n');
    if (isValidMdxImportChunk(chunk)) {
      for (let k = i; k <= end; k++) keptLines[k] = true;
    }
    i = end;
  }

  const text = lines.map((line, idx) => (keptLines[idx] ? line : ' '.repeat(line.length))).join('\n');
  return { text, lang: 'ts' };
}

function isManifest(name: string): boolean {
  return MANIFEST_NAMES.has(name) || name.startsWith('next.config.') || DOCUSAURUS_CONFIG_RE.test(name);
}

function isCompiledBundle(content: string, lines: string[]): boolean {
  return /[/*]# sourceMappingURL=/.test(content.slice(-300))
    || (content.length > 20_000 && content.length / lines.length > 300);
}

function getScriptKind(ext: string): ts.ScriptKind {
  switch (ext) {
    case '.tsx':
      return ts.ScriptKind.TSX;
    case '.jsx':
      return ts.ScriptKind.JSX;
    case '.js':
    case '.mjs':
    case '.cjs':
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

interface IgnoreRule {
  regex: RegExp;
  negated: boolean;
  directoryOnly: boolean;
}

interface IgnoreScope {
  baseDir: string;
  rules: IgnoreRule[];
}

function globSegmentToRegex(segment: string): string {
  let source = '';
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (ch === '*') {
      source += '[^/]*';
    } else if (ch === '?') {
      source += '[^/]';
    } else if (ch === '[') {
      const end = segment.indexOf(']', i + 1);
      if (end > i + 1) {
        let body = segment.slice(i + 1, end);
        if (body.startsWith('!')) body = `^${body.slice(1)}`;
        source += `[${body.replace(/\\/g, '\\\\')}]`;
        i = end;
      } else {
        source += '\\[';
      }
    } else {
      source += ch.replace(REGEX_SPECIALS, '\\$&');
    }
  }
  return source;
}

/** Compiles one .gitignore line into a matcher relative to the file's directory. */
function compileIgnoreLine(line: string): IgnoreRule | null {
  let pattern = line.trim();
  if (!pattern || pattern.startsWith('#')) return null;

  let negated = false;
  if (pattern.startsWith('!')) {
    negated = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith('\\!') || pattern.startsWith('\\#')) {
    pattern = pattern.slice(1);
  }
  const anchored = pattern.startsWith('/');
  if (anchored) pattern = pattern.slice(1);
  const directoryOnly = pattern.endsWith('/');
  if (directoryOnly) pattern = pattern.slice(0, -1);

  const segments = pattern.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0) return null;

  let source = anchored ? '' : '(?:.*/)?';
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!;
    if (segment === '**') {
      source += i === segments.length - 1 ? '.*' : '(?:[^/]+/)*';
      continue;
    }
    source += globSegmentToRegex(segment);
    if (i < segments.length - 1) source += '/';
  }
  return { regex: new RegExp(`^${source}$`), negated, directoryOnly };
}

function parseGitignore(content: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const line of lines) {
    const rule = compileIgnoreLine(line);
    if (rule) rules.push(rule);
  }
  return rules;
}

/** Deeper .gitignore scopes override shallower ones; within a scope, the last rule wins. */
function isIgnored(fullPath: string, isDirectory: boolean, scopes: IgnoreScope[]): boolean {
  let ignored = false;
  for (const scope of scopes) {
    const rel = relative(scope.baseDir, fullPath).replaceAll('\\', '/');
    if (!rel || rel === '..' || rel.startsWith('../')) continue;
    for (const rule of scope.rules) {
      if (rule.directoryOnly && !isDirectory) continue;
      if (rule.regex.test(rel)) ignored = !rule.negated;
    }
  }
  return ignored;
}

const VENDORED_DIR_RE = /(^|\/)static\/(lib|vendor)$/;

function isExcludedByConfig(rel: string, name: string, excludes: string[]): boolean {
  return VENDORED_DIR_RE.test(rel) || matchesExclude(rel, name, excludes);
}

interface WalkState {
  rootDir: string;
  config: UnshitConfig;
  includeSet: Set<string>;
  paths: string[];
  usagePaths: string[];
  manifests: string[];
  links: string[];
  ignoreScopes: IgnoreScope[];
}

const DOCUSAURUS_MD_DIR_RE = /(?:^|\/)(?:docs|blog|versioned_docs|i18n|src\/pages)(?:\/|$)/;

async function visitEntry(
  entry: Dirent,
  dir: string,
  state: WalkState,
  inDocusaurusSite: boolean,
  usageOnlyDir: boolean,
): Promise<void> {
  if (entry.name.startsWith('.') && entry.name !== '.agent') return;
  const fullPath = join(dir, entry.name);
  const rel = relative(state.rootDir, fullPath).replaceAll('\\', '/');
  const excluded = isExcludedByConfig(rel, entry.name, state.config.exclude);
  const allowDocusaurusDocs = excluded
    && inDocusaurusSite
    && entry.isDirectory()
    && entry.name === 'docs'
    && !VENDORED_DIR_RE.test(rel)
    && !matchesExclude(rel, entry.name, state.config.exclude.filter((e) => e.includes('/')));
  if (excluded && !allowDocusaurusDocs) return;
  if (isIgnored(fullPath, entry.isDirectory(), state.ignoreScopes)) return;

  if (entry.isDirectory()) {
    await walkDirectory(fullPath, state, inDocusaurusSite, usageOnlyDir || allowDocusaurusDocs);
  } else if (entry.isSymbolicLink()) {
    state.links.push(fullPath);
  } else if (entry.isFile()) {
    if (GENERATED_FILE_RE.test(entry.name)) return;
    const ext = extname(entry.name).toLowerCase();
    if (usageOnlyDir) {
      if (MDX_EXTS.has(ext) || COMPONENT_EXTS.has(ext) || TS_EXTS.has(ext)) state.usagePaths.push(fullPath);
      return;
    }
    if (isManifest(entry.name)) state.manifests.push(rel);
    if (state.includeSet.has(ext)) state.paths.push(fullPath);
    else if (COMPONENT_EXTS.has(ext) || ext === '.mdx' || (inDocusaurusSite && ext === '.md' && DOCUSAURUS_MD_DIR_RE.test(rel))) {
      state.usagePaths.push(fullPath);
    }
  }
}

async function walkDirectory(
  dir: string,
  state: WalkState,
  inDocusaurusSite = false,
  usageOnlyDir = false,
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  const gitignore = entries.find((entry) => entry.name === '.gitignore' && entry.isFile());
  let scope: IgnoreScope | undefined;
  if (gitignore) {
    const content = await readFile(join(dir, '.gitignore'), 'utf8');
    scope = { baseDir: dir, rules: parseGitignore(content) };
    state.ignoreScopes.push(scope);
  }
  const hasDocusaurusConfig = entries.some((entry) => entry.isFile() && DOCUSAURUS_CONFIG_RE.test(entry.name));
  const siteScope = inDocusaurusSite || hasDocusaurusConfig;

  try {
    for (const entry of entries) {
      await visitEntry(entry, dir, state, siteScope, usageOnlyDir);
    }
  } finally {
    if (scope) state.ignoreScopes.pop();
  }
}

export interface CollectOptions {
  /** When true, defer `ts.createSourceFile` so ASTs are not retained for all files at once. */
  lazyAst?: boolean;
  /** When provided, only collect these root-relative file paths (fast path for `--changed`). */
  onlyFiles?: Set<string>;
}

/**
 * Parses the imports of a usage-only source: a component's `<script>` blocks,
 * an MDX page's ESM statements, or a plain TS/JS file.
 */
function createSourceFileForUsageEntry(
  file: Pick<FileEntry, 'relPath' | 'ext' | 'content'>,
): ts.SourceFile | undefined {
  if (COMPONENT_EXTS.has(file.ext)) {
    const { text, lang } = extractComponentScript(file.content, file.ext);
    return ts.createSourceFile(file.relPath, text, ts.ScriptTarget.Latest, true, lang === 'ts' ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  }
  if (MDX_EXTS.has(file.ext)) {
    const { text } = extractMdxScript(file.content);
    return ts.createSourceFile(file.relPath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  }
  return TS_EXTS.has(file.ext)
    ? ts.createSourceFile(file.relPath, file.content, ts.ScriptTarget.Latest, true, getScriptKind(file.ext))
    : undefined;
}

function usageEntry(absPath: string, relPath: string, ext: string, content: string, lines: string[]): FileEntry {
  const sourceFile = createSourceFileForUsageEntry({ relPath, ext, content });
  return { absPath, relPath, ext, content, lines, sourceFile };
}

/**
 * Parses a TypeScript/JavaScript or component `<script>` AST for a single `FileEntry`.
 */
export function createSourceFileForEntry(
  file: Pick<FileEntry, 'relPath' | 'ext' | 'content'>,
): ts.SourceFile | undefined {
  if (TS_EXTS.has(file.ext)) {
    return ts.createSourceFile(file.relPath, file.content, ts.ScriptTarget.Latest, true, getScriptKind(file.ext));
  }
  if (file.ext === '.astro') return createSourceFileForUsageEntry(file);
  if (COMPONENT_EXTS.has(file.ext)) {
    return createComponentSourceFile(ts, file.relPath, file.content);
  }
  return undefined;
}

function makeFileEntry(
  absPath: string,
  relPath: string,
  ext: string,
  content: string,
  lines: string[],
  usageOnly: boolean,
  lazyAst: boolean,
): FileEntry {
  if (!lazyAst) {
    if (usageOnly) return usageEntry(absPath, relPath, ext, content, lines);
    return { absPath, relPath, ext, content, lines, sourceFile: createSourceFileForEntry({ relPath, ext, content }) };
  }
  const entry: FileEntry = { absPath, relPath, ext, content, lines };
  const build = (): ts.SourceFile | undefined => (usageOnly
    ? createSourceFileForUsageEntry({ relPath, ext, content })
    : createSourceFileForEntry({ relPath, ext, content }));
  let override: ts.SourceFile | undefined;
  let hasOverride = false;
  Object.defineProperty(entry, 'sourceFile', {
    configurable: true,
    enumerable: true,
    get() {
      return hasOverride ? override : build();
    },
    set(value: ts.SourceFile | undefined) {
      if (value === undefined) {
        hasOverride = false;
        override = undefined;
      } else {
        hasOverride = true;
        override = value;
      }
    },
  });
  return entry;
}

function isPathExcluded(rel: string, excludes: string[]): boolean {
  const parts = rel.split('/');
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (part.startsWith('.') && part !== '.agent') return true;
    const prefix = parts.slice(0, i + 1).join('/');
    if (isExcludedByConfig(prefix, part, excludes)) return true;
  }
  return false;
}

async function loadGitignoreScope(
  dir: string,
  cache: Map<string, IgnoreScope | null>,
): Promise<IgnoreScope | null> {
  if (cache.has(dir)) return cache.get(dir) ?? null;
  try {
    const content = await readFile(join(dir, '.gitignore'), 'utf8');
    const scope: IgnoreScope = { baseDir: dir, rules: parseGitignore(content) };
    cache.set(dir, scope);
    return scope;
  } catch {
    cache.set(dir, null);
    return null;
  }
}

async function isIgnoredByAncestors(
  rootDir: string,
  relPath: string,
  cache: Map<string, IgnoreScope | null>,
): Promise<boolean> {
  const parts = relPath.split('/');
  const scopes: IgnoreScope[] = [];
  let currentDir = resolve(rootDir);
  const rootScope = await loadGitignoreScope(currentDir, cache);
  if (rootScope) scopes.push(rootScope);

  for (let i = 0; i < parts.length - 1; i += 1) {
    currentDir = join(currentDir, parts[i]!);
    const dirFull = currentDir;
    if (isIgnored(dirFull, true, scopes)) return true;
    const scope = await loadGitignoreScope(dirFull, cache);
    if (scope) scopes.push(scope);
  }
  return isIgnored(resolve(rootDir, relPath), false, scopes);
}

async function collectOnlyFiles(
  rootDir: string,
  config: UnshitConfig,
  onlyFiles: Set<string>,
  includeSet: Set<string>,
): Promise<string[]> {
  const ignoreCache = new Map<string, IgnoreScope | null>();
  const paths: string[] = [];
  const rootResolved = resolve(rootDir);

  for (const rawRel of onlyFiles) {
    const rel = rawRel.replaceAll('\\', '/').replace(/^\.\//, '');
    if (!rel || rel.startsWith('../') || rel === '..') continue;
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    if (GENERATED_FILE_RE.test(name)) continue;
    const ext = extname(name).toLowerCase();
    if (!includeSet.has(ext)) continue;
    if (isPathExcluded(rel, config.exclude)) continue;
    if (await isIgnoredByAncestors(rootResolved, rel, ignoreCache)) continue;
    const absPath = resolve(rootResolved, rel);
    try {
      const st = await stat(absPath);
      if (st.isFile()) paths.push(absPath);
    } catch (err) {
      // Deleted since it was listed; anything else would silently drop it from the check.
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
    }
  }

  paths.sort();
  return paths;
}

/**
 * Walks `rootDir` respecting `config.exclude`, `config.include`, and root/nested `.gitignore`
 * files and returns matching file paths and manifest paths without reading file contents.
 */
export async function collectWorkspacePaths(
  rootDir: string,
  config: UnshitConfig,
): Promise<{ paths: string[]; manifests: string[]; usagePaths: string[]; links: string[] }> {
  const includeSet = new Set(config.include);
  const state: WalkState = {
    rootDir,
    config,
    includeSet,
    paths: [],
    usagePaths: [],
    manifests: [],
    links: [],
    ignoreScopes: [],
  };
  await walkDirectory(rootDir, state);
  state.paths.sort();
  state.usagePaths.sort();
  state.manifests.sort();
  return { paths: state.paths, manifests: state.manifests, usagePaths: state.usagePaths, links: state.links };
}

/**
 * Walks `rootDir` respecting `config.exclude`, `config.include`, and root/nested
 * `.gitignore` files, parsing TS/JS ASTs lazily when `options.lazyAst` is set.
 * Manifest paths are collected in the same readdir pass, independent of `config.include`.
 *
 * `usageSources` holds files that no rule reports on but whose imports still
 * show that a package or file is used: compiled bundles (dropped from `files`),
 * and .vue/.svelte/.astro components (parsed from their script blocks only) and
 * .mdx pages, plus a Docusaurus site's .md pages (imports only), when their
 * extension is not in `config.include`.
 */
export async function collectWorkspace(
  rootDir: string,
  config: UnshitConfig,
  options: CollectOptions = {},
): Promise<{ files: FileEntry[]; manifests: string[]; usageSources: FileEntry[]; links: string[] }> {
  const includeSet = new Set(config.include);
  let paths: string[];
  let manifests: string[] = [];
  let usagePaths: string[] = [];
  let links: string[] = [];

  if (options.onlyFiles) {
    paths = await collectOnlyFiles(rootDir, config, options.onlyFiles, includeSet);
  } else {
    ({ paths, manifests, usagePaths, links } = await collectWorkspacePaths(rootDir, config));
  }

  const lazyAst = options.lazyAst === true;
  const files: FileEntry[] = [];
  const usageSources: FileEntry[] = [];
  const all = [...paths.map((p) => ({ p, usageOnly: false })), ...usagePaths.map((p) => ({ p, usageOnly: true }))];
  for (let start = 0; start < all.length; start += READ_BATCH_SIZE) {
    const batch = all.slice(start, start + READ_BATCH_SIZE);
    const batchFiles = await Promise.all(batch.map(async ({ p: absPath, usageOnly }): Promise<{ file: FileEntry; usageOnly: boolean } | null> => {
      const content = await readFile(absPath, 'utf8');
      const lines = content.split(/\r?\n/);
      const relPath = relative(rootDir, absPath).replaceAll('\\', '/');
      const ext = extname(absPath).toLowerCase();
      if (usageOnly || isCompiledBundle(content, lines)) {
        if (!usageOnly && !TS_EXTS.has(ext)) return null;
        return { file: makeFileEntry(absPath, relPath, ext, content, lines, true, lazyAst), usageOnly: true };
      }
      return { file: makeFileEntry(absPath, relPath, ext, content, lines, false, lazyAst), usageOnly: false };
    }));
    for (const entry of batchFiles) if (entry) (entry.usageOnly ? usageSources : files).push(entry.file);
  }
  usageSources.sort((a, b) => a.relPath.localeCompare(b.relPath));

  return { files, manifests, usageSources, links };
}

/** Backward-compatible wrapper: returns only the parsed files. */
async function collectFiles(rootDir: string, config: UnshitConfig): Promise<FileEntry[]> {
  const { files } = await collectWorkspace(rootDir, config);
  return files;
}
