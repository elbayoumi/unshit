import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { FileEntry, Finding } from '../src/contracts.js';
import { BUILTIN_DETECTORS } from '../src/detectors/index.js';
import { RULE_CARDS } from '../src/standards/cards.js';
import { buildStandardsReport, languageOf } from '../src/standards/report.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
/** Matches verified by reading the cited definition. Adding one needs the same check. */
const EXACT_MATCHES = new Set(['https://cwe.mitre.org/data/definitions/1047.html']);

test('standards cards: every card names a real rule once', () => {
  const ids = new Set(BUILTIN_DETECTORS.map((d) => d.id));
  const seen = new Set<string>();
  for (const card of RULE_CARDS) {
    assert.ok(ids.has(card.ruleId), `${card.ruleId} is not a detector`);
    assert.ok(!seen.has(card.ruleId), `${card.ruleId} has two cards`);
    seen.add(card.ruleId);
    const detector = BUILTIN_DETECTORS.find((d) => d.id === card.ruleId)!;
    assert.equal(card.severity, detector.severity, `${card.ruleId} severity drifted from the detector`);
  }
});

test('standards cards: required fields and fixtures exist', () => {
  const tracked = readFileSync(join(ROOT, 'benchmark', 'frozen', 'run.mjs'), 'utf8');
  for (const card of RULE_CARDS) {
    assert.ok(tracked.includes(`'${card.ruleId}'`), `${card.ruleId} is not a frozen-suite rule`);
    assert.ok(card.references.length > 0 && card.exclusions.length > 0 && card.falsePositiveExamples.length > 0, card.ruleId);
    assert.ok(Object.keys(card.languages).length > 0, card.ruleId);
    for (const name of card.falsePositiveExamples) {
      assert.ok(existsSync(join(ROOT, 'benchmark', 'frozen', 'hard-negatives', name)), `${card.ruleId}: missing hard-negative ${name}`);
    }
  }
});

test('standards cards: citations never overstate a match', () => {
  for (const card of RULE_CARDS) {
    for (const ref of card.references) {
      assert.match(ref.url, /^https:\/\//);
      if (ref.kind === 'project-policy') assert.equal(ref.match, 'none', `${card.ruleId}: policy cannot match a standard`);
      if (ref.match === 'exact') assert.ok(EXACT_MATCHES.has(ref.url), `${card.ruleId}: exact match to ${ref.url} was not verified`);
      if (ref.kind === 'standard') assert.equal(ref.match, 'related', `${card.ruleId}: an ISO catalogue page is context only`);
    }
    const text = JSON.stringify(card);
    assert.doesNotMatch(text, /required by (iso|the standard)|iso (requires|mandates)|complies with iso|iso[- ]certified/i, card.ruleId);
  }
});

function file(relPath: string): FileEntry {
  return { absPath: `/x/${relPath}`, relPath, ext: relPath.slice(relPath.lastIndexOf('.')), content: '', lines: [''] };
}

test('standards report: unassessed languages report null, not zero', () => {
  const report = buildStandardsReport([file('a.ts'), file('b.php'), file('c.rs')], [] as Finding[]);
  const php = report.languages.find((l) => l.language === 'php')!;
  assert.ok(php.rules.every((r) => r.status === 'not-assessed' && r.findings === null));
  const ts = report.languages.find((l) => l.language === 'js-ts')!;
  assert.ok(ts.rules.some((r) => r.status === 'measured' && r.findings === 0));
  const rust = report.languages.find((l) => l.language === 'rust')!;
  assert.equal(rust.rules.find((r) => r.ruleId === 'arch/import-cycle')!.status, 'advisory');
  assert.equal(rust.rules.find((r) => r.ruleId === 'code/high-complexity')!.status, 'not-assessed');
});

test('standards report: findings are attributed by language', () => {
  const finding = { ruleId: 'react/god-file', file: 'big.rs' } as Finding;
  const report = buildStandardsReport([file('big.rs'), file('a.ts')], [finding]);
  assert.equal(report.languages.find((l) => l.language === 'rust')!.rules.find((r) => r.ruleId === 'react/god-file')!.findings, 1);
  assert.equal(report.languages.find((l) => l.language === 'js-ts')!.rules.find((r) => r.ruleId === 'react/god-file')!.findings, 0);
  assert.equal(languageOf('Makefile'), 'other');
});

test('standards report: a disabled rule is not a zero', () => {
  const report = buildStandardsReport([file('a.ts')], [] as Finding[], undefined, new Set(['react/god-file']));
  const row = report.languages.find((l) => l.language === 'js-ts')!.rules.find((r) => r.ruleId === 'react/god-file')!;
  assert.equal(row.status, 'disabled');
  assert.equal(row.findings, null);
  assert.match(row.basis, /turns this rule off/);
  const other = report.languages.find((l) => l.language === 'js-ts')!.rules.find((r) => r.ruleId !== 'react/god-file')!;
  assert.notEqual(other.status, 'disabled');
  assert.ok(report.notes.some((n) => n.startsWith('disabled:')));
});
