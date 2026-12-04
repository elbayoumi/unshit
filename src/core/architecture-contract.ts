import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DetectorContext, FileEntry, Severity } from '../contracts.js';
import type { buildImportGraph } from './import-graph.js';
import { manifestInfo } from './project-manifests.js';
import { basenameOf, normalizeRelPath, toSegments } from './project-paths.js';

type ImportGraph = ReturnType<typeof buildImportGraph>;

export type StructuralFamily = 'flat' | 'layer-based' | 'feature-based' | 'directional-layered';
export type StructuralPreset = 'flat' | 'mvc-layered' | 'feature-modular' | 'clean-hexagonal' | 'fsd' | 'atomic-ui';
export type ArchDocStatus = 'missing' | 'prose-only' | 'contract' | 'invalid-contract';

export interface ArchDriftViolation {
  fromFile: string;
  toFile: string;
  fromLayer: string;
  toLayer: string;
  severity: Severity;
  reason: string;
  package?: string;
}

export interface ParsedArchContract {
  pattern?: string;
  ranks?: Record<string, number>;
  allow?: Array<[string, string]>;
  deny?: Array<[string, string]>;
}

export interface ArchitectureCoverage {
  internalSpecs: number;
  resolved: number;
  resolvedRatio: number;
}

export interface PackageArchitectureAssessment {
  package: string;
  family: StructuralFamily;
  preset: StructuralPreset;
  docStatus: ArchDocStatus;
  docPath?: string;
  fileCount: number;
  coverage: ArchitectureCoverage;
  driftCount: number;
  violations: ArchDriftViolation[];
}

export interface ArchitectureAssessment {
  family: StructuralFamily;
  preset: StructuralPreset;
  docStatus: ArchDocStatus;
  docPath?: string;
  driftCount: number;
  violations: ArchDriftViolation[];
  packages?: PackageArchitectureAssessment[];
  coverage: ArchitectureCoverage;
  incompleteScopes: string[];
  violationCounts: Record<Severity, number>;
  advice?: string;
}

interface PresetSpec {
  family: StructuralFamily;
  preset: StructuralPreset;
  ranks: Record<string, number>;
  minMatchedLayers: number;
}

const PRESETS: PresetSpec[] = [
  {
    family: 'directional-layered',
    preset: 'fsd',
    ranks: { shared: 0, entities: 1, features: 2, widgets: 3, pages: 4, app: 5 },
    minMatchedLayers: 3,
  },
  {
    family: 'directional-layered',
    preset: 'clean-hexagonal',
    ranks: { domain: 0, entities: 0, application: 1, usecases: 1, infrastructure: 2, adapters: 2, presentation: 2, data: 2 },
    minMatchedLayers: 2,
  },
  {
    family: 'directional-layered',
    preset: 'atomic-ui',
    ranks: { atoms: 0, molecules: 1, organisms: 2, templates: 3, pages: 4 },
    minMatchedLayers: 3,
  },
  {
    family: 'layer-based',
    preset: 'mvc-layered',
    ranks: { models: 0, repositories: 1, services: 2, controllers: 3, routes: 4 },
    minMatchedLayers: 2,
  },
  {
    family: 'feature-based',
    preset: 'feature-modular',
    ranks: { core: 0, shared: 0, utils: 0, features: 1, featuers: 1, modules: 1, domains: 1, contexts: 1 },
    minMatchedLayers: 2,
  },
];

const ARCH_DOC_CANDIDATES = ['ARCHITECTURE.md', 'docs/architecture.md', 'docs/ARCHITECTURE.md'];
const FENCED_CONTRACT_RE = /```unshit-arch\s*\n([\s\S]*?)\n```/;
const SUBPACKAGE_MANIFEST_NAMES = ['package.json', 'pubspec.yaml', 'Cargo.toml', 'pyproject.toml', 'go.mod'] as const;
const POLYGLOT_PACKAGE_MANIFESTS = new Set(['pubspec.yaml', 'cargo.toml', 'pyproject.toml', 'go.mod']);
const ROOT_WORKSPACE_FILES = ['package.json', 'pnpm-workspace.yaml', 'lerna.json'] as const;
const IGNORED_MANIFEST_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'target', '.dart_tool', 'venv', '.venv']);

