import { readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { FileEntry, Finding, Patch } from '../contracts.js';
import { runAiFixesInWorktrees } from './ai-worktree.js';
import { formatUnifiedDiff, type FileDiff } from './fixers/diff.js';
import {
  isUnusedDependencyRule,
  lockfileNotes,
  planUnusedDependencyFixes,
} from './fixers/unused-dependency.js';
import {
  isUnusedFileRule,
  gitDirtyFiles,
  planUnusedFileDeletions,
  type UnusedFileDeletion,
} from './fixers/unused-file.js';
import { runScan } from './scanner.js';
import { collectWorkspace } from '../walker.js';
import { withShadowCopy } from './fixers/shadow-copy.js';
import { fixProtection } from './fixers/fix-protection.js';
import { exportBlocker, exportGuards } from './fixers/export-guards.js';
import { isUnusedExportRule, planUnusedExportFixes } from './fixers/unused-export.js';
import { isMagicTimerRule, planMagicTimerFixes } from './fixers/magic-timer.js';
import { isRedundantCatchRule, planRedundantCatchFixes } from './fixers/redundant-catch.js';
import { groupFindingsByFile, type PlanForFile } from './fixers/plan-by-file.js';
import type { FixSkip } from './fixers/skip.js';
import type { ScanResult } from './scanner.js';

interface FixOptions {
  apply: boolean;
  ai: boolean;
  maxAiFiles?: number;
  allowVerify?: boolean;
}

interface FixSummary {
  deterministicPatches: Patch[];
  appliedCount: number;
  aiAttempted: string[];
  aiReverted: string[];
  /** Warnings from the AI phase, e.g. when worktree isolation is unavailable. */
  aiMessages: string[];
  dryRun: boolean;
  /** Unified diff of all deterministic patches; always computed, printed by the CLI on dry runs. */
  diff: string;
  /** Fixes that were deliberately not made, with the reason for each. */
  skipped: FixSkip[];
  /** Follow-up steps the fixes leave to the user, such as refreshing a lockfile. */
  notes: string[];
  /** Files a `ts/unused-file` fix would delete (dry run) or deleted (apply). */
  deletions: string[];
  deletedCount: number;
  /** Number of scan/fix passes performed, or previewed on a dry run. */
  passes: number;
}

function applyEdits(content: string, patches: Patch[]): string {
  const edits = patches.flatMap((p) => p.edits).sort((a, b) => b.startOffset - a.startOffset);
  let next = content;
  for (const e of edits) {
    next = next.slice(0, e.startOffset) + e.replacement + next.slice(e.endOffset);
  }
  return next;
}

type FilePatches = Map<string, Patch[]>;

function collectDeterministicPatches(
  scan: ScanResult,
  fileMap: Map<string, ScanResult['files'][number]>,
  detectorMap: Map<string, ScanResult['detectors'][number]>,
  skipped: FixSkip[],
): { patches: Patch[]; patchesByFile: FilePatches } {
  const patches: Patch[] = [];
  const guards = exportGuards(scan);

  const plans: Array<{ matches: (ruleId: string) => boolean; plan: PlanForFile }> = [
    { matches: isUnusedExportRule, plan: (file, findings) => planUnusedExportFixes(file, findings, guards.reexports.get(file.relPath) ?? new Map(), exportBlocker(guards, file.relPath)) },
    { matches: isMagicTimerRule, plan: planMagicTimerFixes },
    { matches: isRedundantCatchRule, plan: planRedundantCatchFixes },
  ];
  for (const { matches, plan } of plans) {
    for (const [relPath, findings] of groupFindingsByFile(scan.findings, matches)) {
      const file = fileMap.get(relPath);
      if (!file) continue;
      const result = plan(file, findings);
      patches.push(...result.patches);
      skipped.push(...result.skipped);
    }
  }

  const dependencyFindings = scan.findings.filter((f) => isUnusedDependencyRule(f.ruleId));
  if (dependencyFindings.length > 0) {
    const plan = planUnusedDependencyFixes(scan, dependencyFindings);
    patches.push(...plan.patches);
    skipped.push(...plan.skipped);
  }

  for (const finding of scan.findings) {
    if (isUnusedExportRule(finding.ruleId)
      || isMagicTimerRule(finding.ruleId)
      || isRedundantCatchRule(finding.ruleId)
      || isUnusedDependencyRule(finding.ruleId)
      || isUnusedFileRule(finding.ruleId)) continue;
    const detector = detectorMap.get(finding.ruleId);
    const file = fileMap.get(finding.file);
    if (!detector?.fix || !file) continue;
    const patch = detector.fix(file, finding);
    if (patch && patch.edits.length > 0) patches.push(patch);
  }

  const patchesByFile: FilePatches = new Map();
  for (const patch of patches) {
    const list = patchesByFile.get(patch.file) ?? [];
    list.push(patch);
    patchesByFile.set(patch.file, list);
  }
  return { patches, patchesByFile };
}

async function planDeletions(
  scan: ScanResult,
  patchesByFile: FilePatches,
  skipped: FixSkip[],
  dirtyFiles?: Set<string> | null,
  patchedFiles?: Set<string>,
): Promise<UnusedFileDeletion[]> {
  const findings = scan.findings.filter((f) => isUnusedFileRule(f.ruleId));
  if (findings.length === 0) return [];
  const dirty = dirtyFiles === undefined ? await gitDirtyFiles(scan.rootDir) : dirtyFiles;
  const patched = patchedFiles ?? new Set(patchesByFile.keys());
  const plan = planUnusedFileDeletions(scan, findings, dirty, patched);
  skipped.push(...plan.skipped);
  const wildcardFiles = exportGuards(scan).wildcardFiles;
  const deletions: UnusedFileDeletion[] = [];
  for (const deletion of plan.deletions) {
    if (wildcardFiles.has(deletion.relPath)) {
      const finding = findings.find((f) => f.file === deletion.relPath);
      if (finding) skipped.push({ file: deletion.relPath, ruleId: finding.ruleId, line: finding.span.line, reason: 'package.json exports wildcard may expose this file' });
    } else deletions.push(deletion);
  }
  return deletions;
}

/** Scanned files and manifests are the only files a deterministic patch may touch. */
function originalContent(
  scan: ScanResult,
  fileMap: Map<string, ScanResult['files'][number]>,
  manifestSet: Set<string>,
  relPath: string,
): Promise<string | null> {
  const file = fileMap.get(relPath);
  if (file) return Promise.resolve(file.content);
  if (manifestSet.has(relPath) && relPath.endsWith('package.json') && !relPath.includes('..')) {
    return readFile(join(scan.rootDir, relPath), 'utf8').catch(() => null);
  }
  return Promise.resolve(null);
}

function absolutePath(
  scan: ScanResult,
  fileMap: Map<string, ScanResult['files'][number]>,
  manifestSet: Set<string>,
  relPath: string,
): string | null {
  const file = fileMap.get(relPath);
  if (file) return file.absPath;
  if (manifestSet.has(relPath) && relPath.endsWith('package.json') && !relPath.includes('..')) {
    return join(scan.rootDir, relPath);
  }
  return null;
}

async function buildDiff(
  scan: ScanResult,
  fileMap: Map<string, ScanResult['files'][number]>,
  manifestSet: Set<string>,
  patchesByFile: FilePatches,
  deletions: UnusedFileDeletion[],
): Promise<string> {
  const inputs: FileDiff[] = [];
  for (const [relPath, patches] of patchesByFile) {
    const before = await originalContent(scan, fileMap, manifestSet, relPath);
    if (before === null) continue;
    const updated = applyEdits(before, patches);
    if (updated !== before) inputs.push({ file: relPath, before, after: updated });
  }
  for (const deletion of deletions) {
    inputs.push({ file: deletion.relPath, before: deletion.content, after: '' });
  }
  return formatUnifiedDiff(inputs);
}

const CHANGED_SINCE_SCAN = 'file changed on disk since the scan';

/** Where each symlink leads right now; '' for a dangling link. */
async function linkTargets(links: string[]): Promise<Map<string, string>> {
  const targets = new Map<string, string>();
  for (const link of links) targets.set(link, await realpath(link).catch(() => ''));
  return targets;
}

/** Files a symlink added, removed or retargeted since the scan can now be reached (or not) through it. */
async function filesBehindMovedLinks(
  scan: ScanResult,
  live: Awaited<ReturnType<typeof collectWorkspace>>,
): Promise<Set<string>> {
  const before = await linkTargets(scan.links ?? []);
  const after = await linkTargets(live.links);
  const moved = new Set<string>();
  for (const link of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(link) === after.get(link)) continue;
    for (const target of [before.get(link), after.get(link)]) if (target) moved.add(target);
  }
  if (moved.size === 0) return new Set();
  const root = await realpath(scan.rootDir);
  const behind = (relPath: string): boolean => {
    const path = join(root, relPath);
    return [...moved].some((target) => path === target || path.startsWith(target + sep));
  };
  const known = [...scan.files, ...(scan.usageSources ?? []), ...live.files, ...(live.usageSources ?? [])];
  return new Set(known.map((f) => f.relPath).filter(behind));
}

