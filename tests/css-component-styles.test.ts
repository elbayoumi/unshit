import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { UnshitConfig } from '../src/contracts.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

const TOKENS = ':root {\n  --brand: #145d40;\n  --surface: #ffffff;\n}\n';

async function driftFindings(files: Record<string, string>, overrides: Partial<UnshitConfig> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-css-component-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(join(dir, name, '..'), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const scan = await runScan(dir, { ...DEFAULT_CONFIG, ...overrides });
    return scan.findings.filter((f) => f.ruleId === 'css/design-drift');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const VUE = [
  '<template>',
  '  <div class="b" style="color:#145d40">x</div>',
  '</template>',
  '',
  '<script setup>',
  'const accent = "#145d40";',
  '</script>',
  '',
  '<style scoped>',
  '.b { background: #ffffff; border: 1px solid rgb(20, 93, 64); }',
  '</style>',
  '',
].join('\n');

test('default is off: a .vue style block adds no findings', async () => {
  const drift = await driftFindings({ 'src/tokens.css': TOKENS, 'src/Btn.vue': VUE });
  assert.equal(DEFAULT_CONFIG.scanComponentStyles, false);
  assert.equal(drift.length, 0);
});

test('scanComponentStyles reports hardcoded colors in a .vue style block with the matching token', async () => {
  const drift = await driftFindings({ 'src/tokens.css': TOKENS, 'src/Btn.vue': VUE }, { scanComponentStyles: true });
  assert.deepEqual(
    drift.map((f) => [f.file, f.span.line, f.message]),
    [
      ['src/Btn.vue', 10, 'Hardcoded color `#ffffff` (use var(--surface)).'],
      // The hint maps a token by its literal notation, so the rgb() form of --brand gets no hint.
      ['src/Btn.vue', 10, 'Hardcoded color `rgb(20, 93, 64)`.'],
    ],
  );
  assert.match(drift[0]!.evidence, /background: #ffffff/);
});

test('scanComponentStyles leaves the template style attribute and script strings alone (step 2 is out of scope)', async () => {
  const drift = await driftFindings({ 'src/tokens.css': TOKENS, 'src/Btn.vue': VUE }, { scanComponentStyles: true });
  assert.equal(drift.filter((f) => f.span.line === 2).length, 0);
  assert.equal(drift.filter((f) => f.span.line === 6).length, 0);
});

test('scanComponentStyles reads a .svelte style block', async () => {
  const svelte = [
    '<script>',
    '  let accent = "#145d40";',
    '</script>',
    '',
    '<style>',
    '  .card { color: #ffffff; }',
    '</style>',
    '',
  ].join('\n');
  const drift = await driftFindings({ 'src/tokens.css': TOKENS, 'src/Card.svelte': svelte }, { scanComponentStyles: true });
  assert.equal(drift.length, 1);
  assert.equal(drift[0]!.file, 'src/Card.svelte');
  assert.equal(drift[0]!.span.line, 6);
  assert.match(drift[0]!.message, /#ffffff/);
});

test('scanComponentStyles reads a .astro style block, which is scanned as a usage source', async () => {
  const astro = [
    '---',
    'const accent = "#145d40";',
    '---',
    '<div class="b">x</div>',
    '',
    '<style>',
    '  .b { background: #ffffff; }',
    '</style>',
    '',
  ].join('\n');
  const drift = await driftFindings({ 'src/tokens.css': TOKENS, 'src/Btn.astro': astro }, { scanComponentStyles: true });
  assert.equal(drift.length, 1);
  assert.equal(drift[0]!.file, 'src/Btn.astro');
  assert.equal(drift[0]!.span.line, 7);
});

test('scanComponentStyles strips comments with the block language: // only where the language has it', async () => {
  const scssBlock = [
    '<template><div class="b">x</div></template>',
    '<style lang="scss" scoped>',
    '  // the old brand was #145d40',
    '  .b { color: #ffffff; }',
    '</style>',
    '',
  ].join('\n');
  const plainBlock = [
    '<template><div class="b">x</div></template>',
    '<style>',
    '  .b { color: #ffffff; }',
    '</style>',
    '',
  ].join('\n');
  const drift = await driftFindings(
    { 'src/tokens.css': TOKENS, 'src/Scss.vue': scssBlock, 'src/Plain.vue': plainBlock },
    { scanComponentStyles: true },
  );
  assert.deepEqual(
    drift.map((f) => [f.file, f.span.line, f.message]),
    [
      ['src/Plain.vue', 3, 'Hardcoded color `#ffffff` (use var(--surface)).'],
      ['src/Scss.vue', 4, 'Hardcoded color `#ffffff` (use var(--surface)).'],
    ],
  );
});

test('scanComponentStyles does not treat a <style> tag inside a script string as a style block', async () => {
  const component = [
    '<script>',
    'const template = "<style>.x { color: #ffffff; }</style>";',
    'console.log(template);',
    '</script>',
    '<style>',
    '.b { color: #145d40; }',
    '</style>',
    '',
  ].join('\n');
  const drift = await driftFindings({ 'src/tokens.css': TOKENS, 'src/Str.vue': component }, { scanComponentStyles: true });
  assert.equal(drift.length, 1);
  assert.equal(drift[0]!.span.line, 6);
});

test('scanComponentStyles still needs design tokens: a token-free project reports nothing', async () => {
  const drift = await driftFindings({ 'src/Btn.vue': VUE }, { scanComponentStyles: true });
  assert.equal(drift.length, 0);
});

test('scanComponentStyles adds component findings and leaves the .css findings unchanged', async () => {
  const files = {
    'src/tokens.css': TOKENS,
    'src/card.css': '.card { color: #145d40; }\n',
    'src/Btn.vue': VUE,
  };
  const off = await driftFindings(files);
  const on = await driftFindings(files, { scanComponentStyles: true });
  assert.deepEqual(
    off.map((f) => [f.file, f.span.line]),
    [['src/card.css', 1]],
  );
  assert.deepEqual(
    on.map((f) => [f.file, f.span.line]),
    [['src/Btn.vue', 10], ['src/Btn.vue', 10], ['src/card.css', 1]],
  );
});

test('scanComponentStyles ignores :root and var() fallbacks inside a component, like stylesheets', async () => {
  const component = [
    '<template><div class="b">x</div></template>',
    '<style>',
    '  :root { --local: #ffffff; }',
    '  .b { color: var(--brand, #123456); }',
    '</style>',
    '',
  ].join('\n');
  const drift = await driftFindings({ 'src/tokens.css': TOKENS, 'src/Tok.vue': component }, { scanComponentStyles: true });
  assert.equal(drift.length, 0);
});

test('commented component styles create no drift and do not change a live style span', async () => {
  for (const ext of ['vue', 'svelte', 'astro']) {
    const file = `src/Commented.${ext}`;
    const component = [
      '<!--',
      '<style>.example { color: #abcdef; }</style>',
      '<script>',
      '-->',
      '<style scoped>',
      '  .live { color: #ffffff; }',
      '</style>',
      '<!-- <style>.later { color: #abcdef; }</style>',
    ].join('\n');
    const drift = await driftFindings(
      { 'src/tokens.css': TOKENS, [file]: component }, { scanComponentStyles: true },
    );
    assert.deepEqual(drift.map((f) => [f.file, f.span.line, f.span.column]), [[file, 6, 18]]);
    assert.match(drift[0]!.message, /use var\(--surface\)/);
  }
});

test('script comment delimiters do not hide live component styles', async () => {
  const drift = await driftFindings({
    'src/tokens.css': TOKENS,
    'src/CommentMarker.vue': [
      '<script>',
      'const marker = "<!--";',
      '</script>',
      '<style>.live { color: #ffffff; }</style>',
    ].join('\n'),
  }, { scanComponentStyles: true });
  assert.deepEqual(drift.map((f) => f.span.line), [4]);
});
