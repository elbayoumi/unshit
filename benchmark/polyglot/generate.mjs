#!/usr/bin/env node
// Deterministic synthetic polyglot (Rust/Python/Dart/CSS) corpus generator and
// injectors for unshit's polyglot + CSS structural rules.
//
// This module is both a library (imported by run.mjs and tests) and a CLI:
//   node benchmark/polyglot/generate.mjs <outDir> [seed]

import { mkdirSync, writeFileSync, existsSync, rmSync, cpSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { mulberry32, pickN, listSourceFiles as rawListSourceFiles, wilson95, shuffle } from '../recall/lib.mjs';

export { mulberry32, pickN, wilson95, shuffle };
export { wilson95 as wilson } from '../recall/lib.mjs';

const POLYGLOT_EXTS = new Set(['.rs', '.py', '.dart', '.css', '.scss']);

const EXCLUDED = /(^|\/)(fixtures|__fixtures__|\.oss-bench|research|benchmark\/frozen|\.unshit|playwright-report|vendor|storage|__pycache__|venv|\.venv|\.dart_tool|static\/lib|tests?|__tests__)\//;

export function listPolyglotFiles(root, exts = POLYGLOT_EXTS) {
  return rawListSourceFiles(root, exts).filter((f) => !EXCLUDED.test(`/${f}/`));
}

export const listSourceFiles = listPolyglotFiles;

export const RULE_IDS = [
  'rust/no-unwrap',
  'dart/no-dynamic-or-print',
  'python/no-bare-except',
  'css/no-important',
  'css/design-drift',
  'css/duplicate-selector',
];

const DEFAULT_POSITIVES = 15;
const DEFAULT_NEGATIVES = 10;

function writeFileEnsured(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

import { readFileSync } from 'node:fs';

function appendText(filePath, text) {
  const prev = existsSync(filePath) ? readFileSync(filePath, 'utf8') : '';
  const sep = prev === '' ? '' : (prev.endsWith('\n') ? '' : '\n');
  const startLine = prev === '' ? 1 : (prev.endsWith('\n') ? prev.split('\n').length : prev.split('\n').length + 1);
  // prev.split length when trailing newline: n+1 with last empty; lines count = length-1
  const prevLineCount = prev === '' ? 0 : (prev.endsWith('\n') ? prev.split('\n').length - 1 : prev.split('\n').length);
  const firstInserted = prevLineCount + 1;
  writeFileSync(filePath, prev + sep + text + (text.endsWith('\n') ? '' : '\n'), 'utf8');
  return firstInserted;
}

// Replace the broken appendLine export with appendText-based helper.
function appendBlock(filePath, text) {
  return appendText(filePath, text);
}

function appendLineSingle(filePath, line) {
  return appendText(filePath, line);
}

// ---------- Project generation ----------

function rustFile(i, seedRand) {
  const a = Math.floor(seedRand() * 97);
  const b = Math.floor(seedRand() * 13);
  return `pub fn compute_${i}(input: i64) -> i64 {
    let mut total = input;
    for step in 0..${3 + (i % 4)} {
        if step % 2 == 0 {
            total += step * ${a + 1};
        } else {
            total -= ${b + 1};
        }
    }
    total
}

pub struct Item${i} {
    pub id: i64,
    pub label: String,
}

impl Item${i} {
    pub fn new(id: i64, label: &str) -> Self {
        Self { id, label: label.to_string() }
    }

    pub fn describe(&self) -> String {
        format!("{}:{}", self.id, self.label)
    }
}
`;
}

function pythonFile(i, seedRand) {
  const factor = Math.floor(seedRand() * 7) + 1;
  return `class Worker${i}:
    def __init__(self, value: int) -> None:
        self.value = value

    def run(self, factor: int = ${factor}) -> int:
        result = self.value
        for step in range(${2 + (i % 4)}):
            if step % 2 == 0:
                result += step * factor
            else:
                result -= step
        return result

    def label(self) -> str:
        return f"worker-${i}:{self.value}"

def helper_${i}(items: list[int]) -> list[int]:
    return [item * ${factor} for item in items if item > 0]
`;
}

function dartFile(i, seedRand) {
  const factor = Math.floor(seedRand() * 7) + 1;
  return `class Widget${i} {
  final int value;
  Widget${i}(this.value);

  int compute(int factor) {
    var result = value;
    for (var step = 0; step < ${2 + (i % 4)}; step++) {
      if (step.isEven) {
        result += step * factor;
      } else {
        result -= step;
      }
    }
    return result;
  }

  String describe() => 'widget-${i}:$value';
}

int helper${i}(List<int> items) {
  return items.fold(0, (sum, item) => sum + item * ${factor});
}
`;
}

function cssFile(i, seedRand) {
  const pad = 4 + (i % 6);
  return `:root {
  --color-primary: #2563eb;
  --color-accent: #f97316;
  --space-${i}: ${pad}px;
}

.card-${i} {
  padding: var(--space-${i});
  color: var(--color-primary);
}

.btn-${i} {
  background: var(--color-accent);
  border: 1px solid transparent;
}

@media (max-width: 640px) {
  .card-${i} {
    padding: 2px;
  }
}
`;
}

export function generateProject(work, seed) {
  const rand = mulberry32(seed);
  mkdirSync(work, { recursive: true });
  const rustDir = join(work, 'rust', 'src');
  const pyDir = join(work, 'python', 'pkg');
  const dartDir = join(work, 'dart', 'lib');
  const cssDir = join(work, 'styles');
  for (const d of [rustDir, pyDir, dartDir, cssDir]) mkdirSync(d, { recursive: true });

  for (let i = 0; i < 30; i++) {
    writeFileEnsured(join(rustDir, `mod_${String(i).padStart(2, '0')}.rs`), rustFile(i, rand));
    writeFileEnsured(join(pyDir, `module_${String(i).padStart(2, '0')}.py`), pythonFile(i, rand));
    writeFileEnsured(join(dartDir, `widget_${String(i).padStart(2, '0')}.dart`), dartFile(i, rand));
    writeFileEnsured(join(cssDir, `component_${String(i).padStart(2, '0')}.css`), cssFile(i, rand));
  }
  // manifests (optional, harmless)
  writeFileEnsured(join(work, 'Cargo.toml'), `[package]\nname = "polyglot-bench"\nversion = "0.1.0"\nedition = "2021"\n`);
  writeFileEnsured(join(work, 'pyproject.toml'), `[project]\nname = "polyglot-bench"\nversion = "0.1.0"\n`);
  writeFileEnsured(join(work, 'pubspec.yaml'), `name: polyglot_bench\nenvironment:\n  sdk: ">=3.0.0 <4.0.0"\n`);
  return work;
}

// Aliases
export const generate = generateProject;
export const generateBase = generateProject;
export const generatePolyglotProject = generateProject;
export const createProject = generateProject;
export const makeProject = generateProject;

export function copyProject(src, dest) {
  // not needed externally
  return dest;
}

// ---------- Injectors ----------

function rustCandidates(files) { return files.filter((f) => /\.rs$/.test(f)); }
function dartCandidates(files) { return files.filter((f) => /\.dart$/.test(f)); }
function pythonCandidates(files) { return files.filter((f) => /\.py$/.test(f)); }
function cssCandidates(files) { return files.filter((f) => /\.css$/.test(f) || /\.scss$/.test(f)); }

// Rust
export function injectRustNoUnwrap(work, files, n, rand) {
  const candidates = rustCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotRustUnwrap_${i}_${Math.floor(rand() * 1e6)}`;
    const text = `pub fn ${marker}() { let _ = ${marker}_value.unwrap(); }`;
    const line = appendBlock(join(work, file), text);
    injections.push({ ruleId: 'rust/no-unwrap', file, line, marker, kind: 'rust/no-unwrap' });
  }
  return injections;
}

export function injectRustNoUnwrapNegatives(work, files, n, rand) {
  const candidates = rustCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotRustUnwrapNeg_${i}_${Math.floor(rand() * 1e6)}`;
    const variants = [
      `pub fn ${marker}() { let _ = lock_handle.lock().unwrap(); }`,
      `pub fn ${marker}() { let _ = Regex::new("a").unwrap(); }`,
      `#[cfg(test)]\nmod ${marker}_tests {\n    pub fn t() { let _ = x.unwrap(); }\n}`,
      `pub fn ${marker}() { let s = "foo.unwrap()"; let _ = s; }`,
      `pub fn ${marker}() { // foo.unwrap()\n    let _ = 1; }`,
      `pub fn ${marker}() { let _ = foo.expect("msg"); }`,
    ];
    const text = variants[i % variants.length];
    const startLine = appendBlock(join(work, file), text);
    // compute a representative line (first inserted line)
    const line = startLine;
    injections.push({ ruleId: 'rust/no-unwrap', file, line, marker, kind: 'rust/no-unwrap-neg', expect: 'negative' });
  }
  return injections;
}

// Dart
export function injectDartHygiene(work, files, n, rand) { return injectDartNoDynamicOrPrint(work, files, n, rand); }
export function injectDartNoDynamicOrPrint(work, files, n, rand) {
  const candidates = dartCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotDartHygiene_${i}_${Math.floor(rand() * 1e6)}`;
    const text = i % 2 === 0
      ? `void ${marker}() { dynamic ${marker}v = 1; }`
      : `void ${marker}() { print(${i}); }`;
    const line = appendBlock(join(work, file), text);
    injections.push({ ruleId: 'dart/no-dynamic-or-print', file, line, marker, kind: 'dart/no-dynamic-or-print' });
  }
  return injections;
}

export function injectDartHygieneNegatives(work, files, n, rand) { return injectDartNoDynamicOrPrintNegatives(work, files, n, rand); }
export function injectDartNoDynamicOrPrintNegatives(work, files, n, rand) {
  const candidates = dartCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotDartHygieneNeg_${i}_${Math.floor(rand() * 1e6)}`;
    const variants = [
      `void ${marker}() { final m = <String, dynamic>{}; }`,
      `void ${marker}() { logger.print(${i}); }`,
      `// ignore: avoid_print\nvoid ${marker}() { print(${i}); }`,
      `void ${marker}() { var dynamicValue = ${i}; }`,
      `void ${marker}() { final s = "dynamic x and print(y)"; }`,
      `void ${marker}() { print('${i}'); }`.replace("print('", "print('"), // keep
    ];
    // fix last variant to be inside string via content property style not applicable; use comment instead
    variants[5] = `void ${marker}() { // print(${i})\n }`;
    const text = variants[i % variants.length];
    const startLine = appendBlock(join(work, file), text);
    // for multi-line ignore variant, put line on print line if possible
    let line = startLine;
    if (text.includes('\n')) line = startLine + 1;
    injections.push({ ruleId: 'dart/no-dynamic-or-print', file, line, marker, kind: 'dart/no-dynamic-or-print-neg', expect: 'negative' });
  }
  return injections;
}

