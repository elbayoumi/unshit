import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import type { FileEntry, Finding, Patch } from '../../contracts.js';
import type { ScanResult } from '../scanner.js';
import { createSourceFileForEntry } from '../../walker.js';
import { applyEdits, escapeRegExp, expectedManifest, removalEdits } from './manifest-json.js';
import {
  collectToolConfigFiles,
  configuredByTopLevelKey,
  isConfigFileNamed,
  commandsReference,
} from '../../detectors/deps-shared.js';
import {
  binNames,
  manifestCommands,
  mentionsToken,
  isImplicitlyRequired,
  eslintShorthandUsed,
  nodeModulesPaths,
} from '../../detectors/deps-usage.js';
import { compilesOwnStyles, peerCredited } from '../../detectors/deps-peers.js';

const RULE = 'deps/unused-dependency';
const DEP_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

export function isUnusedDependencyRule(ruleId: string): boolean {
  return ruleId === RULE;
}

const LOCKFILE_INSTALLERS: Array<[lockfile: string, command: string]> = [
  ['package-lock.json', 'npm install'],
  ['npm-shrinkwrap.json', 'npm install'],
  ['pnpm-lock.yaml', 'pnpm install'],
  ['yarn.lock', 'yarn install'],
  ['bun.lock', 'bun install'],
  ['bun.lockb', 'bun install'],
];

/**
 * Names the lockfiles that dependency removals leave stale: those in the nearest
 * directory, from each edited package.json up to the root, that has any.
 * Lockfiles are never edited here and no install is run.
 */
export function lockfileNotes(rootDir: string, patches: Patch[], dryRun: boolean): string[] {
  const notes = new Set<string>();
  for (const patch of patches) {
    if (!isUnusedDependencyRule(patch.ruleId)) continue;
    let dir = posixDirname(patch.file);
    for (;;) {
      const found = LOCKFILE_INSTALLERS
        .map(([lockfile, command]) => ({ rel: dir ? `${dir}/${lockfile}` : lockfile, command }))
        .filter(({ rel }) => existsSync(join(rootDir, rel)));
      for (const { rel, command } of found) {
        const state = dryRun
          ? 'will be out of date after `--apply` removes dependencies'
          : 'is out of date after removing dependencies';
        notes.add(`\`${rel}\` ${state}: run \`${command}\` and commit the updated lockfile.`);
      }
      if (found.length > 0 || !dir) break;
      dir = posixDirname(dir);
    }
  }
  return [...notes].sort();
}

interface UnusedDependencySkip {
  file: string;
  ruleId: string;
  line: number;
  reason: string;
}

interface UnusedDependencyPlan {
  patches: Patch[];
  skipped: UnusedDependencySkip[];
}

function posixDirname(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? '' : relPath.slice(0, idx);
}

function packageName(spec: string): string | null {
  if (!spec) return null;
  if (spec.startsWith('@')) {
    const parts = spec.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
  }
  return spec.split('/')[0] || null;
}

/** Conservative text reference check, mirroring the detector's script/config checks. */
function mentionsName(text: string, name: string): boolean {
  if (!text) return false;
  if (name.startsWith('@')) return text.includes(name);
  return new RegExp(`\\b${escapeRegExp(name)}\\b`).test(text);
}

type AddSpec = (node: ts.StringLiteralLike) => void;

function collectNodeSpecs(node: ts.Node, add: AddSpec): void {
  if (ts.isCallExpression(node)) {
    const arg0 = node.arguments[0];
    const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
    if ((isImport || isRequire) && arg0 && ts.isStringLiteralLike(arg0)) add(arg0);
  } else if (
    ts.isImportTypeNode(node)
    && ts.isLiteralTypeNode(node.argument)
    && ts.isStringLiteral(node.argument.literal)
  ) {
    add(node.argument.literal);
  }
  ts.forEachChild(node, (child) => collectNodeSpecs(child, add));
}

function collectStatementSpecs(stmt: ts.Statement, add: AddSpec): void {
  if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
    add(stmt.moduleSpecifier);
  } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
    add(stmt.moduleSpecifier);
  } else if (
    ts.isImportEqualsDeclaration(stmt)
    && ts.isExternalModuleReference(stmt.moduleReference)
    && ts.isStringLiteral(stmt.moduleReference.expression)
  ) {
    add(stmt.moduleReference.expression);
  }
}