function normalizePrefix(prefix?: string): string | undefined {
  if (!prefix) return undefined;
  const cleaned = normalizeRelPath(prefix).replace(/\/+$/, '');
  return cleaned && cleaned !== '.' ? cleaned : undefined;
}

function stripPackagePrefix(relPath: string, prefix?: string): string {
  const norm = normalizeRelPath(relPath);
  const cleanPrefix = normalizePrefix(prefix);
  if (cleanPrefix && norm.startsWith(`${cleanPrefix}/`)) {
    return norm.slice(cleanPrefix.length + 1);
  }
  return norm;
}

function extractSegments(relPath: string, prefix?: string): string[] {
  return stripPackagePrefix(relPath, prefix).toLowerCase().split('/').slice(0, -1);
}

export function inferStructuralPreset(files: FileEntry[]): {
  family: StructuralFamily;
  preset: StructuralPreset;
  ranks: Record<string, number>;
} {
  const segmentCounts = new Map<string, number>();
  for (const file of files) {
    for (const seg of extractSegments(file.relPath)) {
      segmentCounts.set(seg, (segmentCounts.get(seg) ?? 0) + 1);
    }
  }

  let best: PresetSpec | null = null;
  let bestScore = 0;
  for (const spec of PRESETS) {
    const matchedKeys = Object.keys(spec.ranks).filter((k) => (segmentCounts.get(k) ?? 0) > 0);
    // Distinct rank levels matched avoids confusing e.g. `domain` + `entities` (same rank 0) for 2 layers.
    const distinctRanks = new Set(matchedKeys.map((k) => spec.ranks[k]));
    if (distinctRanks.size < spec.minMatchedLayers) continue;
    const score = matchedKeys.reduce((acc, k) => acc + (segmentCounts.get(k) ?? 0), 0) + distinctRanks.size * 10;
    if (score > bestScore) {
      bestScore = score;
      best = spec;
    }
  }

  if (!best) {
    return { family: 'flat', preset: 'flat', ranks: {} };
  }
  return { family: best.family, preset: best.preset, ranks: best.ranks };
}

export async function inspectArchitectureDoc(rootDir: string): Promise<{
  status: ArchDocStatus;
  docPath?: string;
  contract?: ParsedArchContract;
  error?: string;
}> {
  for (const rel of ARCH_DOC_CANDIDATES) {
    const abs = join(rootDir, rel);
    if (!existsSync(abs)) continue;
    const content = await readFile(abs, 'utf8');
    const match = content.match(FENCED_CONTRACT_RE);
    if (!match) {
      return { status: 'prose-only', docPath: rel };
    }
    try {
      const parsed = JSON.parse(match[1]!) as ParsedArchContract;
      if (!parsed || typeof parsed !== 'object') {
        return { status: 'invalid-contract', docPath: rel, error: 'Contract must be a JSON object.' };
      }
      return { status: 'contract', docPath: rel, contract: parsed };
    } catch (err) {
      return {
        status: 'invalid-contract',
        docPath: rel,
        error: err instanceof Error ? err.message : 'Invalid JSON in ```unshit-arch block.',
      };
    }
  }
  return { status: 'missing' };
}

function classifyFileLayer(
  relPath: string,
  ranks: Record<string, number>,
  packagePrefix?: string,
): { layer: string; rank: number } | null {
  const segments = extractSegments(relPath, packagePrefix);
  for (const seg of segments) {
    if (Object.prototype.hasOwnProperty.call(ranks, seg)) {
      return { layer: seg, rank: ranks[seg]! };
    }
  }
  return null;
}

