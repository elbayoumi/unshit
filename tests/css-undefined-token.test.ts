import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { DEFAULT_CONFIG } from '../src/config.js';
import type { UnshitConfig } from '../src/contracts.js';
import { runScan } from '../src/core/scanner.js';

// A custom property definition must exist for css/undefined-token to activate.
const TOKENS = ':root { --brand: #145d40; --surface: #ffffff; }\n';

async function undefinedTokenFindings(
  files: Record<string, string>,
  overrides: Partial<UnshitConfig> = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-css-undefined-token-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const full = join(dir, name);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content, 'utf8');
    }
    const scan = await runScan(dir, { ...DEFAULT_CONFIG, ...overrides });
    return scan.findings.filter((f) => f.ruleId === 'css/undefined-token');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('a fallback on a token the project defines is not reported', async () => {
  const found = await undefinedTokenFindings({
    'styles.css': `${TOKENS}.a { color: var(--brand, #000000); }\n`,
  });
  assert.equal(found.length, 0);
});

test('a definition in another stylesheet counts, so the fallback stays quiet', async () => {
  const found = await undefinedTokenFindings({
    'tokens.css': TOKENS,
    'card.css': '.a { color: var(--brand, #000000); }\n',
  });
  assert.equal(found.length, 0);
});

test('a fallback on a token nothing defines is reported', async () => {
  const found = await undefinedTokenFindings({
    'styles.css': `${TOKENS}.a { color: var(--brand-strong, #000000); }\n`,
  });
  assert.equal(found.length, 1);
  assert.match(found[0]!.message, /--brand-strong/);
  assert.equal(found[0]!.file, 'styles.css');
});

test('a token listed in runtimeTokens is not reported', async () => {
  const found = await undefinedTokenFindings(
    { 'styles.css': `${TOKENS}.a { color: var(--brand-strong, #000000); }\n` },
    { runtimeTokens: ['--brand-strong'] },
  );
  assert.equal(found.length, 0);
});

test('runtimeTokens entries work with or without the leading dashes', async () => {
  const found = await undefinedTokenFindings(
    { 'styles.css': `${TOKENS}.a { color: var(--brand-strong, #000000); }\n` },
    { runtimeTokens: ['brand-strong'] },
  );
  assert.equal(found.length, 0);
});

test('excluded vendor and compiled stylesheets are not reported', async () => {
  const found = await undefinedTokenFindings({
    'styles.css': `${TOKENS}.a { color: var(--brand, #000000); }\n`,
    'vendor/pkg/lib.css': '.b { color: var(--missing, #111111); }\n',
    'public/build/app.css': '.c { color: var(--missing, #222222); }\n',
  });
  assert.equal(found.length, 0);
});

test('a project with no custom properties at all stays quiet', async () => {
  const found = await undefinedTokenFindings({
    'styles.css': '.a { color: var(--brand, #000000); }\n',
  });
  assert.equal(found.length, 0);
});

test('a nested fallback chain reports the undefined outer token only', async () => {
  const found = await undefinedTokenFindings({
    'styles.css': `${TOKENS}.a { color: var(--outer, var(--brand, #000000)); }\n`,
  });
  assert.equal(found.length, 1);
  assert.match(found[0]!.message, /--outer/);
});

test('a var() with no fallback is never reported', async () => {
  const found = await undefinedTokenFindings({
    'styles.css': `${TOKENS}.a { color: var(--brand-strong); }\n`,
  });
  assert.equal(found.length, 0);
});

test('a mention inside a comment is not a use', async () => {
  const found = await undefinedTokenFindings({
    'styles.css': `${TOKENS}.a { color: var(--brand, #000000); }\n/* legacy: var(--ghost, #000000) */\n`,
  });
  assert.equal(found.length, 0);
});

const COMPONENT = (style: string) =>
  `<template><div class="b">x</div></template>\n<script setup>\nconst a = 1;\n</script>\n<style scoped>\n${style}\n</style>\n`;

test('with scanComponentStyles, a component style block fallback is reported', async () => {
  const found = await undefinedTokenFindings(
    {
      'tokens.css': TOKENS,
      'Btn.vue': COMPONENT('.b { color: var(--brand-strong, #000000); }'),
    },
    { scanComponentStyles: true },
  );
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, 'Btn.vue');
  assert.match(found[0]!.message, /--brand-strong/);
});

test('with scanComponentStyles, a token declared in a component counts as defined', async () => {
  const found = await undefinedTokenFindings(
    {
      'tokens.css': TOKENS,
      'Btn.vue': COMPONENT('.b { --local: #111111; color: var(--local, #000000); }'),
    },
    { scanComponentStyles: true },
  );
  assert.equal(found.length, 0);
});

test('without scanComponentStyles, component style blocks are not read', async () => {
  const found = await undefinedTokenFindings({
    'tokens.css': TOKENS,
    'Btn.vue': COMPONENT('.b { color: var(--brand-strong, #000000); }'),
  });
  assert.equal(found.length, 0);
});