/** Files edited, added or removed after `scan` read the project. */
async function filesChangedSinceScan(scan: ScanResult): Promise<Set<string>> {
  const live = await collectWorkspace(scan.rootDir, scan.config);
  const planned = new Map(
    [...scan.files, ...(scan.usageSources ?? [])].map((f) => [f.relPath, f.content]),
  );
  const changed = new Set<string>();
  for (const file of [...live.files, ...(live.usageSources ?? [])]) {
    if (planned.get(file.relPath) !== file.content) changed.add(file.relPath);
    planned.delete(file.relPath);
  }
  for (const relPath of planned.keys()) changed.add(relPath);
  for (const relPath of await filesBehindMovedLinks(scan, live)) changed.add(relPath);
  return changed;
}

/** Drops every patch and deletion aimed at a file the user has changed. */
function leaveAlone(
  changed: Set<string>,
  patches: Patch[],
  patchesByFile: FilePatches,
  deletions: UnusedFileDeletion[],
  skipped: FixSkip[],
): { patches: Patch[]; deletions: UnusedFileDeletion[] } {
  for (const [relPath, filePatches] of patchesByFile) {
    if (!changed.has(relPath)) continue;
    patchesByFile.delete(relPath);
    for (const patch of filePatches) {
      skipped.push({ file: relPath, ruleId: patch.ruleId, line: 1, reason: CHANGED_SINCE_SCAN });
    }
  }
  for (const d of deletions) {
    if (changed.has(d.relPath)) {
      skipped.push({ file: d.relPath, ruleId: d.ruleId, line: d.line, reason: CHANGED_SINCE_SCAN });
    }
  }
  return {
    patches: patches.filter((p) => !changed.has(p.file)),
    deletions: deletions.filter((d) => !changed.has(d.relPath)),
  };
}

