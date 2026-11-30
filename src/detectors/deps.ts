import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Detector, DetectorContext, FileEntry, Finding } from '../contracts.js';
import {
  collectModuleSpecs, collectModuleSpecsFromContext, collectUsedNames,
  isBareSpec, isCommonTooling, isConfigFileNamed, keyLine, packageName,
  readJson, safeReadText, safeReaddirNames, commandsReference,
} from './deps-shared.js';
import {
  binNames, eslintShorthandUsed, isImplicitlyRequired, manifestCommands,
  mentionsString, mentionsToken, sharedConfigTexts, withoutCommentLines,
  nodeModulesPaths,
} from './deps-usage.js';
import { compilesOwnStyles, peerCredited, type ManifestCache } from './deps-peers.js';

/* ------------------------------------------------------------------ *
 * Package.json top-level config keys
 *
 * A dependency counts as used when its exact package name — or, for
 * known tools, the documented top-level config key — appears as a
 * top-level key of the package.json that declares it. Exact key match
 * only, no substring matching. In a monorepo a matching key in the
 * root package.json also counts; keys in unrelated workspace packages
 * do not.
 * ------------------------------------------------------------------ */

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

function hasTopLevelKey(pkg: Record<string, unknown>, key: string): boolean {
  if (STANDARD_PACKAGE_FIELDS.has(key)) return false;
  return Object.prototype.hasOwnProperty.call(pkg, key);
}

/** A `@types/x` package counts as unused when `x` itself is unused in the same package. */
function addUnusedTypes(deps: Map<string, unknown>, unusedRuntime: Set<string>, used: Set<string>): void {
  for (const name of deps.keys()) {
    if (!name.startsWith('@types/') || name === '@types/node') continue;
    const base = name.slice('@types/'.length);
    const runtime = base.includes('__') ? `@${base.replace('__', '/')}` : base;
    if (unusedRuntime.has(runtime) && !used.has(name)) unusedRuntime.add(name);
  }
}

/** True when `name` (or a documented config-key alias for it) is an exact top-level key of `pkg`. */
function configuredByTopLevelKey(pkg: Record<string, unknown>, name: string): boolean {
  if (hasTopLevelKey(pkg, name)) return true;
  const aliases = CONFIG_KEY_ALIASES[name];
  if (aliases) {
    for (const key of aliases) if (hasTopLevelKey(pkg, key)) return true;
  }
  return false;
}

