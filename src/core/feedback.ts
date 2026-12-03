import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { VERSION } from '../version.js';

const execFileAsync = promisify(execFile);

export const FEEDBACK_KINDS = ['false-positive', 'improvement', 'scope-gap'] as const;
type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_REPO = 'elbayoumi/unshit';
export const AUTO_REPORT_THRESHOLD = 5;
const AUTO_DEDUPE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface FeedbackEntry {
  at: string;
  version: string;
  kind: FeedbackKind;
  rule: string;
  file?: string;
  note: string;
  source?: 'manual' | 'auto';
}

export interface FeedbackReportState {
  autoNotesEnabled?: boolean;
  autoNotesPrompted?: boolean;
  lastPromptedTotal?: number;
  lastReportedAt?: string;
  lastReportedCount?: number;
  lastIssueUrl?: string;
}

function feedbackPath(rootDir: string): string {
  return join(rootDir, '.unshit', 'feedback.jsonl');
}

function feedbackStatePath(rootDir: string): string {
  return join(rootDir, '.unshit', 'feedback-state.json');
}

export function isFeedbackKind(value: string): value is FeedbackKind {
  return (FEEDBACK_KINDS as readonly string[]).includes(value);
}

export async function addFeedback(
  rootDir: string,
  entry: Omit<FeedbackEntry, 'at' | 'version'>,
): Promise<FeedbackEntry> {
  const full: FeedbackEntry = { at: new Date().toISOString(), version: VERSION, ...entry };
  const path = feedbackPath(rootDir);
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(full)}\n`, 'utf8');
  return full;
}

export async function readFeedback(rootDir: string): Promise<FeedbackEntry[]> {
  let raw: string;
  try {
    raw = await readFile(feedbackPath(rootDir), 'utf8');
  } catch {
    return [];
  }
  const entries: FeedbackEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as FeedbackEntry;
      if (parsed && isFeedbackKind(parsed.kind) && typeof parsed.rule === 'string') entries.push(parsed);
    } catch {
      // skip corrupt line
    }
  }
  return entries;
}

/** Markdown backlog grouped by rule, ordered by false-positive count, ready to paste into an issue. */
export function summarizeFeedback(entries: FeedbackEntry[]): string {
  if (entries.length === 0) return 'No feedback recorded yet. Use `unshit note <rule> "<text>" --kind false-positive|improvement|scope-gap`.';
  const byRule = new Map<string, FeedbackEntry[]>();
  for (const e of entries) byRule.set(e.rule, [...(byRule.get(e.rule) ?? []), e]);
  const rules = [...byRule.entries()].sort((a, b) => {
    const fp = (list: FeedbackEntry[]): number => list.filter((e) => e.kind === 'false-positive').length;
    return fp(b[1]) - fp(a[1]) || b[1].length - a[1].length;
  });
  const lines = [`# unshit feedback backlog (${entries.length} notes)`, ''];
  for (const [rule, list] of rules) {
    const counts = FEEDBACK_KINDS.map((k) => `${list.filter((e) => e.kind === k).length} ${k}`).join(', ');
    lines.push(`## ${rule} — ${counts}`);
    for (const e of list) lines.push(`- [${e.kind}] ${e.note}${e.file ? ` (${e.file})` : ''} — v${e.version}, ${e.at.slice(0, 10)}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

export async function readFeedbackState(rootDir: string): Promise<FeedbackReportState> {
  try {
    const raw = await readFile(feedbackStatePath(rootDir), 'utf8');
    const parsed = JSON.parse(raw) as FeedbackReportState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function writeFeedbackState(rootDir: string, state: FeedbackReportState): Promise<void> {
  const path = feedbackStatePath(rootDir);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

export async function setAutoNotesEnabled(rootDir: string, enabled: boolean): Promise<void> {
  const state = await readFeedbackState(rootDir);
  await writeFeedbackState(rootDir, {
    ...state,
    autoNotesEnabled: enabled,
    autoNotesPrompted: true,
  });
}

export async function isAutoNotesEnabled(rootDir: string): Promise<boolean> {
  if (process.env.UNSHIT_NO_AUTO_NOTES === '1') return false;
  if (process.env.UNSHIT_AUTO_NOTES === '1') return true;
  const state = await readFeedbackState(rootDir);
  return state.autoNotesEnabled === true;
}

/**
 * Records an automatic tool-observation note in `.unshit/feedback.jsonl` only when
 * opt-in auto-notes are enabled, deduplicating identical notes within 7 days.
 */
export async function recordAutoFeedback(
  rootDir: string,
  entry: Omit<FeedbackEntry, 'at' | 'version' | 'source'>,
): Promise<boolean> {
  if (!(await isAutoNotesEnabled(rootDir))) return false;
  try {
    const existing = await readFeedback(rootDir);
    const now = Date.now();
    const isDuplicate = existing.some((e) =>
      e.version === VERSION
      && e.kind === entry.kind
      && e.rule === entry.rule
      && e.note === entry.note
      && (now - Date.parse(e.at)) < AUTO_DEDUPE_WINDOW_MS);
    if (isDuplicate) return false;
    await addFeedback(rootDir, { ...entry, source: 'auto' });
    return true;
  } catch {
    return false;
  }
}

export async function shouldSuggestEnableAutoNotes(rootDir: string): Promise<boolean> {
  if (process.env.UNSHIT_NO_AUTO_NOTES === '1') return false;
  const state = await readFeedbackState(rootDir);
  if (state.autoNotesEnabled === true || state.autoNotesPrompted === true) return false;
  await writeFeedbackState(rootDir, { ...state, autoNotesPrompted: true }).catch(() => {});
  return true;
}

export function getUnreportedFeedback(entries: FeedbackEntry[], state: FeedbackReportState): FeedbackEntry[] {
  if (!state.lastReportedAt) return entries;
  const cutoff = Date.parse(state.lastReportedAt);
  if (!Number.isFinite(cutoff)) return entries;
  return entries.filter((e) => Date.parse(e.at) > cutoff);
}

/**
 * Returns a one-line prompt suggestion when unreported notes cross the threshold
 * and the user has not been prompted for this batch yet.
 */
export async function checkFeedbackPrompt(
  rootDir: string,
  threshold = AUTO_REPORT_THRESHOLD,
): Promise<{ suggest: boolean; unreportedCount: number }> {
  const entries = await readFeedback(rootDir);
  if (entries.length === 0) return { suggest: false, unreportedCount: 0 };
  const state = await readFeedbackState(rootDir);
  const unreported = getUnreportedFeedback(entries, state);
  const lastPrompted = state.lastPromptedTotal ?? 0;
  if (unreported.length >= threshold && entries.length - lastPrompted >= threshold) {
    await writeFeedbackState(rootDir, { ...state, lastPromptedTotal: entries.length }).catch(() => {});
    return { suggest: true, unreportedCount: unreported.length };
  }
  return { suggest: false, unreportedCount: unreported.length };
}

export function buildGitHubIssueDraft(entries: FeedbackEntry[]): {
  title: string;
  body: string;
  url: string;
} {
  const topRules = [...new Set(entries.map((e) => e.rule))].slice(0, 3).join(', ');
  const title = `Feedback: ${entries.length} local note(s) on v${VERSION}${topRules ? ` (${topRules})` : ''}`;
  const body = [
    `Submitted from \`unshit\` v${VERSION} (Node ${process.version}, ${process.platform}).`,
    '',
    summarizeFeedback(entries),
  ].join('\n');
  const params = new URLSearchParams({ title, body: body.slice(0, 6000) });
  const url = `https://github.com/${FEEDBACK_REPO}/issues/new?${params.toString()}`;
  return { title, body, url };
}

export async function submitGitHubIssue(
  rootDir: string,
  entries: FeedbackEntry[],
): Promise<{ url: string }> {
  const draft = buildGitHubIssueDraft(entries);
  const { stdout } = await execFileAsync(
    'gh',
    ['issue', 'create', '--repo', FEEDBACK_REPO, '--title', draft.title, '--body', draft.body],
    { cwd: rootDir },
  );
  const issueUrl = stdout.trim();
  const state = await readFeedbackState(rootDir);
  await writeFeedbackState(rootDir, {
    ...state,
    lastReportedAt: new Date().toISOString(),
    lastReportedCount: entries.length,
    lastPromptedTotal: (await readFeedback(rootDir)).length,
    lastIssueUrl: issueUrl,
  });
  return { url: issueUrl };
}