// Python
export function injectPythonBareExcept(work, files, n, rand) { return injectPythonNoBareExcept(work, files, n, rand); }
export function injectPythonNoBareExcept(work, files, n, rand) {
  const candidates = pythonCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotPyBare_${i}_${Math.floor(rand() * 1e6)}`;
    const text = [
      `def ${marker}():`,
      `    try:`,
      `        pass`,
      `    except:`,
      `        pass`,
    ].join('\n');
    const startLine = appendBlock(join(work, file), text);
    const line = startLine + 3; // except line
    injections.push({ ruleId: 'python/no-bare-except', file, line, marker, kind: 'python/no-bare-except' });
  }
  return injections;
}

export function injectPythonBareExceptNegatives(work, files, n, rand) { return injectPythonNoBareExceptNegatives(work, files, n, rand); }
export function injectPythonNoBareExceptNegatives(work, files, n, rand) {
  const candidates = pythonCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotPyBareNeg_${i}_${Math.floor(rand() * 1e6)}`;
    const variants = [
      [
        `def ${marker}():`,
        `    try:`,
        `        pass`,
        `    except Exception as e:`,
        `        handle(e)`,
      ].join('\n'),
      [
        `def ${marker}():`,
        `    try:`,
        `        pass`,
        `    except ValueError:`,
        `        pass`,
      ].join('\n'),
      [
        `def ${marker}():`,
        `    try:`,
        `        pass`,
        `    except (ValueError, TypeError):`,
        `        pass`,
      ].join('\n'),
      `# except:\ndef ${marker}():\n    pass`,
      `def ${marker}():\n    s = "except:"\n    return s`,
      [
        `def ${marker}():`,
        `    try:`,
        `        pass`,
        `    except BaseException as e:`,
        `        raise`,
      ].join('\n'),
    ];
    const text = variants[i % variants.length];
    const startLine = appendBlock(join(work, file), text);
    const line = startLine;
    injections.push({ ruleId: 'python/no-bare-except', file, line, marker, kind: 'python/no-bare-except-neg', expect: 'negative' });
  }
  return injections;
}