export function evaluateRankDag(
  graph: ImportGraph,
  ranks: Record<string, number>,
  severity: Severity,
  contract?: ParsedArchContract,
  options?: { edges?: ImportGraph['edges']; packagePrefix?: string },
): ArchDriftViolation[] {
  const violations: ArchDriftViolation[] = [];
  const allowSet = new Set((contract?.allow ?? []).map(([a, b]) => `${a.toLowerCase()}->${b.toLowerCase()}`));
  const denySet = new Set((contract?.deny ?? []).map(([a, b]) => `${a.toLowerCase()}->${b.toLowerCase()}`));
  const edges = options?.edges ?? graph.edges;
  const packagePrefix = normalizePrefix(options?.packagePrefix);

  for (const { from: fromFile, to: toFile } of edges) {
    const fromCls = classifyFileLayer(fromFile, ranks, packagePrefix);
    const toCls = classifyFileLayer(toFile, ranks, packagePrefix);
    if (!fromCls || !toCls) continue;

    const edgeKey = `${fromCls.layer}->${toCls.layer}`;
    if (denySet.has(edgeKey)) {
      violations.push({
        fromFile,
        toFile,
        fromLayer: fromCls.layer,
        toLayer: toCls.layer,
        severity,
        reason: `Explicitly denied by architecture contract (${fromCls.layer} -> ${toCls.layer}).`,
        ...(packagePrefix ? { package: packagePrefix } : {}),
      });
      continue;
    }

    if (fromCls.rank < toCls.rank && !allowSet.has(edgeKey)) {
      violations.push({
        fromFile,
        toFile,
        fromLayer: fromCls.layer,
        toLayer: toCls.layer,
        severity,
        reason: `Lower-rank layer "${fromCls.layer}" (rank ${fromCls.rank}) imports higher-rank "${toCls.layer}" (rank ${toCls.rank}).`,
        ...(packagePrefix ? { package: packagePrefix } : {}),
      });
    }
  }

  return violations.sort((a, b) => a.fromFile.localeCompare(b.fromFile) || a.toFile.localeCompare(b.toFile));
}

function ownerPackageOf(relPath: string, descPackages: string[]): string | null {
  const norm = normalizeRelPath(relPath);
  for (const pkg of descPackages) {
    if (norm.startsWith(`${pkg}/`)) return pkg;
  }
  return null;
}

function collectCandidateManifests(rootDir: string, files: FileEntry[], manifests?: string[]): string[] {
  const found = new Set<string>();
  for (const raw of manifests ?? []) {
    const norm = normalizeRelPath(raw);
    if (norm) found.add(norm);
  }

  const probeNames = manifests === undefined
    ? SUBPACKAGE_MANIFEST_NAMES
    : (['go.mod', 'lerna.json'] as const);
  if (manifests === undefined) {
    for (const name of ROOT_WORKSPACE_FILES) {
      if (existsSync(join(rootDir, name))) found.add(name);
    }
  } else if (existsSync(join(rootDir, 'lerna.json'))) {
    found.add('lerna.json');
  }

  const checkedDirs = new Set<string>();
  for (const file of files) {
    const segs = toSegments(file.relPath).slice(0, -1);
    for (let i = 1; i <= segs.length; i += 1) {
      const prefixSegs = segs.slice(0, i);
      if (prefixSegs.some((seg) => IGNORED_MANIFEST_DIRS.has(seg))) break;
      const dir = prefixSegs.join('/');
      if (checkedDirs.has(dir)) continue;
      checkedDirs.add(dir);
      for (const name of probeNames) {
        if (existsSync(join(rootDir, dir, name))) found.add(`${dir}/${name}`);
      }
    }
  }

  return [...found];
}

