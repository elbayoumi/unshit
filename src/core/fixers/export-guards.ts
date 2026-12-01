/**
 * Facts the fixer needs before touching an export that the detector reported:
 * who names it in a re-export clause, and which files a wildcard publishes.
 */
import { realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import ts from 'typescript';
import { createTsSpecResolver } from '../import-graph.js';
import { posixDirname, readManifest, wildcardTargetFiles } from '../../detectors/dead-exports/utils.js';
import type { ScanResult } from '../scanner.js';

export const LINKED_REASON = 'a symlink in the project leads to this file';

interface ExportGuards {
  /** Declaring file -> re-exported name -> the barrel that names it. */
  reexports: Map<string, Map<string, string>>;
  /** Files a `*` pattern in some package.json `exports` field may expose. */
  wildcardFiles: Set<string>;
  /** Modules sharing a path but for the extension (`x.ts`, `x.js`): tools disagree on which one a specifier loads. */
  twinFiles: Set<string>;
  /** Files a symlink in the project leads to: imports through the link are invisible to the scan. */
  linkedFiles: Set<string>;
}

export function symlinkedFiles(scan: ScanResult): Set<string> {
  const targets: string[] = [];
  for (const link of scan.links ?? []) {
    try {
      targets.push(realpathSync(link));
    } catch {
      // A dangling link leads to no file.
    }
  }
  if (targets.length === 0) return new Set();
  const root = realpathSync(scan.rootDir);
  const reached = (path: string): boolean => targets.some((target) => path === target || path.startsWith(target + sep));
  return new Set(scan.files.map((f) => f.relPath).filter((relPath) => reached(join(root, relPath))));
}

function twinModuleFiles(scan: ScanResult): Set<string> {
  const byStem = new Map<string, string[]>();
  for (const { relPath } of scan.files) {
    if (!/\.[cm]?[jt]sx?$/.test(relPath)) continue;
    const stem = relPath.replace(/(\.d)?\.[cm]?[jt]sx?$/, '');
    byStem.set(stem, [...(byStem.get(stem) ?? []), relPath]);
  }
  return new Set([...byStem.values()].filter((group) => group.length > 1).flat());
}

function wildcardExportFiles(scan: ScanResult): Set<string> {
  const exposed = new Set<string>();
  const files = new Set(scan.files.map((f) => f.relPath));
  for (const rel of new Set(['package.json', ...(scan.manifests ?? [])])) {
    if (!rel.endsWith('package.json')) continue;
    const visit = (value: unknown): void => {
      if (typeof value === 'string' && value.includes('*')) {
        for (const file of wildcardTargetFiles(files, posixDirname(rel), value)) exposed.add(file);
      } else if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') Object.values(value).forEach(visit);
    };
    visit(readManifest(scan.rootDir, rel)?.exports);
  }
  return exposed;
}

interface NamedReexport {
  target: string;
  name: string;
  barrel: string;
}

/**
 * A clause that names a member (`export { a } from './x'`, or `import { a }`
 * followed by `export { a }`) stops compiling once `a` is no longer exported.
 * `export *` names nothing, so it only forwards the names others ask it for.
 */
function reexportedNames(scan: ScanResult): Map<string, Map<string, string>> {
  const resolve = createTsSpecResolver({ rootDir: scan.rootDir, config: scan.config, files: scan.files, manifests: scan.manifests, usageSources: scan.usageSources });
  const named: NamedReexport[] = [];
  const stars = new Map<string, string[]>();
  for (const file of [...scan.files, ...(scan.usageSources ?? [])]) {
    const sf = file.sourceFile;
    if (!sf) continue;
    const targetOf = (node: ts.Expression | undefined): string | null =>
      node && ts.isStringLiteral(node) ? resolve(node.text, file).target : null;
    const imported = new Map<string, { target: string; name: string }>();
    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt)) continue;
      const target = targetOf(stmt.moduleSpecifier);
      if (!target) continue;
      const clause = stmt.importClause;
      if (clause?.name) imported.set(clause.name.text, { target, name: 'default' });
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) imported.set(el.name.text, { target, name: (el.propertyName ?? el.name).text });
      }
    }
    for (const stmt of sf.statements) {
      if (!ts.isExportDeclaration(stmt)) continue;
      const target = targetOf(stmt.moduleSpecifier);
      if (target && !stmt.exportClause) {
        stars.set(file.relPath, [...(stars.get(file.relPath) ?? []), target]);
        continue;
      }
      if (!stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) continue;
      for (const el of stmt.exportClause.elements) {
        const local = (el.propertyName ?? el.name).text;
        const ref = stmt.moduleSpecifier ? (target ? { target, name: local } : undefined) : imported.get(local);
        if (ref) named.push({ ...ref, barrel: file.relPath });
      }
    }
  }
  const guarded = new Map<string, Map<string, string>>();
  for (let next = named.pop(); next; next = named.pop()) {
    const { target, name, barrel } = next;
    const names = guarded.get(target) ?? new Map<string, string>();
    if (names.has(name)) continue;
    guarded.set(target, names.set(name, barrel));
    for (const through of stars.get(target) ?? []) named.push({ target: through, name, barrel });
  }
  return guarded;
}

/** Why no export of this file may be removed, if anything rules out the whole file. */
export function exportBlocker(guards: ExportGuards, relPath: string): string | undefined {
  if (guards.wildcardFiles.has(relPath)) return 'package.json exports wildcard may expose this file';
  if (guards.twinFiles.has(relPath)) return 'another module differs only by extension, so an import may load either one';
  if (guards.linkedFiles.has(relPath)) return LINKED_REASON;
  return undefined;
}

export function exportGuards(scan: ScanResult): ExportGuards {
  return { reexports: reexportedNames(scan), wildcardFiles: wildcardExportFiles(scan), twinFiles: twinModuleFiles(scan), linkedFiles: symlinkedFiles(scan) };
}