// CSS no-important
export function injectCssNoImportant(work, files, n, rand) {
  const candidates = cssCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotCssImportant_${i}_${Math.floor(rand() * 1e6)}`;
    const text = `.${marker} { color: red !important; }`;
    const line = appendBlock(join(work, file), text);
    injections.push({ ruleId: 'css/no-important', file, line, marker, kind: 'css/no-important' });
  }
  return injections;
}

export function injectCssNoImportantNegatives(work, files, n, rand) {
  const candidates = cssCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotCssImportantNeg_${i}_${Math.floor(rand() * 1e6)}`;
    const variants = [
      `/* .${marker} { color: red !important; } */`,
      `.sr-only { color: red !important; }`,
      `@media print { .${marker} { color: red !important; } }`,
      `@media (prefers-reduced-motion: reduce) { .${marker} { color: red !important; } }`,
      `[hidden] { color: red !important; }`,
      `.${marker} { content: "!important"; }`,
    ];
    const text = variants[i % variants.length];
    const startLine = appendBlock(join(work, file), text);
    const line = startLine;
    injections.push({ ruleId: 'css/no-important', file, line, marker, kind: 'css/no-important-neg', expect: 'negative' });
  }
  return injections;
}

// CSS design-drift
export function injectCssDesignDrift(work, files, n, rand) {
  const candidates = cssCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotCssDrift_${i}_${Math.floor(rand() * 1e6)}`;
    const text = `.${marker} { color: #123456; }`;
    const line = appendBlock(join(work, file), text);
    injections.push({ ruleId: 'css/design-drift', file, line, marker, kind: 'css/design-drift' });
  }
  return injections;
}