export const unusedDependencyDetector: Detector = {
  id: 'deps/unused-dependency',
  category: 'dead-code',
  tier: 'structural',
  severity: 'warn',
  scope: 'project',
  description: 'Flags packages in package.json dependencies/devDependencies that nothing imports, requires or runs via scripts or references in configs such as CI workflows.',
  detect(ctx: DetectorContext): Finding[] {
    if (!existsSync(join(ctx.rootDir, 'package.json'))) return [];
    const pkgCache = new Map<string, boolean>();
    const hasPkg = (dir: string): boolean => {
      let v = pkgCache.get(dir);
      if (v === undefined) { v = existsSync(join(ctx.rootDir, dir, 'package.json')); pkgCache.set(dir, v); }
      return v;
    };
    const ownerOf = (relPath: string): string => {
      const parts = relPath.split('/').slice(0, -1);
      for (let i = parts.length; i > 0; i--) {
        const dir = parts.slice(0, i).join('/');
        if (hasPkg(dir)) return dir;
      }
      return '';
    };
    const buildGroups = (): Map<string, FileEntry[]> => {
      const groups = new Map<string, FileEntry[]>();
      for (const file of [...ctx.files, ...(ctx.usageSources ?? [])]) {
        if (/(^|\/)(docs|fixtures|__fixtures__|examples)\//.test(file.relPath)) continue;
        const owner = ownerOf(file.relPath);
        const list = groups.get(owner) ?? [];
        list.push(file);
        groups.set(owner, list);
      }
      return groups;
    };
    const groups = buildGroups();
    const manifestCache: ManifestCache = new Map();
    const usageOnly = new Set<FileEntry>(ctx.usageSources ?? []);
    // Every file counts as an importer, including those in directories that are not reported on.
    const importedByDir = new Map<string, Set<string>>();
    for (const file of [...ctx.files, ...(ctx.usageSources ?? [])]) {
      const owner = ownerOf(file.relPath);
      const names = importedByDir.get(owner) ?? new Set<string>();
      // `node:test` is the built-in module, never the `test` package.
      const specs = collectModuleSpecsFromContext({ ...ctx, files: [file] }).filter((spec) => !spec.text.startsWith('node:'));
      for (const name of collectUsedNames(specs)) names.add(name);
      for (const name of nodeModulesPaths(file.content)) names.add(name);
      importedByDir.set(owner, names);
    }
    const manifests = new Map<string, Record<string, unknown>>();
    for (const dir of new Set<string>(['', ...importedByDir.keys()])) {
      const manifest = readJson(ctx.rootDir, dir ? `${dir}/package.json` : 'package.json');
      if (manifest) manifests.set(dir, manifest);
    }
    const workspaces = new Map<string, string>();
    for (const [dir, manifest] of manifests) {
      if (dir && typeof manifest.name === 'string') workspaces.set(manifest.name, join(ctx.rootDir, dir));
    }
    const declares = (dir: string, name: string): boolean => {
      const manifest = manifests.get(dir);
      return manifest !== undefined && (['dependencies', 'devDependencies', 'optionalDependencies'] as const)
        .some((section) => Object.hasOwn((manifest[section] ?? {}) as object, name));
    };
    /** The package a use in `dir` resolves to: the nearest one, up to the root, that declares `name`. */
    const providerOf = (dir: string, name: string): string | null => {
      for (let current = dir; ; current = current.includes('/') ? current.slice(0, current.lastIndexOf('/')) : '') {
        if (declares(current, name)) return current;
        if (current === '') return null;
      }
    };
    // An import no ancestor declares may be served by any package that does, so it counts for all of them.
    const importedFrom = (dir: string, name: string): boolean => {
      for (const [importer, names] of importedByDir) {
        if (!names.has(name)) continue;
        // A package importing its own name says nothing about those that depend on it.
        if (importer !== dir && manifests.get(importer)?.name === name) continue;
        const provider = providerOf(importer, name);
        if (importer === dir || provider === dir || provider === null) return true;
      }
      return false;
    };
    /** A command in another package that falls back to this one's copy. */
    const commandFrom = (dir: string, name: string, bins: readonly string[]): boolean => {
      for (const [other, manifest] of manifests) {
        if (other === dir || providerOf(other, name) !== dir) continue;
        if (commandsReference(manifestCommands(manifest), (manifest.scripts ?? {}) as Record<string, unknown>, name, bins)) return true;
      }
      return false;
    };
    const workflowTexts = (): string[] => {
      const out: string[] = [];
      try {
        for (const entry of readdirSync(join(ctx.rootDir, '.github', 'workflows'), { withFileTypes: true })) {
          if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) out.push(withoutCommentLines(entry.name, safeReadText(join(ctx.rootDir, '.github', 'workflows', entry.name))));
        }
      } catch { /* no workflows */ }
      return out;
    };
    const workflows = workflowTexts();
    const packageDeps = (pkg: Record<string, unknown>): Map<string, unknown> => {
      const deps = new Map<string, unknown>();
      for (const section of ['dependencies', 'devDependencies'] as const) {
        const value = pkg[section];
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          for (const [name, version] of Object.entries(value as Record<string, unknown>)) deps.set(name, version);
        }
      }
      return deps;
    };
    const rootPkg = readJson(ctx.rootDir, 'package.json');
    const unusedInDir = (dir: string, pkg: Record<string, unknown>, files: FileEntry[], deps: Map<string, unknown>, root: Record<string, unknown> | null): Set<string> => {
      const used = new Set([...deps.keys()].filter((name) => importedFrom(dir, name)));
      const scripts = (pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)) ? pkg.scripts as Record<string, unknown> : {};
      const commands = manifestCommands(pkg);
      const pkgDirAbs = join(ctx.rootDir, dir);
      const dirFiles = safeReaddirNames(pkgDirAbs);
      const configNames = dirFiles.filter((f) => /(config|rc)(\.|$)/i.test(f) && !f.endsWith('.lock'));
      const ownConfigTexts = configNames.map((f) => withoutCommentLines(f, safeReadText(join(pkgDirAbs, f))));
      const configTexts = [...ownConfigTexts, ...sharedConfigTexts(ownConfigTexts, workspaces)];
      const eslintTexts = [
        ...configTexts.filter((_, i) => /eslint/i.test(configNames[i] ?? '')),
        JSON.stringify(pkg.eslintConfig ?? ''),
      ];
      const declared = new Set(deps.keys());
      const unusedRuntime = new Set<string>();
      const otherFileTexts = files.filter((f) => !usageOnly.has(f) && !/(^|\/)package\.json$/.test(f.relPath)).map((f) => f.content);
      const ownedManifests = (ctx.manifests ?? []).filter((m) => ownerOf(m) === dir && !/(^|\/)package\.json$/.test(m));
      const manifestTexts = ownedManifests.map((m) => safeReadText(join(ctx.rootDir, m)));
      const configured = (name: string): boolean =>
        configuredByTopLevelKey(pkg, name) || (dir !== '' && root !== null && configuredByTopLevelKey(root, name));
      const referencedElsewhere = (name: string): boolean =>
        configTexts.some((t) => mentionsToken(t, name))
        || workflows.some((t) => mentionsToken(t, name))
        || otherFileTexts.some((t) => mentionsString(t, name))
        || manifestTexts.some((t) => mentionsToken(t, name));
      for (const name of deps.keys()) {
        if (isCommonTooling(name) || name.startsWith('@types/')) continue;
        if (used.has(name)) continue;
        const bins = binNames(name, pkgDirAbs, ctx.rootDir);
        if (commandsReference(commands, scripts, name, bins) || commandFrom(dir, name, bins)) continue;
        if (isImplicitlyRequired(name, { declared, commands, configTexts })) continue;
        if (eslintShorthandUsed(name, eslintTexts)) continue;
        if (compilesOwnStyles({ rootDir: ctx.rootDir, pkgDirAbs, files, manifestCache }, name)) continue;
        if (configured(name)) continue;
        if (dirFiles.some((f) => isConfigFileNamed(f, name))) continue;
        if (referencedElsewhere(name)) continue;
        unusedRuntime.add(name);
      }
      // A dependency that a used dependency needs as a peer is in use. Repeat
      // until stable: crediting one package can make its own peers needed.
      // A package credited only as a peer is not used by this package's own
      // code, so its @types package still counts as unused (unless that is a
      // peer too, which the second pass credits).
      const peerOnly = new Set<string>();
      const creditPeers = (): void => {
        for (;;) {
          const providers = [...deps.keys()].filter((n) => !unusedRuntime.has(n));
          const credited = peerCredited({ rootDir: ctx.rootDir, pkgDirAbs, files, manifestCache }, providers, new Set(unusedRuntime));
          if (credited.size === 0) return;
          for (const name of credited) { unusedRuntime.delete(name); peerOnly.add(name); }
        }
      };
      creditPeers();
      const typesUnused = new Set([...unusedRuntime, ...peerOnly]);
      addUnusedTypes(deps, typesUnused, used);
      for (const name of typesUnused) if (name.startsWith('@types/') && !peerOnly.has(name)) unusedRuntime.add(name);
      creditPeers();
      return unusedRuntime;
    };
    const findings: Finding[] = [];
    const scanDir = (dir: string): void => {
      const rel = dir ? `${dir}/package.json` : 'package.json';
      const pkg = readJson(ctx.rootDir, rel);
      if (!pkg) return;
      const files = groups.get(dir) ?? [];
      if (dir && files.length === 0) return;
      const deps = packageDeps(pkg);
      if (deps.size === 0) return;
      const text = safeReadText(join(ctx.rootDir, rel));
      const unusedRuntime = unusedInDir(dir, pkg, files, deps, rootPkg);
      for (const name of deps.keys()) {
        if (!unusedRuntime.has(name)) continue;
        const pos = keyLine(text, name);
        if (!pos) continue;
        findings.push({
          ruleId: this.id, category: 'dead-code', tier: 'structural', severity: 'warn', fixability: 'manual',
          confidence: workspaces.has(name) ? 0.7 : 0.85, file: rel, span: pos,
          message: `Dependency \`${name}\` is never imported, required or referenced by name in scripts${dir ? ` of ${dir}` : ''}.`,
          evidence: name,
        });
      }
    };
    for (const dir of new Set<string>(['', ...groups.keys()])) scanDir(dir);
    return findings;
  },
};