async function applyDeterministicPatches(
  scan: ScanResult,
  fileMap: Map<string, ScanResult['files'][number]>,
  manifestSet: Set<string>,
  patchesByFile: FilePatches,
  deletions: UnusedFileDeletion[],
  skipped: FixSkip[],
  changed: Set<string>,
): Promise<{ appliedCount: number; deletedCount: number }> {
  let appliedCount = 0;
  let deletedCount = 0;
  for (const [relPath, patches] of patchesByFile) {
    const before = await originalContent(scan, fileMap, manifestSet, relPath);
    const absPath = absolutePath(scan, fileMap, manifestSet, relPath);
    if (before === null || !absPath) continue;
    const updated = applyEdits(before, patches);
    if (updated !== before) {
      // An edit can land while a round is running; offsets are only valid for `before`.
      if ((await readFile(absPath, 'utf8').catch(() => null)) !== before) {
        changed.add(relPath);
        for (const patch of patches) {
          skipped.push({ file: relPath, ruleId: patch.ruleId, line: 1, reason: CHANGED_SINCE_SCAN });
        }
        continue;
      }
      await writeFile(absPath, updated, 'utf8');
      appliedCount += patches.length;
    }
  }
  for (const deletion of deletions) {
    const current = await readFile(deletion.absPath, 'utf8').catch(() => null);
    if (current !== deletion.content) {
      changed.add(deletion.relPath);
      skipped.push({
        file: deletion.relPath,
        ruleId: deletion.ruleId,
        line: deletion.line,
        reason: 'file changed on disk since the fix plan',
      });
      continue;
    }
    await unlink(deletion.absPath);
    deletedCount += 1;
  }
  return { appliedCount, deletedCount };
}