export function injectCssDesignDriftNegatives(work, files, n, rand) {
  const candidates = cssCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotCssDriftNeg_${i}_${Math.floor(rand() * 1e6)}`;
    const variants = [
      `:root { --${marker}: #123456; }`,
      `.${marker} { color: var(--color-primary); }`,
      `.${marker} { color: var(--color-primary, #123456); }`,
      `.${marker} { background: url("http://example.com/x#123456"); }`,
      `/* .${marker} { color: #123456; } */`,
      `:root { color: #123456; }`,
    ];
    const text = variants[i % variants.length];
    const startLine = appendBlock(join(work, file), text);
    const line = startLine;
    injections.push({ ruleId: 'css/design-drift', file, line, marker, kind: 'css/design-drift-neg', expect: 'negative' });
  }
  return injections;
}

// CSS duplicate-selector
export function injectCssDuplicateSelector(work, files, n, rand) {
  const candidates = cssCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotCssDup_${i}_${Math.floor(rand() * 1e6)}`;
    const text = `.${marker} { color: red; }\n.${marker} { color: blue; }`;
    const startLine = appendBlock(join(work, file), text);
    const line = startLine + 1; // second occurrence
    injections.push({ ruleId: 'css/duplicate-selector', file, line, marker, kind: 'css/duplicate-selector' });
  }
  return injections;
}

export function injectCssDuplicateSelectorNegatives(work, files, n, rand) {
  const candidates = cssCandidates(files);
  const picked = pickN(candidates, n, rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitPolyglotCssDupNeg_${i}_${Math.floor(rand() * 1e6)}`;
    const variants = [
      `.${marker} { color: red; }`,
      `.${marker} { color: red; }\n@media (max-width: 600px) { .${marker} { color: blue; } }`,
      `:root { --${marker}: 1; }\n.${marker} { color: red; }`,
      `@keyframes ${marker} { 0% { opacity: 0; } 100% { opacity: 1; } }`,
    ];
    const text = variants[i % variants.length];
    const startLine = appendBlock(join(work, file), text);
    const line = startLine;
    injections.push({ ruleId: 'css/duplicate-selector', file, line, marker, kind: 'css/duplicate-selector-neg', expect: 'negative' });
  }
  return injections;
}

