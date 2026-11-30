import type { Detector, DetectorContext, Finding } from '../contracts.js';
import { isTsLikeFile, tokenize, type TokenUnit } from './clones-tokenize.js';

interface CloneWindow {
  file: string;
  startLine: number;
  endLine: number;
  startToken: number;
  endToken: number;
}

const LOGIC_DENSITY_MIN = 3;
const SAME_FILE_LOGIC_MIN = 6;

function mergeWindows(windows: CloneWindow[]): CloneWindow[] {
  const sorted = windows
    .map((window) => ({ ...window }))
    .sort((a, b) => a.startToken - b.startToken || a.startLine - b.startLine);
  const merged: CloneWindow[] = [];

  for (const window of sorted) {
    const last = merged.at(-1);
    if (!last) {
      merged.push(window);
      continue;
    }
    const overlapsTokens = window.startToken <= last.endToken;
    const adjacentLines = window.startLine <= last.endLine + 1;
    if (overlapsTokens || adjacentLines) {
      last.startToken = Math.min(last.startToken, window.startToken);
      last.endToken = Math.max(last.endToken, window.endToken);
      last.startLine = Math.min(last.startLine, window.startLine);
      last.endLine = Math.max(last.endLine, window.endLine);
    } else {
      merged.push(window);
    }
  }
  return merged;
}

function buildLogicPrefix(tokens: TokenUnit[]): number[] {
  const prefix = new Array<number>(tokens.length + 1).fill(0);
  for (let i = 0; i < tokens.length; i++) prefix[i + 1] = prefix[i]! + (tokens[i]!.logic ? 1 : 0);
  return prefix;
}

function addTokenWindows(
  file: string,
  tokens: TokenUnit[],
  logicPrefix: number[],
  windowSize: number,
  buckets: Map<string, CloneWindow[]>,
): void {
  for (let i = 0; i <= tokens.length - windowSize; i += 1) {
    const end = i + windowSize;
    if (logicPrefix[end]! - logicPrefix[i]! < LOGIC_DENSITY_MIN) continue;
    const signature = tokens.slice(i, end).map((token) => token.norm).join(' ');
    const list = buckets.get(signature) ?? [];
    list.push({ file, startLine: tokens[i]!.line, endLine: tokens[end - 1]!.line, startToken: i, endToken: end });
    buckets.set(signature, list);
  }
}

function recordSameFilePair(
  sameFile: Map<string, { earlier: CloneWindow[]; later: CloneWindow[] }>,
  file: string,
  earlier: CloneWindow,
  later: CloneWindow,
): void {
  const entry = sameFile.get(file) ?? { earlier: [], later: [] };
  entry.earlier.push(earlier);
  entry.later.push(later);
  sameFile.set(file, entry);
}

function analyzeBucket(
  occurrences: CloneWindow[],
  windowSize: number,
  pairs: Map<string, { first: string; second: string; windows: CloneWindow[] }>,
  sameFile: Map<string, { earlier: CloneWindow[]; later: CloneWindow[] }>,
): void {
  const byFile = new Map<string, CloneWindow[]>();
  for (const occurrence of occurrences) {
    const list = byFile.get(occurrence.file) ?? [];
    list.push(occurrence);
    byFile.set(occurrence.file, list);
  }
  for (const [file, list] of byFile) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.startToken - b.startToken);
    for (let j = 1; j < sorted.length; j++) {
      const earlier = sorted.find((w) => sorted[j]!.startToken - w.startToken >= windowSize);
      if (!earlier) continue;
      recordSameFilePair(sameFile, file, earlier, sorted[j]!);
    }
  }
  const fileNames = [...byFile.keys()].sort();
  if (fileNames.length < 2) return;
  for (let a = 0; a < fileNames.length; a++) {
    for (let b = a + 1; b < fileNames.length; b++) {
      const first = fileNames[a]!;
      const second = fileNames[b]!;
      const key = `${first}\u0000${second}`;
      let entry = pairs.get(key);
      if (!entry) {
        entry = { first, second, windows: [] };
        pairs.set(key, entry);
      }
      entry.windows.push(...byFile.get(first)!, ...byFile.get(second)!);
    }
  }
}

interface ClonePair {
  target: CloneWindow;
  source: CloneWindow;
}

