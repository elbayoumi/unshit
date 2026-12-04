import type { Severity } from '../contracts.js';
import { assessArchitecture, type ArchitectureAssessment } from '../core/architecture-contract.js';
import { recordAutoFeedback } from '../core/feedback.js';
import { buildImportGraph } from '../core/import-graph.js';
import type { ScanResult } from '../core/scanner.js';
import { SEV_RANK, getFlag, getOpt, type CommandContext } from './shared.js';

export async function getStructureVerdict(
  scan: ScanResult,
): Promise<ReturnType<typeof import('../core/structure-verdict.js').computeStructureVerdict>> {
  const { computeStructureVerdict } = await import('../core/structure-verdict.js');
  return computeStructureVerdict(
    { rootDir: scan.rootDir, config: scan.config, files: scan.files, manifests: scan.manifests },
    scan.findings,
  );
}

export async function runStructureCommand({ rest, scan, format }: CommandContext): Promise<number> {
  const failOnRaw = getOpt(rest, '--fail-on');
  if (failOnRaw !== undefined && !SEV_RANK[failOnRaw as Severity]) {
    console.error(`Invalid --fail-on: ${failOnRaw}. Expected error|warn|info.`);
    return 2;
  }
  const failOn = failOnRaw as Severity | undefined;
  const sv = await getStructureVerdict(scan);
  const graph = buildImportGraph({ rootDir: scan.rootDir, config: scan.config, files: scan.files, manifests: scan.manifests });
  const architecture: ArchitectureAssessment = await assessArchitecture(
    scan.rootDir,
    scan.files,
    graph,
    sv.graph.resolvedRatio,
    scan.manifests,
  );

  if (format === 'json') {
    console.log(JSON.stringify({ ...sv, architecture }, null, 2));
  } else {
    console.log(`Archetype  ${sv.archetype} · ${sv.layout}`);
    if (architecture.packages && architecture.packages.length > 0) {
      const distinct = new Set(architecture.packages.map((p) => p.preset));
      const patternLabel = distinct.size === 1
        ? `${architecture.family} (${architecture.preset}) across ${architecture.packages.length} packages`
        : `per-package (${architecture.packages.length} packages; dominant: ${architecture.family} / ${architecture.preset})`;
      console.log(`Pattern    ${patternLabel}`);
      for (const pkg of architecture.packages) {
        const docNote = pkg.docStatus !== 'missing' ? ` · doc ${pkg.docStatus}` : '';
        console.log(`  - ${pkg.package}: ${pkg.family} (${pkg.preset}) · ${pkg.fileCount} files · drift ${pkg.driftCount}${docNote}`);
      }
    } else {
      console.log(`Pattern    ${architecture.family} (${architecture.preset})`);
    }
    console.log(`Arch doc   ${architecture.docStatus}${architecture.docPath ? ` (${architecture.docPath})` : ''}`);
    console.log(`Graph      ${sv.graph.graphedFiles}/${sv.graph.totalCodeFiles} code files graphed (${Math.round(sv.graph.resolvedRatio * 100)}% internal imports resolved)`);
    console.log(`Verdict    ${sv.verdict}${sv.reason ? ` — ${sv.reason}` : ''}`);
    console.log(`  Cycles          ${sv.metrics.cycles} (largest: ${sv.metrics.largestCycle} files)`);
    console.log(`  Boundary leaks  ${sv.metrics.boundaryLeaks}`);
    console.log(`  Rank/Doc drift  ${architecture.driftCount}`);
    console.log(`  Largest flat    ${sv.metrics.largestFlatDir} files [metric only]`);
    if (architecture.violations.length > 0) {
      console.log('Drift samples');
      architecture.violations.slice(0, 5).forEach((v) => {
        console.log(`  [${v.severity.toUpperCase()}] ${v.fromFile} -> ${v.toFile} (${v.reason})`);
      });
    }
    if (architecture.incompleteScopes.length > 0) {
      console.log('Incomplete ' + architecture.incompleteScopes.join(', '));
    }
    if (architecture.advice) {
      console.log(`Advice     ${architecture.advice}`);
    }
    if (sv.topFixes.length > 0) {
      console.log('Top fixes');
      sv.topFixes.slice(0, 3).forEach((fix, idx) => console.log(`  ${idx + 1}. ${fix}`));
    }
  }
  if (sv.verdict === 'NOT ASSESSED' && sv.reason && sv.graph.totalCodeFiles > 0 && !getFlag(rest, '--no-cache')) {
    await recordAutoFeedback(scan.rootDir, {
      kind: 'scope-gap',
      rule: 'structure/graph',
      note: `Structure assessment withheld (NOT ASSESSED, archetype=${sv.archetype}): ${sv.reason}`,
    });
  }
  if (failOn) {
    const minRank = SEV_RANK[failOn];
    const hasStructFinding = scan.findings.some(
      (f) => f.ruleId.startsWith('structure/') && SEV_RANK[f.severity] >= minRank,
    );
    const hasDriftFinding = (Object.entries(architecture.violationCounts) as [Severity, number][])
      .some(([severity, count]) => count > 0 && SEV_RANK[severity] >= minRank);
    if (hasStructFinding || hasDriftFinding) {
      return 1;
    }
    if (sv.verdict === 'NOT ASSESSED' || architecture.incompleteScopes.length > 0) {
      const scopes = architecture.incompleteScopes.join(', ');
      console.error('unshit structure: assessment incomplete' + (scopes ? ' (' + scopes + ')' : '') + '.');
      return 3;
    }
  }
  return 0;
}