function discoverSubpackages(rootDir: string, files: FileEntry[], manifests?: string[]): string[] {
  const allManifests = collectCandidateManifests(rootDir, files, manifests);
  const ctx = {
    rootDir,
    config: {} as DetectorContext['config'],
    files,
    manifests: allManifests,
  };
  const pkgDirs = new Set(manifestInfo(ctx).packages.map((p) => normalizePrefix(p)).filter((p): p is string => Boolean(p)));

  for (const relPath of allManifests) {
    const segs = toSegments(relPath);
    const base = basenameOf(relPath).toLowerCase();
    if (!POLYGLOT_PACKAGE_MANIFESTS.has(base)) continue;
    const dirSegs = segs.slice(0, -1);
    if (dirSegs.length === 0 || dirSegs.some((seg) => IGNORED_MANIFEST_DIRS.has(seg))) continue;
    const dir = normalizePrefix(dirSegs.join('/'));
    if (dir) pkgDirs.add(dir);
  }

  const descAll = [...pkgDirs].sort((a, b) => b.length - a.length || a.localeCompare(b));
  const active = new Set<string>();
  for (const file of files) {
    const owner = ownerPackageOf(file.relPath, descAll);
    if (owner) active.add(owner);
  }
  return [...active].sort((a, b) => a.localeCompare(b));
}

type DocInspection = Awaited<ReturnType<typeof inspectArchitectureDoc>>;

function resolveEffectiveDoc(rootDoc: DocInspection, localDoc: DocInspection, pkg?: string): DocInspection {
  if (!pkg) return rootDoc;
  const scopedDoc: DocInspection = localDoc.docPath
    ? { ...localDoc, docPath: `${pkg}/${localDoc.docPath}` }
    : localDoc;
  if (scopedDoc.status === 'contract' || scopedDoc.status === 'invalid-contract') {
    return scopedDoc;
  }
  if (rootDoc.status === 'contract') {
    return rootDoc;
  }
  return scopedDoc;
}

function ranksForAssessment(
  inferredRanks: Record<string, number>,
  contract?: ParsedArchContract,
): Record<string, number> {
  if (contract?.ranks) return contract.ranks;
  if (contract?.pattern) {
    const matched = PRESETS.find((spec) => spec.preset === contract.pattern);
    if (matched) return matched.ranks;
  }
  return inferredRanks;
}

const MIN_RESOLVED_RATIO = 0.8;

function coverageFor(files: FileEntry[], graph: ImportGraph): ArchitectureCoverage {
  let internalSpecs = 0;
  let resolved = 0;
  for (const file of files) {
    const counts = graph.coverageBySource.get(file.relPath);
    if (!counts) continue;
    internalSpecs += counts.internalSpecs;
    resolved += counts.resolved;
  }
  return { internalSpecs, resolved, resolvedRatio: internalSpecs ? resolved / internalSpecs : 1 };
}

function countViolations(violations: ArchDriftViolation[]): Record<Severity, number> {
  const counts = { error: 0, warn: 0, info: 0 };
  for (const violation of violations) counts[violation.severity]++;
  return counts;
}

function assessGroup(
  files: FileEntry[],
  edges: ImportGraph['edges'],
  graph: ImportGraph,
  resolvedRatio: number,
  rootDoc: DocInspection,
  localDoc: DocInspection,
  pkg?: string,
): {
  inferred: ReturnType<typeof inferStructuralPreset>;
  localDoc: DocInspection;
  effectiveDoc: DocInspection;
  violations: ArchDriftViolation[];
} {
  const strippedFiles = pkg
    ? files.map((file) => ({ ...file, relPath: stripPackagePrefix(file.relPath, pkg) }))
    : files;
  const inferred = inferStructuralPreset(strippedFiles);
  const effectiveDoc = resolveEffectiveDoc(rootDoc, localDoc, pkg);
  const effectiveRanks = ranksForAssessment(inferred.ranks, effectiveDoc.contract);
  const hasExplicitContract = effectiveDoc.status === 'contract'
    && Boolean(effectiveDoc.contract?.ranks || effectiveDoc.contract?.deny);
  const driftSeverity: Severity = hasExplicitContract ? 'error' : 'info';
  const canAssessEdges = resolvedRatio >= MIN_RESOLVED_RATIO && Object.keys(effectiveRanks).length > 0;
  const violations = canAssessEdges
    ? evaluateRankDag(graph, effectiveRanks, driftSeverity, effectiveDoc.contract, { edges, packagePrefix: pkg })
    : [];

  return {
    inferred,
    localDoc: pkg && localDoc.docPath ? { ...localDoc, docPath: `${pkg}/${localDoc.docPath}` } : localDoc,
    effectiveDoc,
    violations,
  };
}