function collectRegexSpecs(content: string, out: string[]): void {
  const patterns = [
    /\bimport\s+["']([^"'\n]+)["']/g,
    /\bfrom\s+["']([^"'\n]+)["']/g,
    /\bimport\s*\(\s*["']([^"'\n]+)["']/g,
    /\brequire\s*\(\s*["']([^"'\n]+)["']/g,
    /\/\/\/\s*<reference\s+types=["']([^"'\n]+)["']/g,
  ];
  for (const re of patterns) {
    for (const m of content.matchAll(re)) if (m[1]) out.push(m[1]);
  }
}

function specTexts(file: FileEntry): string[] {
  const out: string[] = [];
  const add: AddSpec = (node) => {
    if (node.text) out.push(node.text);
  };
  const sf = file.sourceFile ?? createSourceFileForEntry(file);
  if (sf) {
    for (const stmt of sf.statements) collectStatementSpecs(stmt, add);
    collectNodeSpecs(sf, add);
    const typeRefs = (sf as unknown as { typeReferenceDirectives?: readonly { fileName: string }[] }).typeReferenceDirectives;
    if (typeRefs) {
      for (const ref of typeRefs) if (ref.fileName) out.push(ref.fileName);
    }
  } else {
    collectRegexSpecs(file.content, out);
  }
  return out;
}

/** Package names referenced by any import form in the scanned source set. */
function usedPackageNames(scan: ScanResult): Set<string> {
  const used = new Set<string>();
  const allFiles = [...scan.files, ...(scan.usageSources ?? [])];
  for (const file of allFiles) {
    for (const spec of specTexts(file)) {
      if (spec.startsWith('node:')) {
        const rest = spec.slice('node:'.length);
        used.add(rest.split('/')[0] ?? rest);
        continue;
      }
      const name = packageName(spec);
      if (name) used.add(name);
    }
    if (/\.(?:css|scss|sass|less|vue|svelte|astro|html)$/i.test(file.relPath)) {
      for (const m of file.content.matchAll(/@(?:plugin|import|config|use|require)\s+["']([^"']+)["']/g)) {
        const name = packageName((m[1] ?? '').replace(/^~/, ''));
        if (name) used.add(name);
      }
    }
    for (const name of nodeModulesPaths(file.content)) {
      used.add(name);
    }
  }
  return used;
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function listNames(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
}

function readDeclared(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Manifest text minus dependency sections, so the key being removed is not a "reference". */
function manifestFieldsText(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    const copy: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
    for (const section of DEP_SECTIONS) delete copy[section];
    return JSON.stringify(copy);
  } catch {
    return '';
  }
}

/**
 * Re-checks references outside source imports: manifest scripts/fields, tool
 * config files in the owning package/root and CI workflow scripts. Any hit
 * means the key must be left in place.
 */
function externalReference(scan: ScanResult, ownerRel: string, name: string, used: Set<string>): string | null {
  const ownerDir = posixDirname(ownerRel);
  const pkgDirAbs = join(scan.rootDir, ownerDir);
  const bins = binNames(name, pkgDirAbs, scan.rootDir);

  for (const rel of scan.manifests ?? []) {
    const raw = readText(join(scan.rootDir, rel));
    const parsed = readDeclared(raw);
    if (parsed) {
      if (configuredByTopLevelKey(parsed, name)) {
        return `\`${name}\` configured by top-level field in ${rel}`;
      }
      const scripts = (parsed.scripts && typeof parsed.scripts === 'object' && !Array.isArray(parsed.scripts))
        ? (parsed.scripts as Record<string, unknown>)
        : {};
      if (commandsReference(manifestCommands(parsed), scripts, name, bins)) {
        return `\`${name}\` binary used by scripts in ${rel}`;
      }
    }
    const text = manifestFieldsText(raw);
    if (mentionsToken(text, name)) {
      return `\`${name}\` still referenced by ${rel} (scripts or config field)`;
    }
  }

  const toolFiles = collectToolConfigFiles(scan.rootDir, ownerDir, scan.manifests);
  const configTexts = toolFiles.map((f) => f.content);

  for (const file of toolFiles) {
    if (isConfigFileNamed(file.fileName, name)) {
      return `\`${name}\` configured by file ${file.relPath}`;
    }
    if (mentionsToken(file.content, name)) {
      const isCi = /(^|\/)(\.github\/workflows|\.circleci|\.buildkite|\.woodpecker|\.gitlab)\/|(^|\/)\.gitlab-ci\.ya?ml$/i.test(file.relPath);
      return `\`${name}\` still referenced by ${isCi ? 'CI workflow' : 'config file'} ${file.relPath}`;
    }
  }

  const ownerRaw = readText(join(scan.rootDir, ownerRel));
  const ownerParsed = readDeclared(ownerRaw) ?? {};
  const declared = new Set<string>();
  for (const s of ['dependencies', 'devDependencies'] as const) {
    const v = ownerParsed[s];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const k of Object.keys(v as object)) declared.add(k);
    }
  }
  const commands = manifestCommands(ownerParsed);
  const ownedDirs = (ownerDir ? [ownerDir] : ['', ...(scan.manifests ?? [])
    .filter((m) => /\/package\.json$/.test(m)).map((m) => m.slice(0, m.lastIndexOf('/')))])
    .map((d) => join(scan.rootDir, d));
  if (isImplicitlyRequired(name, { declared, commands, configTexts, manifest: ownerParsed, dirs: ownedDirs })) {
    return `\`${name}\` implicitly required by tooling`;
  }

  const eslintTexts = [
    ...toolFiles.filter((f) => /eslint/i.test(f.fileName)).map((f) => f.content),
    JSON.stringify(ownerParsed.eslintConfig ?? ''),
  ];
  if (eslintShorthandUsed(name, eslintTexts)) {
    return `\`${name}\` referenced by ESLint shorthand in config`;
  }

  if (compilesOwnStyles({ rootDir: scan.rootDir, pkgDirAbs, files: scan.files, manifestCache: new Map() }, name)) {
    return `\`${name}\` compiles project stylesheets`;
  }

  const peerCredit = peerCredited(
    { rootDir: scan.rootDir, pkgDirAbs, files: scan.files, manifestCache: new Map() },
    used,
    new Set([name]),
  );
  if (peerCredit.has(name)) {
    return `\`${name}\` required as a peer dependency`;
  }

  return null;
}

type SkipFn = (finding: Finding, reason: string) => void;

function skipAll(findings: Finding[], reason: string, skip: SkipFn): void {
  for (const finding of findings) skip(finding, reason);
}

function groupFindingsByFile(findings: Finding[]): Map<string, Finding[]> {
  const byFile = new Map<string, Finding[]>();
  for (const finding of findings) {
    const list = byFile.get(finding.file) ?? [];
    list.push(finding);
    byFile.set(finding.file, list);
  }
  return byFile;
}

function isDeclaredKey(declared: Record<string, unknown>, name: string): boolean {
  for (const section of ['dependencies', 'devDependencies'] as const) {
    const value = declared[section];
    if (value && typeof value === 'object' && !Array.isArray(value)
      && Object.prototype.hasOwnProperty.call(value, name)) {
      return true;
    }
  }
  return false;
}

function selectRemovable(
  scan: ScanResult,
  relPath: string,
  list: Finding[],
  declared: Record<string, unknown>,
  used: Set<string>,
  skip: SkipFn,
): Finding[] {
  const owners = list.map((f) => f.evidence.trim());
  const removable: Finding[] = [];
  for (const finding of list) {
    const name = finding.evidence.trim();
    if (!owners.includes(name) || !isDeclaredKey(declared, name)) {
      skip(finding, 'dependency key is no longer declared in package.json');
    } else if (used.has(name)) {
      skip(finding, `\`${name}\` still imported (or required) by a scanned file anywhere in the project`);
    } else {
      const external = externalReference(scan, relPath, name, used);
      if (external) skip(finding, external);
      else removable.push(finding);
    }
  }
  return removable;
}

interface ManifestPlanContext {
  scan: ScanResult;
  manifests: Set<string>;
  used: Set<string>;
  skip: SkipFn;
}

function planForManifest(relPath: string, list: Finding[], ctx: ManifestPlanContext): Patch[] {
  if (!ctx.manifests.has(relPath) || !relPath.endsWith('package.json') || relPath.includes('..')) {
    skipAll(list, 'finding does not point at a scanned package.json', ctx.skip);
    return [];
  }
  const raw = readText(join(ctx.scan.rootDir, relPath));
  if (!raw) {
    skipAll(list, 'could not read the owning package.json', ctx.skip);
    return [];
  }
  const declared = readDeclared(raw);
  if (!declared) {
    skipAll(list, 'owning package.json is not valid JSON', ctx.skip);
    return [];
  }

  const removable = selectRemovable(ctx.scan, relPath, list, declared, ctx.used, ctx.skip);
  if (removable.length === 0) return [];

  const names = [...new Set(removable.map((f) => f.evidence.trim()))];
  const editsByName = removalEdits(raw, names);
  if (!editsByName || editsByName.size === 0) {
    skipAll(removable, 'could not locate the dependency key in package.json', ctx.skip);
    return [];
  }
  const updated = applyEdits(raw, [...editsByName.values()].flat());
  try {
    const after = JSON.parse(updated);
    if (JSON.stringify(after) !== JSON.stringify(expectedManifest(raw, names))) {
      throw new Error('unexpected manifest change');
    }
  } catch {
    skipAll(removable, 'removing this key would change package.json unexpectedly', ctx.skip);
    return [];
  }

  return [...editsByName].map(([name, edits]) => ({
    file: relPath,
    ruleId: RULE,
    description: `Remove unused dependency key \`${name}\` from ${relPath}`,
    edits,
  }));
}

/**
 * Plans key removals from the owning package.json files. Every name is
 * re-checked against the current sources/manifests/configs before it is
 * scheduled, and the edited manifest must parse to the original object minus
 * exactly those keys. Nothing is written here — `runFix` owns the writes.
 */
export function planUnusedDependencyFixes(scan: ScanResult, findings: Finding[]): UnusedDependencyPlan {
  const skipped: UnusedDependencySkip[] = [];
  if (findings.length === 0) return { patches: [], skipped };

  const skip: SkipFn = (finding, reason) => {
    skipped.push({ file: finding.file, ruleId: finding.ruleId, line: finding.span.line, reason });
  };
  const ctx: ManifestPlanContext = {
    scan,
    manifests: new Set(scan.manifests ?? []),
    used: usedPackageNames(scan),
    skip,
  };
  const patches: Patch[] = [];
  for (const [relPath, list] of groupFindingsByFile(findings)) {
    patches.push(...planForManifest(relPath, list, ctx));
  }
  return { patches, skipped };
}