/** True for findings a deterministic fixer would act on. */
function isFixableFinding(finding: Finding, detectorMap: Map<string, ScanResult['detectors'][number]>): boolean {
  return isUnusedExportRule(finding.ruleId)
    || isMagicTimerRule(finding.ruleId)
    || isRedundantCatchRule(finding.ruleId)
    || isUnusedFileRule(finding.ruleId)
    || Boolean(detectorMap.get(finding.ruleId)?.fix);
}

/** Drops findings in protected files from the fix plan and reports each as skipped. */
function withoutProtectedFindings(
  scan: ScanResult,
  detectorMap: Map<string, ScanResult['detectors'][number]>,
  protection: Map<string, string>,
  skipped: FixSkip[],
): ScanResult {
  if (protection.size === 0) return scan;
  const findings = scan.findings.filter((finding) => {
    const reason = protection.get(finding.file);
    if (!reason) return true;
    if (isFixableFinding(finding, detectorMap)) {
      skipped.push({ file: finding.file, ruleId: finding.ruleId, line: finding.span.line, reason });
    }
    return false;
  });
  return { ...scan, findings };
}

const MAX_ROUNDS = 10;

interface DeterministicOutcome {
  deterministicPatches: Patch[];
  deletions: string[];
  diff: string;
  appliedCount: number;
  deletedCount: number;
  passes: number;
  /** True when the last pass still changed files, so more passes may remain. */
  limitReached: boolean;
}

async function applyDeterministicToFixedPoint(
  scan: ScanResult,
  skipped: FixSkip[],
  initialDirty: Set<string> | null,
  changed: Set<string>,
): Promise<DeterministicOutcome> {
  const deterministicPatches: Patch[] = [];
  const deletions: string[] = [];
  let diff = '';
  let appliedCount = 0;
  let deletedCount = 0;
  let passes = 0;
  let settled = false;

  // Findings that predate an edit say nothing about the project as it is now.
  let currentScan = changed.size === 0
    ? scan
    : await runScan(scan.rootDir, scan.config, [], { noCache: true });
  for (let round = 0; round < MAX_ROUNDS; round++) {
    passes += 1;
    const detectorMap = new Map(currentScan.detectors.map((d) => [d.id, d]));
    const fileMap = new Map(currentScan.files.map((f) => [f.relPath, f]));
    const manifestSet = new Set(currentScan.manifests ?? []);

    const roundSkipped: FixSkip[] = [];
    const protection = await fixProtection(currentScan.rootDir, currentScan.files);
    const fixScan = withoutProtectedFindings(currentScan, detectorMap, protection, roundSkipped);
    const collected = collectDeterministicPatches(
      fixScan, fileMap, detectorMap, roundSkipped,
    );
    const { patchesByFile } = collected;
    const planned = await planDeletions(
      fixScan, patchesByFile, roundSkipped, initialDirty, new Set(patchesByFile.keys()),
    );
    const { patches, deletions: deletionPlan } = leaveAlone(
      changed, collected.patches, patchesByFile, planned, roundSkipped,
    );
    const roundDiff = await buildDiff(
      currentScan, fileMap, manifestSet, patchesByFile, deletionPlan,
    );
    if (roundDiff) diff += diff ? `\n${roundDiff}` : roundDiff;

    let roundApplied = 0;
    let roundDeleted = 0;
    if (patches.length > 0 || deletionPlan.length > 0) {
      ({ appliedCount: roundApplied, deletedCount: roundDeleted } =
        await applyDeterministicPatches(
          currentScan, fileMap, manifestSet, patchesByFile, deletionPlan, roundSkipped, changed,
        ));
      appliedCount += roundApplied;
      deletedCount += roundDeleted;
    }

    deterministicPatches.push(...patches);
    deletions.push(...deletionPlan.map((d) => d.relPath));

    const madeChanges = roundApplied > 0 || roundDeleted > 0;
    if (round === 0 || madeChanges) {
      const seenSkips = new Set(skipped.map((s) => `${s.ruleId}|${s.file}|${s.line}|${s.reason}`));
      for (const s of roundSkipped) {
        const key = `${s.ruleId}|${s.file}|${s.line}|${s.reason}`;
        if (!seenSkips.has(key)) {
          seenSkips.add(key);
          skipped.push(s);
        }
      }
    }

    if (!madeChanges) {
      settled = true;
      break;
    }
    currentScan = await runScan(currentScan.rootDir, currentScan.config, [], { noCache: true });
  }

  return { deterministicPatches, deletions, diff, appliedCount, deletedCount, passes, limitReached: !settled };
}

