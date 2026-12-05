import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { safeRelativePathSync } from './rel-path.js';
import { loadConfig } from '../config.js';
import type { DetectorContext, FileEntry, Finding, UnshitConfig } from '../contracts.js';
import { isCacheableDetector } from '../core/cache.js';
import { findingFingerprint, isWaived } from '../core/finding-utils.js';
import { BUILTIN_DETECTORS } from '../detectors/index.js';
import { collectWorkspace, collectWorkspacePaths, createSourceFileForEntry } from '../walker.js';

const CROSS_FILE_PATCH_LIMIT = 1500;

type PatchCheckInput = {
  /** File the proposed edit concerns (diff mode: defaults to the diff's `+++` path). */
  path?: string;
  /** Unified diff applied to the current file content. */
  diff?: string;
  /** Proposed full file content (alternative to diff). */
  content?: string;
};

type PatchCheckOutput =
  | { path: string; verdict: 'pass' | 'fail'; introduced: Finding[] }
  | { error: string };

type ProposedEdit = { path: string; content: string };

interface DiffOp {
  kind: 'context' | 'remove' | 'add';
  text: string;
}

interface DiffHunk {
  oldStart: number;
  ops: DiffOp[];
}

interface DiffSection {
  path: string | null;
  hunks: DiffHunk[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function cleanDiffPath(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '/dev/null') return null;
  return trimmed.startsWith('b/') || trimmed.startsWith('a/') ? trimmed.slice(2) : trimmed;
}

/** Appends one hunk line (`+`, `-`, or ` `) to the in-progress hunk. */
function pushDiffOp(hunk: DiffHunk, line: string): void {
  if (line.startsWith('+')) hunk.ops.push({ kind: 'add', text: line.slice(1) });
  else if (line.startsWith('-')) hunk.ops.push({ kind: 'remove', text: line.slice(1) });
  else hunk.ops.push({ kind: 'context', text: line.slice(1) });
}

/** Parses the file sections of a unified diff: `---`/`+++` headers plus their hunks. */
function parseDiff(diff: string): DiffSection[] {
  const sections: DiffSection[] = [];
  let current: DiffSection | null = null;
  let hunk: DiffHunk | null = null;
  for (const line of diff.split(/\r?\n/)) {
    const match = HUNK_RE.exec(line);
    if (match && current) {
      hunk = { oldStart: Number(match[1]), ops: [] };
      current.hunks.push(hunk);
    } else if (hunk) {
      pushDiffOp(hunk, line);
    } else if (line.startsWith('--- ')) {
      current = { path: null, hunks: [] };
      sections.push(current);
    } else if (line.startsWith('+++ ') && current && current.path === null) {
      current.path = cleanDiffPath(line.slice(4));
    }
  }
  return sections.filter((section) => section.hunks.length > 0);
}

/** Applies parsed hunks to `content`, returning the resulting file text. */
function applyHunks(content: string, hunks: DiffHunk[]): string {
  const oldLines = splitLines(content);
  const out: string[] = [];
  let oldIdx = 0;
  for (const hunk of hunks) {
    const start = Math.max(0, hunk.oldStart - 1);
    while (oldIdx < start && oldIdx < oldLines.length) out.push(oldLines[oldIdx++] as string);
    for (const op of hunk.ops) {
      if (op.kind === 'context') {
        if (oldIdx < oldLines.length) out.push(oldLines[oldIdx] as string);
        oldIdx += 1;
      } else if (op.kind === 'remove') {
        oldIdx += 1;
      } else {
        out.push(op.text);
      }
    }
  }
  while (oldIdx < oldLines.length) out.push(oldLines[oldIdx++] as string);
  const joined = out.join('\n');
  return content.endsWith('\n') && joined.length > 0 ? `${joined}\n` : joined;
}

async function readFileSafe(rootDir: string, relPath: string): Promise<string> {
  try {
    return await readFile(resolve(rootDir, relPath), 'utf8');
  } catch {
    return '';
  }
}

function buildFileEntry(rootDir: string, relPath: string, content: string): FileEntry {
  const ext = extname(relPath).toLowerCase();
  return {
    absPath: resolve(rootDir, relPath),
    relPath,
    ext,
    content,
    lines: splitLines(content),
  };
}

function normalizeRelPath(raw: string): string {
  return raw.replaceAll('\\', '/').replace(/^\.\//, '');
}

/**
 * Runs enabled detectors on the given in-memory file set and returns findings
 * the same way `runScan` does (waiver + dedup + sort), releasing per-file ASTs immediately.
 */
function scanContents(
  rootDir: string,
  config: UnshitConfig,
  files: FileEntry[],
  manifests: string[],
  perFileTargets: Set<string>,
  includeCrossFile: boolean,
): Finding[] {
  const disabled = new Set(config.disabledRules);
  const detectors = BUILTIN_DETECTORS.filter((d) => !disabled.has(d.id));
  const perFileDetectors = detectors.filter((d) => isCacheableDetector(d));
  const crossFileDetectors = includeCrossFile ? detectors.filter((d) => !isCacheableDetector(d)) : [];
  const fileMap = new Map(files.map((f) => [f.relPath, f]));
  const seen = new Set<string>();
  const findings: Finding[] = [];

  const pushFindings = (batch: Finding[]): void => {
    for (const finding of batch) {
      const file = fileMap.get(finding.file);
      if (file && isWaived(file.lines, finding)) continue;
      const key = `${finding.ruleId}|${finding.file}|${finding.span.line}|${finding.span.column}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(finding);
    }
  };

  for (const file of files) {
    if (!perFileTargets.has(file.relPath)) continue;
    const parsed = createSourceFileForEntry(file);
    if (parsed) file.sourceFile = parsed;
    try {
      const ctx: DetectorContext = { rootDir, config, files: [file], manifests };
      for (const detector of perFileDetectors) pushFindings(detector.detect(ctx));
    } finally {
      if (parsed) file.sourceFile = undefined;
    }
  }

  if (crossFileDetectors.length > 0) {
    const ctx: DetectorContext = { rootDir, config, files, manifests };
    for (const detector of crossFileDetectors) pushFindings(detector.detect(ctx));
  }

  findings.sort((a, b) =>
    a.file.localeCompare(b.file)
    || a.span.line - b.span.line
    || a.span.column - b.span.column
    || a.ruleId.localeCompare(b.ruleId),
  );
  return findings;
}

/** Builds the proposed edits from a unified diff (diff mode). */
async function buildProposedEdits(rootDir: string, input: PatchCheckInput): Promise<ProposedEdit[] | { error: string }> {
  const parsed = parseDiff(input.diff as string);
  if (parsed.length === 0) return { error: 'Could not parse the diff: no hunks found.' };

  const rawPaths: string[] = [];
  for (const section of parsed) {
    const rawPath = input.path ?? section.path;
    if (!rawPath) return { error: 'The diff has no file path (expected a +++ b/<path> header).' };
    rawPaths.push(rawPath);
  }

  const paths: string[] = [];
  for (const rawPath of rawPaths) {
    const safe = safeRelativePathSync(rootDir, rawPath);
    if ('error' in safe) return safe;
    paths.push(safe.path);
  }

  const edits: ProposedEdit[] = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const path = paths[i] as string;
    const section = parsed[i] as DiffSection;
    edits.push({ path, content: applyHunks(await readFileSafe(rootDir, path), section.hunks) });
  }
  return edits;
}

/** Collects findings in the after-state that are new versus the before-state (fingerprint diff). */
function introducedFindings(scan: Finding[], beforeKeys: Set<string>, seen: Set<string>): Finding[] {
  const fresh: Finding[] = [];
  for (const finding of scan) {
    const key = findingFingerprint(finding);
    if (beforeKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    fresh.push(finding);
  }
  return fresh;
}

/**
 * Read-only charter: runs the real scanner/detectors on in-memory proposed content
 * and reports only the findings the patch would introduce (new fingerprints) versus
 * the current file content. Nothing is written to disk.
 */
export async function checkPatch(rootDir: string, input: PatchCheckInput): Promise<PatchCheckOutput> {
  const hasDiff = typeof input.diff === 'string' && input.diff.length > 0;
  const hasContent = typeof input.content === 'string' && typeof input.path === 'string';
  if (!hasDiff && !hasContent) {
    return { error: 'Provide either a unified diff or a { path, content } proposed edit.' };
  }

  let proposed: ProposedEdit[] | { error: string };
  if (hasDiff) {
    proposed = await buildProposedEdits(rootDir, input);
  } else {
    const safe = safeRelativePathSync(rootDir, input.path as string);
    if ('error' in safe) return safe;
    proposed = [{ path: safe.path, content: input.content as string }];
  }
  if ('error' in proposed) return proposed;

  const editedPaths = new Set(proposed.map((p) => p.path));
  const config = await loadConfig(rootDir);
  const { paths } = await collectWorkspacePaths(rootDir, config);
  const includeCrossFile = paths.length <= CROSS_FILE_PATCH_LIMIT;
  const { files, manifests } = await collectWorkspace(rootDir, config, {
    lazyAst: true,
    onlyFiles: includeCrossFile ? undefined : editedPaths,
  });
  const beforeKeys = new Set(
    scanContents(rootDir, config, files, manifests ?? [], editedPaths, includeCrossFile).map((f) => findingFingerprint(f)),
  );

  const afterFiles = [...files];
  const introduced: Finding[] = [];
  const seen = new Set<string>();
  for (const edit of proposed) {
    const entry = buildFileEntry(rootDir, edit.path, edit.content);
    const idx = afterFiles.findIndex((f) => f.relPath === edit.path);
    if (idx >= 0) afterFiles[idx] = entry;
    else afterFiles.push(entry);
    const target = includeCrossFile ? editedPaths : new Set([edit.path]);
    const afterFindings = scanContents(rootDir, config, afterFiles, manifests ?? [], target, includeCrossFile);
    introduced.push(...introducedFindings(afterFindings, beforeKeys, seen));
  }

  return { path: proposed[0]?.path ?? '', verdict: introduced.length > 0 ? 'fail' : 'pass', introduced };
}