/* ------------------------------------------------------------------ *
 * deps/unlisted-dependency
 * ------------------------------------------------------------------ */

function declaredNames(pkg: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const) {
    const value = pkg[section];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const name of Object.keys(value as Record<string, unknown>)) names.add(name);
    }
  }
  return names;
}

function tsconfigAliasKeys(rootDir: string): Set<string> {
  const pkg = readJson(rootDir, 'tsconfig.json');
  const compilerOptions = pkg?.compilerOptions;
  const paths = compilerOptions && typeof compilerOptions === 'object'
    ? (compilerOptions as Record<string, unknown>).paths
    : null;
  const keys = new Set<string>();
  if (paths && typeof paths === 'object') for (const key of Object.keys(paths)) keys.add(key);
  return keys;
}

function isTsconfigAlias(spec: string, keys: Set<string>): boolean {
  for (const key of keys) {
    if (key.endsWith('*')) {
      if (spec.startsWith(key.slice(0, -1))) return true;
    } else if (spec === key) {
      return true;
    }
  }
  return false;
}

function isBareImportSpec(spec: string, aliases: Set<string>): boolean {
  if (!isBareSpec(spec)) return false;
  return !isTsconfigAlias(spec, aliases);
}

function unlistedSpecName(
  specText: string,
  aliases: Set<string>,
  rootDeclared: Set<string>,
  fileDeclared: Set<string>,
  workspaceNames: Set<string>,
  projectName: string | null,
): string | null {
  if (!isBareImportSpec(specText, aliases)) return null;
  const name = packageName(specText);
  if (!name) return null;
  if (rootDeclared.has(name) || fileDeclared.has(name)) return null;
  if (workspaceNames.has(name) || (projectName && name === projectName)) return null;
  if (name.startsWith('@types/')) return null;
  if (name === '@std' || name.startsWith('@std/')) return null;
  if (fileDeclared.has(`@types/${name}`) || rootDeclared.has(`@types/${name}`)) return null;
  return name;
}