// Aliases for detector-const-based names
export const injectRustUnwrap = injectRustNoUnwrap;
export const injectRustUnwrapNegatives = injectRustNoUnwrapNegatives;
export const injectCssImportant = injectCssNoImportant;
export const injectCssImportantNegatives = injectCssNoImportantNegatives;

// ---------- inject all ----------

function normalizeCount(counts, key, fallback) {
  if (counts == null) return fallback;
  if (typeof counts === 'number') return counts;
  if (typeof counts === 'object') {
    if (Object.prototype.hasOwnProperty.call(counts, key)) return counts[key];
    // try a few aliases
    const aliases = {
      rustNoUnwrap: ['rust', 'rustUnwrap', 'rust_no_unwrap', 'unwrap'],
      dartNoDynamicOrPrint: ['dart', 'dartHygiene', 'dart_dynamic', 'dynamic'],
      pythonNoBareExcept: ['python', 'bareExcept', 'bare_except'],
      cssNoImportant: ['important', 'cssImportant'],
      cssDesignDrift: ['designDrift', 'drift', 'design_drift'],
      cssDuplicateSelector: ['duplicateSelector', 'duplicate', 'duplicate_selector'],
    };
    for (const a of (aliases[key] || [])) {
      if (Object.prototype.hasOwnProperty.call(counts, a)) return counts[a];
    }
    if (Object.prototype.hasOwnProperty.call(counts, 'default')) return counts.default;
    if (Object.prototype.hasOwnProperty.call(counts, 'perRule')) return counts.perRule;
  }
  return fallback;
}

export function injectAllPositives(work, seedOrRand, counts, opts = {}) {
  const rand = typeof seedOrRand === 'function' ? seedOrRand : mulberry32(seedOrRand);
  const files = (opts && opts.files) ? opts.files : listPolyglotFiles(work);
  const nDefault = (opts && typeof opts.count === 'number') ? opts.count : DEFAULT_POSITIVES;
  const plan = [
    ['rustNoUnwrap', injectRustNoUnwrap],
    ['dartNoDynamicOrPrint', injectDartNoDynamicOrPrint],
    ['pythonNoBareExcept', injectPythonNoBareExcept],
    ['cssNoImportant', injectCssNoImportant],
    ['cssDesignDrift', injectCssDesignDrift],
    ['cssDuplicateSelector', injectCssDuplicateSelector],
  ];
  const out = [];
  for (const [key, fn] of plan) {
    const n = normalizeCount(counts, key, nDefault);
    if (!n) continue;
    out.push(...fn(work, files, n, rand));
  }
  return out;
}

export function injectAllNegatives(work, seedOrRand, counts, opts = {}) {
  const rand = typeof seedOrRand === 'function' ? seedOrRand : mulberry32(typeof seedOrRand === 'number' ? seedOrRand + 17 : 20261126);
  const files = (opts && opts.files) ? opts.files : listPolyglotFiles(work);
  const nDefault = (opts && typeof opts.count === 'number') ? opts.count : DEFAULT_NEGATIVES;
  const plan = [
    ['rustNoUnwrap', injectRustNoUnwrapNegatives],
    ['dartNoDynamicOrPrint', injectDartNoDynamicOrPrintNegatives],
    ['pythonNoBareExcept', injectPythonNoBareExceptNegatives],
    ['cssNoImportant', injectCssNoImportantNegatives],
    ['cssDesignDrift', injectCssDesignDriftNegatives],
    ['cssDuplicateSelector', injectCssDuplicateSelectorNegatives],
  ];
  const out = [];
  for (const [key, fn] of plan) {
    const n = normalizeCount(counts, key, nDefault);
    if (!n) continue;
    out.push(...fn(work, files, n, rand));
  }
  return out;
}

