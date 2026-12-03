import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../src/cli.js';
import {
  addFeedback,
  buildGitHubIssueDraft,
  checkFeedbackPrompt,
  isAutoNotesEnabled,
  readFeedback,
  recordAutoFeedback,
  setAutoNotesEnabled,
  summarizeFeedback,
} from '../src/core/feedback.js';

test('feedback notes persist as JSONL and summarize by rule ordered by false positives', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-feedback-'));
  try {
    assert.deepEqual(await readFeedback(dir), []);
    await addFeedback(dir, { kind: 'improvement', rule: 'ts/unused-export', note: 'resolve barrel files' });
    await addFeedback(dir, { kind: 'false-positive', rule: 'react/god-file', file: 'a.tsx', note: 'generated' });
    await addFeedback(dir, { kind: 'false-positive', rule: 'react/god-file', note: 'test fixture' });
    const entries = await readFeedback(dir);
    assert.equal(entries.length, 3);
    const md = summarizeFeedback(entries);
    assert.ok(md.indexOf('react/god-file') < md.indexOf('ts/unused-export'));
    assert.match(md, /2 false-positive/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('recordAutoFeedback is off by default, deduplicates when enabled, and checkFeedbackPrompt fires at threshold', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-auto-feedback-'));
  try {
    assert.equal(await isAutoNotesEnabled(dir), false);
    const blocked = await recordAutoFeedback(dir, { kind: 'scope-gap', rule: 'structure/graph', note: 'low resolution' });
    assert.equal(blocked, false);
    assert.deepEqual(await readFeedback(dir), []);

    await setAutoNotesEnabled(dir, true);
    assert.equal(await isAutoNotesEnabled(dir), true);

    const first = await recordAutoFeedback(dir, { kind: 'scope-gap', rule: 'structure/graph', note: 'low resolution' });
    const dup = await recordAutoFeedback(dir, { kind: 'scope-gap', rule: 'structure/graph', note: 'low resolution' });
    assert.equal(first, true);
    assert.equal(dup, false);

    for (let i = 0; i < 4; i += 1) {
      await recordAutoFeedback(dir, { kind: 'improvement', rule: `rule/${i}`, note: `note ${i}` });
    }
    const prompt1 = await checkFeedbackPrompt(dir);
    assert.equal(prompt1.suggest, true);
    assert.equal(prompt1.unreportedCount, 5);

    // Does not re-prompt until another batch of 5 accumulates
    const prompt2 = await checkFeedbackPrompt(dir);
    assert.equal(prompt2.suggest, false);

    const draft = buildGitHubIssueDraft(await readFeedback(dir));
    assert.match(draft.title, /5 local note\(s\)/);
    assert.ok(draft.url.startsWith('https://github.com/elbayoumi/unshit/issues/new?'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('unshit structure auto-records NOT ASSESSED scope-gap only after --enable-auto and notes --report/--submit require permission', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-struct-auto-'));
  try {
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/entry.ts'), "import { missing } from './missing.js';\nexport const v = missing;\n");

    // Off by default: nothing recorded yet
    assert.equal(await main(['structure', dir]), 0);
    assert.equal((await readFeedback(dir)).length, 0);

    // Enable auto-notes via CLI
    assert.equal(await main(['notes', dir, '--enable-auto']), 0);
    assert.equal(await main(['structure', dir]), 0);

    const notes = await readFeedback(dir);
    assert.equal(notes.length, 1);
    assert.equal(notes[0]?.kind, 'scope-gap');
    assert.equal(notes[0]?.rule, 'structure/graph');
    assert.equal(notes[0]?.source, 'auto');

    assert.equal(await main(['notes', dir, '--report']), 0);
    // Non-TTY --submit without --yes cancels safely without calling gh
    assert.equal(await main(['notes', dir, '--submit']), 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