function buildSingleAdvice(doc: DocInspection, preset: StructuralPreset): string | undefined {
  if (doc.status === 'missing') {
    return `No ARCHITECTURE.md found. Consider adding one (with an optional \`\`\`unshit-arch JSON block) for your "${preset}" layout.`;
  }
  if (doc.status === 'prose-only') {
    return `${doc.docPath} has prose only. Add a \`\`\`unshit-arch JSON block to enable deterministic boundary compliance checks.`;
  }
  if (doc.status === 'invalid-contract') {
    return `${doc.docPath} has an invalid \`\`\`unshit-arch block: ${doc.error}`;
  }
  return undefined;
}

function pickDominantLayout(
  candidates: Array<{ family: StructuralFamily; preset: StructuralPreset; fileCount: number; name: string }>,
): { family: StructuralFamily; preset: StructuralPreset } {
  const nonFlat = candidates.filter((c) => c.preset !== 'flat');
  const pool = nonFlat.length > 0 ? nonFlat : candidates;
  const sorted = [...pool].sort((a, b) => b.fileCount - a.fileCount || a.name.localeCompare(b.name));
  const top = sorted[0];
  return top ? { family: top.family, preset: top.preset } : { family: 'flat', preset: 'flat' };
}

export async function assessArchitecture(
  rootDir: string,
  files: FileEntry[],
  graph: ImportGraph,
  resolvedRatio: number,
  manifests?: string[],
): Promise<ArchitectureAssessment> {
  const rootDoc = await inspectArchitectureDoc(rootDir);
  const coverage = { internalSpecs: graph.stats.internalSpecs, resolved: graph.stats.resolved, resolvedRatio };
  const incompleteScopes: string[] = [];
  const subpackages = discoverSubpackages(rootDir, files, manifests);
  const descSubpackages = [...subpackages].sort((a, b) => b.length - a.length || a.localeCompare(b));

  const filesByPkg = new Map<string, FileEntry[]>();
  const rootFiles: FileEntry[] = [];
  for (const file of files) {
    const owner = ownerPackageOf(file.relPath, descSubpackages);
    if (owner) {
      const list = filesByPkg.get(owner);
      if (list) list.push(file);
      else filesByPkg.set(owner, [file]);
    } else {
      rootFiles.push(file);
    }
  }

  // Single-package mode: either no subpackages, or a single subpackage containing all files.
  if (subpackages.length === 0 || (subpackages.length === 1 && rootFiles.length === 0)) {
    const onlyPkg = subpackages.length === 1 ? subpackages[0] : undefined;
    const localDoc = onlyPkg ? await inspectArchitectureDoc(join(rootDir, onlyPkg)) : rootDoc;
    const result = assessGroup(files, graph.edges, graph, resolvedRatio, rootDoc, localDoc, onlyPkg);
    if (resolvedRatio < MIN_RESOLVED_RATIO || result.effectiveDoc.status === 'invalid-contract') {
      incompleteScopes.push(onlyPkg ?? '.');
    }
    return {
      coverage,
      incompleteScopes,
      violationCounts: countViolations(result.violations),
      family: result.inferred.family,
      preset: result.inferred.preset,
      docStatus: result.effectiveDoc.status,
      docPath: result.effectiveDoc.docPath,
      driftCount: result.violations.length,
      violations: result.violations.slice(0, 50),
      advice: buildSingleAdvice(result.effectiveDoc, result.inferred.preset),
    };
  }

  // Monorepo / multi-package mode: infer and enforce per-package presets on intra-package edges.
  const packageAssessments: PackageArchitectureAssessment[] = [];
  const allViolations: ArchDriftViolation[] = [];
  const layoutCandidates: Array<{ family: StructuralFamily; preset: StructuralPreset; fileCount: number; name: string }> = [];
  const invalidDocs: DocInspection[] = rootDoc.status === 'invalid-contract' ? [rootDoc] : [];

  for (const pkg of subpackages) {
    const pkgFiles = filesByPkg.get(pkg) ?? [];
    const pkgEdges = graph.edges.filter(
      (edge) => ownerPackageOf(edge.from, descSubpackages) === pkg && ownerPackageOf(edge.to, descSubpackages) === pkg,
    );
    const localDoc = await inspectArchitectureDoc(join(rootDir, pkg));
    const packageCoverage = coverageFor(pkgFiles, graph);
    const res = assessGroup(pkgFiles, pkgEdges, graph, packageCoverage.resolvedRatio, rootDoc, localDoc, pkg);
    if (packageCoverage.resolvedRatio < MIN_RESOLVED_RATIO || res.effectiveDoc.status === 'invalid-contract') {
      incompleteScopes.push(pkg);
    }
    if (res.localDoc.status === 'invalid-contract') invalidDocs.push(res.localDoc);

    packageAssessments.push({
      package: pkg,
      family: res.inferred.family,
      preset: res.inferred.preset,
      docStatus: res.localDoc.status,
      ...(res.localDoc.docPath ? { docPath: res.localDoc.docPath } : {}),
      fileCount: pkgFiles.length,
      coverage: packageCoverage,
      driftCount: res.violations.length,
      violations: res.violations.slice(0, 50),
    });
    allViolations.push(...res.violations);
    layoutCandidates.push({
      family: res.inferred.family,
      preset: res.inferred.preset,
      fileCount: pkgFiles.length,
      name: pkg,
    });
  }

  if (rootFiles.length > 0) {
    const rootEdges = graph.edges.filter(
      (edge) => ownerPackageOf(edge.from, descSubpackages) === null && ownerPackageOf(edge.to, descSubpackages) === null,
    );
    const rootCoverage = coverageFor(rootFiles, graph);
    const res = assessGroup(rootFiles, rootEdges, graph, rootCoverage.resolvedRatio, rootDoc, rootDoc);
    if (rootCoverage.resolvedRatio < MIN_RESOLVED_RATIO) incompleteScopes.push('.');
    allViolations.push(...res.violations);
    layoutCandidates.push({
      family: res.inferred.family,
      preset: res.inferred.preset,
      fileCount: rootFiles.length,
      name: '.',
    });
  }

  if (rootDoc.status === 'invalid-contract') incompleteScopes.push('.');
  allViolations.sort((a, b) => a.fromFile.localeCompare(b.fromFile) || a.toFile.localeCompare(b.toFile));
  const dominant = pickDominantLayout(layoutCandidates);

  let advice: string | undefined;
  if (invalidDocs.length > 0) {
    const first = invalidDocs[0]!;
    advice = `${first.docPath} has an invalid \`\`\`unshit-arch block: ${first.error}`;
  } else if (rootDoc.status === 'prose-only') {
    advice = `${rootDoc.docPath} has prose only. Add a \`\`\`unshit-arch JSON block (or per-package ARCHITECTURE.md) to enable deterministic boundary compliance checks.`;
  } else if (rootDoc.status === 'missing' && packageAssessments.some((p) => p.docStatus !== 'contract')) {
    const summary = packageAssessments.map((p) => `${p.package}: ${p.preset}`).join(', ');
    advice = `No root ARCHITECTURE.md found. Assessed ${packageAssessments.length} packages (${summary}). Consider adding ARCHITECTURE.md (at root or per package) with an optional \`\`\`unshit-arch JSON block.`;
  }

  return {
    family: dominant.family,
    preset: dominant.preset,
    docStatus: rootDoc.status,
    docPath: rootDoc.docPath,
    coverage,
    incompleteScopes: [...new Set(incompleteScopes)],
    violationCounts: countViolations(allViolations),
    driftCount: allViolations.length,
    violations: allViolations.slice(0, 50),
    packages: packageAssessments,
    advice,
  };
}