function rangeOf(window: CloneWindow): string {
  return `${window.file}:${window.startLine}-${window.endLine}`;
}

const IF_LINE_RE = /^\s*(?:\}\s*)?(?:else\s+)?if\s*\(/;
/** A return that hands back a value (a bare `return;` is a guard, not a dispatch branch). */
const VALUE_RETURN_RE = /\breturn\s*[^;\s}]/;
const STRING_LITERAL_RE = /(['"`])([^'"`]+)\1/g;
const TYPEOF_CHECK_RE = /typeof\s+[\w$.?[\]]+\s*[!=]==?\s*(['"`])[^'"`]+\1/g;
const IF_RETURN_MIN = 3;
const TABLE_HINT = ' Most of it is repeated if → return branches; a lookup table (an array of { match, result } entries or a map) would replace the chain.';

type LinesOf = (file: string) => string[] | undefined;

/**
 * Detects dispatch chains: `if (…'literal'…) return value` branches that each test
 * a different string literal. Guards (`typeof x === 'undefined'`, bare `return;`,
 * `if (!x) return []`) don't count.
 */
function isDispatchChain(lines: string[], regions: CloneWindow[]): boolean {
  const seen = new Set<number>();
  const literals = new Set<string>();
  let branches = 0;
  for (const region of regions) {
    for (let i = region.startLine - 1; i < Math.min(region.endLine, lines.length); i++) {
      if (seen.has(i)) continue;
      seen.add(i);
      const line = lines[i]!;
      if (!IF_LINE_RE.test(line)) continue;
      let next = i + 1;
      while (next < lines.length && lines[next]!.trim() === '') next++;
      const returnsValue = VALUE_RETURN_RE.test(line) || VALUE_RETURN_RE.test((lines[next] ?? '').trim());
      if (!returnsValue) continue;
      const tested = [...line.replace(TYPEOF_CHECK_RE, '').matchAll(STRING_LITERAL_RE)].map((m) => m[2]!);
      if (tested.length === 0) continue;
      branches++;
      for (const literal of tested) literals.add(literal);
    }
  }
  return branches >= IF_RETURN_MIN && literals.size >= IF_RETURN_MIN;
}

function tableHint(list: ClonePair[], linesOf: LinesOf, sameFile: boolean): string {
  const file = list[0]!.target.file;
  const lines = linesOf(file);
  if (!lines) return '';
  const regions = list.flatMap((pair) => (sameFile ? [pair.target, pair.source] : [pair.target]));
  return isDispatchChain(lines, regions) ? TABLE_HINT : '';
}

/**
 * One finding per file pair (or per file for same-file repeats): the span is the
 * first duplicated region, the message counts the rest, and the evidence lists every pair.
 */
function groupedFinding(detector: Detector, list: ClonePair[], confidence: number, sameFile: boolean, linesOf: LinesOf): Finding {
  const first = list[0]!;
  const tokens = (w: CloneWindow): number => w.endToken - w.startToken;
  const total = list.reduce((sum, pair) => sum + tokens(pair.target), 0);
  const verb = sameFile ? 'repeats' : 'matches';
  const tail = sameFile ? ' in the same file' : '';
  const extra = list.length - 1;
  const more = extra === 0
    ? ''
    : ` +${extra} more block${extra === 1 ? '' : 's'} (~${total} tokens total, lines ${list.slice(1).map((pair) => `${pair.target.startLine}-${pair.target.endLine}`).join(', ')}).`;
  return {
    ruleId: detector.id, category: detector.category, tier: detector.tier, severity: detector.severity,
    fixability: 'ai', confidence, file: first.target.file,
    span: { line: first.target.startLine, column: 1, endLine: first.target.endLine },
    message: `Duplicate logic block (~${tokens(first.target)} tokens) ${verb} ${rangeOf(first.source)}${tail}.${more}${tableHint(list, linesOf, sameFile)}`,
    evidence: list.map((pair) => `${rangeOf(pair.target)} <-> ${rangeOf(pair.source)}`).join('; '),
  };
}

function emitCrossFileFindings(
  detector: Detector,
  pairs: Map<string, { first: string; second: string; windows: CloneWindow[] }>,
  findings: Finding[],
  linesOf: LinesOf,
): void {
  for (const { first, second, windows } of pairs.values()) {
    const firstRegions = mergeWindows(windows.filter((window) => window.file === first));
    const secondRegions = mergeWindows(windows.filter((window) => window.file === second));
    if (firstRegions.length === 0 || secondRegions.length === 0) continue;
    const list: ClonePair[] = secondRegions.map((target, i) => ({
      target,
      source: firstRegions[Math.min(i, firstRegions.length - 1)]!,
    }));
    findings.push(groupedFinding(detector, list, 0.82, false, linesOf));
  }
}

function isSameFileTarget(
  target: CloneWindow,
  sources: CloneWindow[],
  reported: CloneWindow[],
  logicByFile: Map<string, number[]>,
  windowSize: number,
  file: string,
): boolean {
  const size = target.endToken - target.startToken;
  const overlap = (w: CloneWindow): number => Math.max(0, Math.min(target.endToken, w.endToken) - Math.max(target.startToken, w.startToken));
  if (sources.some((w) => overlap(w) * 2 > size) || reported.some((w) => overlap(w) > 0)) return false;
  if (target.endToken - target.startToken < windowSize * 1.5) return false;
  const prefix = logicByFile.get(file)!;
  return prefix[target.endToken]! - prefix[target.startToken]! >= SAME_FILE_LOGIC_MIN;
}

function emitSameFileFindings(
  detector: Detector,
  sameFile: Map<string, { earlier: CloneWindow[]; later: CloneWindow[] }>,
  logicByFile: Map<string, number[]>,
  windowSize: number,
  findings: Finding[],
  linesOf: LinesOf,
): void {
  for (const [file, { earlier, later }] of sameFile) {
    const sources = mergeWindows(earlier);
    const reported: CloneWindow[] = [];
    const targets = mergeWindows(later).sort((a, b) => (b.endToken - b.startToken) - (a.endToken - a.startToken));
    const list: ClonePair[] = [];
    for (const target of targets) {
      if (!isSameFileTarget(target, sources, reported, logicByFile, windowSize, file)) continue;
      reported.push(target);
      list.push({ target, source: sources.find((src) => src.endToken <= target.startToken) ?? sources[0]! });
    }
    if (list.length === 0) continue;
    list.sort((a, b) => a.target.startLine - b.target.startLine);
    findings.push(groupedFinding(detector, list, 0.7, true, linesOf));
  }
}

/**
 * jscpd-inspired rolling token-window clone detector.
 */
export const duplicateBlockDetector: Detector = {
  id: 'code/duplicate-block',
  category: 'duplication',
  tier: 'structural',
  severity: 'info',
  description: 'Detects copy-pasted structural token blocks across and within source files.',
  detect(ctx: DetectorContext): Finding[] {
    const windowSize = Math.max(1, Math.floor(ctx.config.cloneMinTokens));
    const buckets = new Map<string, CloneWindow[]>();
    const logicByFile = new Map<string, number[]>();

    for (const file of ctx.files) {
      if (!isTsLikeFile(file) || /\.(test|spec|d)([-.]|$)/.test(file.relPath)) continue;
      if (/(^|\/)(locales?|i18n)\//.test(file.relPath)) continue;
      const tokens = tokenize(file);
      if (tokens.length < windowSize) continue;
      const logicPrefix = buildLogicPrefix(tokens);
      logicByFile.set(file.relPath, logicPrefix);
      addTokenWindows(file.relPath, tokens, logicPrefix, windowSize, buckets);
    }

    const pairs = new Map<string, { first: string; second: string; windows: CloneWindow[] }>();
    const sameFile = new Map<string, { earlier: CloneWindow[]; later: CloneWindow[] }>();
    for (const occurrences of buckets.values()) analyzeBucket(occurrences, windowSize, pairs, sameFile);

    const findings: Finding[] = [];
    const linesByFile = new Map(ctx.files.map((file) => [file.relPath, file.lines]));
    const linesOf: LinesOf = (file) => linesByFile.get(file);
    emitCrossFileFindings(this, pairs, findings, linesOf);
    emitSameFileFindings(this, sameFile, logicByFile, windowSize, findings, linesOf);
    return findings.sort((a, b) => a.file.localeCompare(b.file) || a.span.line - b.span.line);
  },
};