/**
 * Previews every round `--apply` would run. Later rounds only exist once earlier
 * edits are on disk, so they run on a throwaway copy; the project is only read.
 */
async function runDeterministicDryRun(
  scan: ScanResult,
  skipped: FixSkip[],
): Promise<DeterministicOutcome> {
  const changed = await filesChangedSinceScan(scan);
  const initialDirty = await gitDirtyFiles(scan.rootDir);
  const outcome = await withShadowCopy(scan.rootDir, async (shadowRoot) => {
    // Start from the findings `--apply` would start from; only the paths move.
    const move = (file: FileEntry): FileEntry => ({ ...file, absPath: join(shadowRoot, file.relPath) });
    const shadow: ScanResult = {
      ...scan,
      rootDir: shadowRoot,
      files: scan.files.map(move),
      usageSources: scan.usageSources?.map(move),
      links: scan.links?.map((link) => join(shadowRoot, relative(scan.rootDir, link))),
    };
    return applyDeterministicToFixedPoint(shadow, skipped, initialDirty, changed);
  }, scan.config.exclude);
  return { ...outcome, appliedCount: 0, deletedCount: 0 };
}

export async function runFix(scan: ScanResult, opts: FixOptions): Promise<FixSummary> {
  const allowVerify = opts.allowVerify === true;
  const fileMap0 = new Map(scan.files.map((f) => [f.relPath, f]));
  const skipped: FixSkip[] = [];

  if (opts.apply && opts.ai && scan.config.verifyCommand && !allowVerify) {
    throw new Error('verifyCommand is configured; rerun with --allow-verify to run it');
  }

  const outcome = opts.apply
    ? await applyDeterministicToFixedPoint(
        scan, skipped, await gitDirtyFiles(scan.rootDir), await filesChangedSinceScan(scan),
      )
    : await runDeterministicDryRun(scan, skipped);

  const aiAttempted: string[] = [];
  const aiReverted: string[] = [];
  const aiMessages: string[] = [];
  if (opts.apply && opts.ai) {
    const ai = await runAiFixesInWorktrees(scan, fileMap0, opts.maxAiFiles ?? 5, allowVerify);
    aiAttempted.push(...ai.attempted);
    aiReverted.push(...ai.reverted);
    aiMessages.push(...ai.messages);
    for (const message of aiMessages) console.warn(message);
  }

  return {
    deterministicPatches: outcome.deterministicPatches,
    appliedCount: outcome.appliedCount,
    aiAttempted,
    aiReverted,
    aiMessages,
    dryRun: !opts.apply,
    diff: outcome.diff,
    skipped,
    notes: [
      ...lockfileNotes(scan.rootDir, outcome.deterministicPatches, !opts.apply),
      ...(outcome.limitReached
        ? [`stopped after ${MAX_ROUNDS} passes and the last pass still changed files; run \`unshit fix${opts.apply ? ' --apply' : ''}\` again to continue`]
        : []),
    ],
    deletions: outcome.deletions,
    deletedCount: outcome.deletedCount,
    passes: outcome.passes,
  };
}