// ---------- Matcher & evaluation ----------

export function findingMatchesInjection(finding, inj) {
  if (!finding || !inj) return false;
  if (finding.ruleId !== inj.ruleId) return false;
  if (finding.file !== inj.file) return false;
  const fLine = (finding.span && typeof finding.span.line === 'number') ? finding.span.line : (typeof finding.line === 'number' ? finding.line : null);
  if (typeof inj.line === 'number' && typeof fLine === 'number') {
    if (Math.abs(fLine - inj.line) > 3) {
      // allow marker-based rescue
      const msg = String(finding.message || '');
      const ev = String(finding.evidence || '');
      if (!msg.includes(inj.marker) && !ev.includes(inj.marker)) return false;
    }
  }
  // marker rescue: if marker present, accept
  const msg = String(finding.message || '');
  const ev = String(finding.evidence || '');
  if (msg.includes(inj.marker) || ev.includes(inj.marker)) return true;
  return true;
}

export function evaluateRecall(injections, findings) {
  const buckets = new Map();
  for (const inj of injections) {
    if (!buckets.has(inj.ruleId)) buckets.set(inj.ruleId, { ruleId: inj.ruleId, injected: 0, found: 0, misses: [], hits: [] });
    const b = buckets.get(inj.ruleId);
    b.injected++;
    const hit = (findings || []).find((f) => findingMatchesInjection(f, inj));
    if (hit) { b.found++; b.hits.push({ injection: inj, finding: { ruleId: hit.ruleId, file: hit.file, line: hit.span?.line ?? hit.line, message: hit.message, evidence: hit.evidence } }); }
    else b.misses.push({ injection: inj, reason: 'no matching finding after injection' });
  }
  return [...buckets.keys()].sort().map((id) => {
    const b = buckets.get(id);
    return { ruleId: b.ruleId, injected: b.injected, found: b.found, recall: b.injected ? b.found / b.injected : null, wilson95: wilson95(b.found, b.injected), misses: b.misses, hits: b.hits, outOfScope: false };
  });
}

export function evaluateFalsePositives(negatives, findings) {
  const byRule = new Map();
  for (const inj of negatives) {
    const row = byRule.get(inj.ruleId) ?? { ruleId: inj.ruleId, negatives: 0, falsePositives: 0, fps: [] };
    row.negatives += 1;
    const match = (findings || []).find((f) => findingMatchesInjection(f, inj));
    if (match) {
      row.falsePositives += 1;
      row.fps.push({ injection: inj, finding: { ruleId: match.ruleId, file: match.file, line: match.span?.line ?? match.line, message: match.message, evidence: match.evidence } });
    }
    byRule.set(inj.ruleId, row);
  }
  return [...byRule.values()].map((r) => {
    const fpRate = r.negatives ? r.falsePositives / r.negatives : null;
    const w = wilson95(r.falsePositives, r.negatives);
    return { ...r, fpRate, wilson95: w };
  }).sort((a, b) => a.ruleId.localeCompare(b.ruleId));
}

// ---------- CLI ----------
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      out[a.slice(2)] = argv[i + 1];
      i++;
    } else out._.push(a);
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv.slice(2));
  const outDir = args._[0] || join(tmpdir(), 'unshit-polyglot');
  const seed = Number(args.seed || 20261126);
  try { rmSync(outDir, { recursive: true, force: true }); } catch {}
  generateProject(outDir, seed);
  console.log(`generated polyglot project at ${outDir} (seed ${seed})`);
}
