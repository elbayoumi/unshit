import { resolve } from 'node:path';
import { EXIT_INCOMPLETE, errorMessage, failedPluginNames, type CommandContext, type GuardOptions, type GuardScope } from './shared.js';

const GUARD_FLAGS = new Set(['--changed', '--lines', '--fast', '--no-cache', '--allow-plugins', '--json']);
const GUARD_VALUE_FLAGS = new Set(['--base', '--format']);

export function parseGuardOptions(args: string[]): GuardOptions {
  const positional: Array<{ value: string; index: number }> = [];
  let changedAt = -1;
  let lines = false;
  let fast = false;
  let baseRef: string | undefined;
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (!arg.startsWith('-') || arg === '-') {
      positional.push({ value: arg, index });
      continue;
    }
    if (!GUARD_FLAGS.has(arg) && !GUARD_VALUE_FLAGS.has(arg)) {
      throw new Error('unknown argument "' + arg + '"');
    }
    if ((arg === '--changed' || GUARD_VALUE_FLAGS.has(arg)) && seen.has(arg)) {
      throw new Error(arg + ' must not be repeated');
    }
    seen.add(arg);
    if (arg === '--changed') changedAt = index;
    if (arg === '--lines') lines = true;
    if (arg === '--fast') fast = true;
    if (GUARD_VALUE_FLAGS.has(arg)) {
      const value = args[++index];
      if (!value || !value.trim() || value.startsWith('-')) throw new Error(arg + ' requires a value');
      if (arg === '--base') baseRef = value;
    }
  }
  if (positional.length === 2 && positional[0]!.index < changedAt && positional[1]!.index === changedAt + 1) {
    // Legacy help advertised a positional ref only after an explicit path and --changed.
    if (baseRef !== undefined) throw new Error('choose either a positional base ref or --base, not both');
    baseRef = positional.pop()!.value;
  }
  if (positional.length > 1) throw new Error('expected one target path; pass the comparison ref via --base <ref>');
  if (changedAt < 0 && (lines || baseRef !== undefined)) throw new Error('--lines and --base require --changed');
  if (changedAt < 0 && fast) throw new Error('--fast requires --changed');
  return {
    targetDir: positional.length ? resolve(positional[0]!.value) : process.cwd(),
    changed: changedAt >= 0,
    lines,
    fast,
    baseRef: baseRef ?? 'HEAD',
  };
}

export async function prepareGuardScope(options: GuardOptions): Promise<GuardScope> {
  if (!options.changed) return options;
  const { getChangedFiles, getChangedLineRanges } = await import('../core/changed-files.js');
  if (options.lines) {
    // Use the same patch to select files and to filter findings. Besides avoiding
    // duplicate Git reads, a bad patch stops the check before a scan can run.
    const changedLineRanges = await getChangedLineRanges(options.targetDir, options.baseRef);
    return { ...options, changedFiles: new Set(changedLineRanges.keys()), changedLineRanges };
  }
  return { ...options, changedFiles: await getChangedFiles(options.targetDir, options.baseRef) };
}

export async function runPinCommand({ scan }: CommandContext): Promise<number> {
  if (scan.pluginFailures) {
    console.error(`unshit pin: incomplete, baseline not written (plugin failed: ${failedPluginNames(scan.pluginFailures)}).`);
    return EXIT_INCOMPLETE;
  }
  const { createBaseline } = await import('../core/pinner.js');
  const snap = await createBaseline(scan);
  console.log(`Pinned baseline: ${snap.score.score}/100 (${snap.fingerprints.length} findings, ${Object.keys(snap.fileHashes).length} files) -> unshit.baseline.json`);
  return 0;
}

export async function runGuardCommand({ targetDir, scan, guardScope }: CommandContext): Promise<number> {
  if (!guardScope) throw new Error('guard scope was not prepared');
  const { changed, fast, changedFiles, changedLineRanges } = guardScope;
  const { loadBaseline, evaluateGuard } = await import('../core/pinner.js');
  let baseline: Awaited<ReturnType<typeof loadBaseline>>;
  try {
    baseline = await loadBaseline(targetDir);
  } catch (err) {
    console.error(`unshit guard: ${errorMessage(err)}`);
    return 2;
  }
  if (!baseline && !changed) {
    console.error('unshit guard: missing unshit.baseline.json. Run `unshit pin` first (or pass --changed).');
    return 2;
  }
  const res = evaluateGuard(scan, baseline, changedFiles, changedLineRanges);
  const lineCount = changedLineRanges
    ? [...changedLineRanges.values()].reduce((sum, ranges) => sum + ranges.length, 0)
    : 0;
  const scopeLabel = changed
    ? ` (changed: ${changedFiles?.size ?? 0} files${changedLineRanges ? `, ${lineCount} line ranges` : ''}${fast ? ', fast: cross-file rules skipped' : ''})`
    : '';
  // A found regression is still a FAIL; without one, a failed plugin means nothing was proven.
  const incomplete = res.passed ? scan.pluginFailures : undefined;
  const verdict = incomplete ? 'INCOMPLETE' : res.passed ? 'PASS' : 'FAIL';
  console.log(
    `unshit guard${scopeLabel}: ${verdict} | score ${res.baselineScore} -> ${res.currentScore} | new: ${res.newFindings.length} | resolved: ${res.resolvedCount}`,
  );
  if (!res.passed) {
    for (const f of res.newFindings.slice(0, 20)) {
      console.error(`  NEW [${f.ruleId}] ${f.file}:${f.span.line} — ${f.message}`);
    }
    return 1;
  }
  if (incomplete) {
    console.error(`unshit guard: incomplete (plugin failed: ${failedPluginNames(incomplete)}).`);
    return EXIT_INCOMPLETE;
  }
  return 0;
}
