import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

async function scan(files: Record<string, string>): Promise<{ rule: string; file: string }[]> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-vue-default-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content, 'utf8');
    }
    const result = await runScan(dir, DEFAULT_CONFIG);
    return result.findings.map((f) => ({ rule: f.ruleId, file: f.file }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('default config scans .vue and .svelte files', () => {
  assert.ok(DEFAULT_CONFIG.include.includes('.vue'));
  assert.ok(DEFAULT_CONFIG.include.includes('.svelte'));
});

test('module imported only from a .vue component is not reported unused', async () => {
  const findings = await scan({
    'src/main.ts': "import App from './App.vue';\nconsole.log(App);\n",
    'src/App.vue': [
      '<template><div>{{ label }}</div></template>',
      '<script setup lang="ts">',
      "import { formatLabel } from './labels';",
      "const label = formatLabel('x');",
      '</script>',
      '',
    ].join('\n'),
    'src/labels.ts': 'export function formatLabel(v: string): string { return v.toUpperCase(); }\n',
  });
  const unused = findings.filter((f) => f.rule === 'ts/unused-file' || f.rule === 'ts/unused-export');
  assert.deepEqual(unused, []);
});

test('module imported only from a .svelte component is not reported unused', async () => {
  const findings = await scan({
    'src/main.ts': "import Widget from './Widget.svelte';\nconsole.log(Widget);\n",
    'src/Widget.svelte': "<script lang=\"ts\">\nimport { size } from './size';\n</script>\n<p>{size}</p>\n",
    'src/size.ts': 'export const size = 3;\n',
  });
  const unused = findings.filter((f) => f.rule === 'ts/unused-file' || f.rule === 'ts/unused-export');
  assert.deepEqual(unused, []);
});

test('masked component source keeps every offset and line of the original file', async () => {
  const { maskComponentScripts } = await import('../src/core/component-script.js');
  const content = '<template>\n  <p>{{ a ? "x" : "y" }}</p>\n</template>\n<script setup lang="ts">\nconst a = 1;\n</script>\n<style>p{}</style>\n';
  const masked = maskComponentScripts(content);
  assert.ok(masked);
  assert.equal(masked.length, content.length);
  assert.equal(masked.split('\n').length, content.split('\n').length);
  assert.equal(masked.indexOf('const a = 1;'), content.indexOf('const a = 1;'));
  assert.ok(!masked.includes('template') && !masked.includes('style'));
  assert.equal(maskComponentScripts('<template><div /></template>\n'), null);
});

test('code rules run on .vue script blocks and report original line numbers', async () => {
  const findings = await (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unshit-vue-rules-'));
    try {
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src/main.ts'), "import Timer from './Timer.vue';\nconsole.log(Timer);\n", 'utf8');
      await writeFile(join(dir, 'src/Timer.vue'), [
        '<template>',
        '  <div>{{ ready ? "on" : "off" }}</div>',
        '</template>',
        '<script setup lang="ts">',
        "import { ref } from 'vue';",
        'const ready = ref(false);',
        'setTimeout(() => { ready.value = true; }, 4500);',
        '</script>',
        '',
      ].join('\n'), 'utf8');
      const result = await runScan(dir, DEFAULT_CONFIG);
      return result.findings.filter((f) => f.file === 'src/Timer.vue');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })();
  const timer = findings.find((f) => f.ruleId === 'slop/magic-timer');
  assert.ok(timer, `expected magic-timer, got ${findings.map((f) => f.ruleId).join(', ')}`);
  assert.equal(timer.span.line, 7);
  // Template markup is not parsed as script, so the template ternary is not a TS finding.
  assert.ok(!findings.some((f) => f.ruleId === 'i18n/no-inline-ternary'));
});

test('god-file counts only script lines for components', async () => {
  const template = Array.from({ length: 900 }, (_, i) => `  <p>row ${i}</p>`).join('\n');
  const dir = await mkdtemp(join(tmpdir(), 'unshit-vue-god-'));
  try {
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/main.ts'), "import Big from './Big.vue';\nconsole.log(Big);\n", 'utf8');
    await writeFile(join(dir, 'src/Big.vue'), `<template>\n${template}\n</template>\n<script setup lang="ts">\nconst x = 1;\n</script>\n`, 'utf8');
    const result = await runScan(dir, DEFAULT_CONFIG);
    assert.ok(!result.findings.some((f) => f.ruleId === 'react/god-file'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