/**
 * Flags bare import specifiers whose package name is not declared in the root
 * package.json (dependencies, devDependencies, peerDependencies, optionalDependencies).
 */
export const unlistedDependencyDetector: Detector = {
  id: 'deps/unlisted-dependency',
  category: 'dead-code',
  tier: 'structural',
  severity: 'warn',
  scope: 'project',
  description: 'Flags bare import specifiers whose package is not declared in package.json.',
  detect(ctx: DetectorContext): Finding[] {
    const pkgPath = join(ctx.rootDir, 'package.json');
    if (!existsSync(pkgPath)) return [];
    const pkg = readJson(ctx.rootDir, 'package.json');
    if (!pkg) return [];

    const rootDeclared = declaredNames(pkg);
    const workspaceNames = new Set<string>();
    const nearestCache = new Map<string, Set<string>>();
    const declaredFor = (relPath: string): Set<string> => {
      const parts = relPath.split('/').slice(0, -1);
      for (let i = parts.length; i > 0; i--) {
        const dir = parts.slice(0, i).join('/');
        let cached = nearestCache.get(dir);
        if (!cached) {
          const sub = readJson(ctx.rootDir, `${dir}/package.json`);
          cached = new Set<string>();
          if (sub) {
            if (typeof sub.name === 'string') workspaceNames.add(sub.name);
            for (const n of declaredNames(sub)) cached.add(n);
            cached.add('\0pkg');
          }
          nearestCache.set(dir, cached);
        }
        if (cached.has('\0pkg')) return cached;
      }
      return rootDeclared;
    };
    const projectName = typeof pkg.name === 'string' ? pkg.name : null;
    for (const file of ctx.files) declaredFor(file.relPath);
    const aliases = tsconfigAliasKeys(ctx.rootDir);

    const findings: Finding[] = [];
    const seen = new Set<string>();
    for (const file of ctx.files) {
      if (/(^|\/)(docs|fixtures|__fixtures__|examples)\//.test(file.relPath)) continue;
      for (const spec of collectModuleSpecs(file)) {
        const name = unlistedSpecName(spec.text, aliases, rootDeclared, declaredFor(file.relPath), workspaceNames, projectName);
        if (!name) continue;
        const key = `${file.relPath}|${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({
          ruleId: this.id, category: 'dead-code', tier: 'structural', severity: 'warn', fixability: 'manual',
          confidence: 0.85, file: file.relPath, span: { line: spec.line, column: spec.column },
          message: `Import of unlisted package \`${name}\` — add it to package.json dependencies/devDependencies.`,
          evidence: `import '${spec.text}'`,
        });
      }
    }
    return findings;
  },
};
