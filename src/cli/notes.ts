import { createInterface } from 'node:readline/promises';
import { getFlag, getOpt, getTargetPath } from './shared.js';

export async function runNoteCommand(rest: string[]): Promise<number> {
  const { addFeedback, isFeedbackKind, FEEDBACK_KINDS } = await import('../core/feedback.js');
  const positional = rest.filter((a, i) => !a.startsWith('-') && !['--kind', '--file'].includes(rest[i - 1] ?? ''));
  const [rule, ...noteParts] = positional;
  const kind = getOpt(rest, '--kind') ?? 'false-positive';
  if (!rule || noteParts.length === 0 || !isFeedbackKind(kind)) {
    console.error(`Usage: unshit note <rule-id|general> "<what is wrong or missing>" [--kind ${FEEDBACK_KINDS.join('|')}] [--file <path>]`);
    return 2;
  }
  await addFeedback(process.cwd(), { kind, rule, file: getOpt(rest, '--file'), note: noteParts.join(' '), source: 'manual' });
  console.log(`Recorded ${kind} for ${rule} in .unshit/feedback.jsonl`);
  return 0;
}

async function confirmSubmission(count: number, repo: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`Submit ${count} note(s) as a GitHub issue on ${repo} using your gh account? [y/N] `);
    return /^y(?:es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

export async function runNotesCommand(rest: string[]): Promise<number> {
  const {
    FEEDBACK_REPO,
    buildGitHubIssueDraft,
    getUnreportedFeedback,
    readFeedback,
    readFeedbackState,
    setAutoNotesEnabled,
    submitGitHubIssue,
    summarizeFeedback,
  } = await import('../core/feedback.js');
  const targetDir = getTargetPath(rest);

  if (getFlag(rest, '--enable-auto')) {
    await setAutoNotesEnabled(targetDir, true);
    console.log('Enabled automatic local tool-note recording in .unshit/feedback.jsonl.');
    return 0;
  }
  if (getFlag(rest, '--disable-auto')) {
    await setAutoNotesEnabled(targetDir, false);
    console.log('Disabled automatic local tool-note recording.');
    return 0;
  }

  const entries = await readFeedback(targetDir);
  if (getFlag(rest, '--json')) {
    console.log(JSON.stringify(entries, null, 2));
    return 0;
  }

  const wantsReport = getFlag(rest, '--report');
  const wantsSubmit = getFlag(rest, '--submit');
  if (!wantsReport && !wantsSubmit) {
    console.log(summarizeFeedback(entries));
    return 0;
  }

  const state = await readFeedbackState(targetDir);
  const unreported = getUnreportedFeedback(entries, state);
  const targetEntries = unreported.length > 0 ? unreported : entries;
  if (targetEntries.length === 0) {
    console.log('No feedback notes to report yet.');
    return 0;
  }

  const draft = buildGitHubIssueDraft(targetEntries);
  console.log(`Target repo: ${FEEDBACK_REPO}`);
  console.log(`Title: ${draft.title}`);
  console.log('');
  console.log(draft.body);
  console.log('');
  console.log(`GitHub URL: ${draft.url}`);

  if (!wantsSubmit) return 0;

  const approved = getFlag(rest, '--yes') || await confirmSubmission(targetEntries.length, FEEDBACK_REPO);
  if (!approved) {
    console.log('Cancelled. Pass --yes (or confirm interactively) to submit via `gh issue create`, or open the URL above.');
    return 0;
  }

  try {
    const { url } = await submitGitHubIssue(targetDir, targetEntries);
    console.log(`Created GitHub issue: ${url}`);
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Failed to submit via gh CLI (${msg}). You can open the pre-filled URL above in your browser.`);
    return 1;
  }
}
