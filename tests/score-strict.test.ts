import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';
import { computeScore } from '../src/core/scorer.js';
import type { FileEntry, Finding } from '../src/contracts.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const BIN = join(ROOT, 'bin', 'unshit.js');

function finding(severity: Finding['severity']): Finding {
  return {
    ruleId: 'react/god-file',
    category: 'architecture',
    tier: 'heuristic',
    severity,
    fixability: 'ai',
    confidence: 0.9,
    file: 'src/big.ts',
    span: { line: 1, column: 1 },
    message: 'x',
    evidence: 'x',
  };
}

function filesOf(lineCount: number, count = 1): FileEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    absPath: `/p/f${i}.ts`,
    relPath: `f${i}.ts`,
    ext: '.ts',
    content: '',
    lines: Array.from({ length: lineCount }, () => 'x'),
  }));
}

test('default score is unchanged by the strict option existing', () => {
  const files = filesOf(4000, 10);
  const findings = [finding('warn'), finding('warn'), finding('error')];
  const withoutOptions = computeScore(files, findings);
  const withEmptyOptions = computeScore(files, findings, {});
  assert.deepEqual(withoutOptions, withEmptyOptions);
  assert.equal(withoutOptions.strict, undefined);
  assert.equal(withoutOptions.absolutePenalty, undefined);
});

test('strict scoring stops codebase size from diluting findings', () => {
  const findings = Array.from({ length: 9 }, () => finding('warn'));
  const small = computeScore(filesOf(500, 2), findings);
  const large = computeScore(filesOf(4000, 10), findings);
  const smallStrict = computeScore(filesOf(500, 2), findings, { strict: true });
  const largeStrict = computeScore(filesOf(4000, 10), findings, { strict: true });
  // Density alone gives a large codebase an A for nine warnings.
  assert.ok(large.score >= 95);
  assert.equal(large.grade, 'A');
  // Strict scoring keeps the same findings from reading as an A.
  assert.ok(largeStrict.score < large.score);
  assert.ok(largeStrict.score <= 90);
  assert.ok(smallStrict.score < small.score);
  assert.equal(largeStrict.strict, true);
  assert.ok((largeStrict.absolutePenalty ?? 0) > 0);
});

test('strict scoring is opt-in and CLI-scoped to `score`', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unshit-strict-'));
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{"name":"x"}', 'utf8');
    for (let f = 0; f < 3; f++) {
      writeFileSync(
        join(dir, `src/big${f}.ts`),
        Array.from({ length: 400 }, (_, i) => `const v${f}_${i} = ${i};`).join('\n'),
        'utf8',
      );
    }
    const plain = spawnSync(process.execPath, [BIN, 'score', dir, '--json', '--no-cache'], { encoding: 'utf8' });
    assert.equal(plain.status, 0, plain.stderr);
    const plainScore = JSON.parse(plain.stdout) as { score: number; strict?: boolean };
    assert.equal(plainScore.strict, undefined);

    const strict = spawnSync(process.execPath, [BIN, 'score', dir, '--json', '--strict', '--no-cache'], { encoding: 'utf8' });
    assert.equal(strict.status, 0, strict.stderr);
    const strictScore = JSON.parse(strict.stdout) as { score: number; strict?: boolean; absolutePenalty?: number };
    assert.equal(strictScore.strict, true);
    assert.ok((strictScore.absolutePenalty ?? 0) > 0);
    assert.ok(strictScore.score < plainScore.score);

    const wrongCommand = spawnSync(process.execPath, [BIN, 'scan', dir, '--strict', '--no-cache'], { encoding: 'utf8' });
    assert.equal(wrongCommand.status, 2);
    assert.match(wrongCommand.stderr, /--strict is only supported by `unshit score`/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('strict scoring is deterministic for the same input', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unshit-strict-det-'));
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src/big.ts'), Array.from({ length: 400 }, (_, i) => `export const v${i} = ${i};`).join('\n'), 'utf8');
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const a = computeScore(scan.files, scan.findings, { strict: true });
    const b = computeScore(scan.files, scan.findings, { strict: true });
    assert.deepEqual(a, b);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
