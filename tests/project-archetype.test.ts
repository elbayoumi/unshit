import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileEntry } from '../src/contracts.js';
import { inferArchetype } from '../src/core/project-archetype.js';

function entry(relPath: string, content = ''): FileEntry {
  const dot = relPath.lastIndexOf('.');
  const ext = dot >= 0 ? relPath.slice(dot) : '';
  return {
    absPath: `/repo/${relPath}`,
    relPath,
    ext,
    content,
    lines: content.split('\n'),
  };
}

test('inferArchetype ignores benchmark/test/fixture react signals and string literals in node-lib repos', () => {
  const files = [
    entry('src/index.ts', 'export const main = 1;\n'),
    entry('src/core/scanner.ts', 'const example = "import { useState } from \'react\'";\nexport const s = example;\n'),
    entry(
      'benchmark/recall-extra/synthetic-react.mjs',
      'const content = [\n  "import { useState, useEffect } from \'react\';",\n].join("\\n");\n',
    ),
    entry(
      'benchmark/recall-extra/inject.mjs',
      'export function gen() {\n  return `import { useState } from \'react\';`;\n}\n',
    ),
    entry('tests/ui-fixture.test.tsx', "import React from 'react';\nexport const F = () => <div />;\n"),
    entry('fixtures/vite-sample/vite.config.ts', 'export default {};\n'),
  ];

  const archetype = inferArchetype(files, 0, new Set(['package.json', 'tsconfig.json']));
  assert.equal(archetype, 'node-lib');
});

test('inferArchetype still detects real vite-react, next-app, and monorepo projects', () => {
  const viteFiles = [
    entry('src/main.tsx', "import React from 'react';\nexport const root = React;\n"),
    entry('src/App.tsx', 'export function App() { return null; }\n'),
  ];
  assert.equal(inferArchetype(viteFiles, 0, new Set(['package.json'])), 'vite-react');

  const viteMultiline = [
    entry('src/Widget.tsx', "import {\n  useState,\n  useEffect,\n} from 'react';\nexport const W = [useState, useEffect];\n"),
  ];
  assert.equal(inferArchetype(viteMultiline, 0, new Set(['package.json'])), 'vite-react');

  const nextFiles = [
    entry('next.config.mjs', 'export default {};\n'),
    entry('src/app/page.tsx', "import React from 'react';\nexport default function Page() { return null; }\n"),
  ];
  assert.equal(inferArchetype(nextFiles, 0, new Set(['package.json'])), 'next-app');

  assert.equal(inferArchetype(viteFiles, 2, new Set(['package.json'])), 'monorepo');
});
