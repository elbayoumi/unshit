/**
 * Rule cards: what each benchmarked rule claims, where that claim comes from,
 * and which languages it has been measured on.
 *
 * Two rules of honesty are enforced by tests/standards-cards.test.ts:
 *  - `match: 'exact'` is allowed only when the cited definition was read and
 *    says what the rule detects. Anything weaker is `related`, or `none` for a
 *    project policy.
 *  - No threshold is labelled as a requirement of a standard. The cards cite
 *    standards as vocabulary and the measurement as unshit's own.
 */

export type ReferenceKind = 'standard' | 'cwe' | 'named-metric' | 'tool-documentation' | 'project-policy';
export type MatchLevel = 'exact' | 'related' | 'none';
/** `measured`: scored against the frozen benchmark. `advisory`: runs, but no benchmark covers it. `not-assessed`: the rule does not look at this language. */
export type AssessmentStatus = 'measured' | 'advisory' | 'not-assessed' | 'disabled';

export interface RuleReference {
  kind: ReferenceKind;
  name: string;
  url: string;
  match: MatchLevel;
  /** What was verified on the page, and what was not. */
  note: string;
}

export interface RuleCard {
  ruleId: string;
  title: string;
  /** What the detector observes, in one sentence. */
  evidence: string;
  references: RuleReference[];
  /** Language families keyed by the names in `languageOf`. Missing key means not-assessed. */
  languages: Record<string, { status: AssessmentStatus; basis: string }>;
  exclusions: string[];
  /** Frozen hard-negative cases (benchmark/frozen/hard-negatives/<name>) that show a near-miss the rule must not flag. */
  falsePositiveExamples: string[];
  /** Severity decides the default score weight (error 4, warn 2, info 0.5 per finding); that weighting is unshit policy. */
  severity: 'error' | 'warn' | 'info';
}

const ISO_25010: RuleReference = {
  kind: 'standard',
  name: 'ISO/IEC 25010:2023 product quality model',
  url: 'https://www.iso.org/standard/78176.html',
  match: 'related',
  note: 'Read the ISO catalogue abstract only: nine quality characteristics used to specify and evaluate quality. It defines no source-code rule or threshold, so it is context, not a requirement for this rule.',
};

const ISO_5055: RuleReference = {
  kind: 'standard',
  name: 'ISO/IEC 5055:2021 automated source code quality measures',
  url: 'https://www.iso.org/standard/80623.html',
  match: 'related',
  note: 'Read the ISO catalogue abstract only: measures built by counting violations of good coding and architecture practice. The weakness list is not in the abstract, so no clause of it is claimed for this rule.',
};

const JS_TS = 'js-ts';
const TS_ONLY_BASIS = 'Benchmarked on TypeScript fixtures; the check reads the TypeScript syntax tree.';

export const RULE_CARDS: RuleCard[] = [
  {
    ruleId: 'arch/import-cycle',
    title: 'Circular import dependency',
    evidence: 'A strongly connected component in the resolved import graph (Tarjan). Type-only imports, one-way re-export chains and strings that merely look like cycles are not edges.',
    references: [
      {
        kind: 'cwe', name: 'CWE-1047: Modules with Circular Dependencies', url: 'https://cwe.mitre.org/data/definitions/1047.html', match: 'exact',
        note: 'Read the CWE description: modules in which one module has references that cycle back to itself.',
      },
      ISO_5055,
    ],
    languages: {
      [JS_TS]: { status: 'measured', basis: 'Holdout and hard-negative cases in benchmark/frozen (counts and results come from its runner, not from this card).' },
      rust: { status: 'advisory', basis: 'A Rust import-graph adapter exists in src/core/import-graph; no Rust fixtures are in the frozen suite yet.' },
      python: { status: 'advisory', basis: 'A Python import-graph adapter exists in src/core/import-graph; no Python fixtures are in the frozen suite yet.' },
      dart: { status: 'advisory', basis: 'A Dart import-graph adapter exists in src/core/import-graph; no Dart fixtures are in the frozen suite yet.' },
    },
    exclusions: ['type-only imports', 'one-way re-export chains', 'dynamic lazy imports', 'cycles named only in strings or comments'],
    falsePositiveExamples: ['cy-type-only', 'cy-dynamic-lazy', 'cy-string-cycle', 'cy-namespace-dag', 'cy-diamond'],
    severity: 'warn',
  },
  {
    ruleId: 'code/high-complexity',
    title: 'Function cognitive complexity above the configured maximum',
    evidence: 'Per function, +1 per control construct, +1 per nesting level, +1 per logical-operator sequence, compared with `complexityMax`. A review signal, not proof of a design defect.',
    references: [
      {
        kind: 'cwe', name: 'CWE-1120: Excessive Code Complexity', url: 'https://cwe.mitre.org/data/definitions/1120.html', match: 'related',
        note: 'Read the CWE description: code too complex "as calculated using a well-defined, quantitative measure". It names no measure or threshold.',
      },
      {
        kind: 'named-metric', name: 'Cognitive complexity (SonarSource)', url: 'https://docs.sonarsource.com/sonarqube-server/2026.4/user-guide/code-metrics/metrics-definition', match: 'related',
        note: 'Read the metric definition page: it names cognitive_complexity and defers the full model to a white paper that was not read. unshit follows the idea; equality with Sonar numbers is not claimed.',
      },
    ],
    languages: { [JS_TS]: { status: 'measured', basis: TS_ONLY_BASIS } },
    exclusions: ['test files', 'declaration files', 'functions at exactly the threshold'],
    falsePositiveExamples: ['hc-at-threshold', 'hc-data-heavy', 'hc-flat-branches', 'hc-many-small-functions', 'hc-switch-at-threshold'],
    severity: 'warn',
  },
  {
    ruleId: 'code/duplicate-block',
    title: 'Copy-pasted token block',
    evidence: 'A normalized token window of at least `cloneMinTokens` with at least three logic tokens that repeats across or within files. Comments and import lists are stripped.',
    references: [
      {
        kind: 'cwe', name: 'CWE-1041: Use of Redundant Code', url: 'https://cwe.mitre.org/data/definitions/1041.html', match: 'related',
        note: 'Read the CWE description: multiple functions or methods contain the same code, i.e. the code was copied. unshit matches token windows, not whole functions, so the match is on the copy-paste idea only.',
      },
      {
        kind: 'tool-documentation', name: 'PMD CPD (copy/paste detector)', url: 'https://pmd.github.io/pmd/pmd_userdocs_cpd', match: 'related',
        note: 'Read the CPD page: duplicates are reported above a --minimum-tokens length. Same family of method; results are not claimed to equal CPD.',
      },
    ],
    languages: { [JS_TS]: { status: 'measured', basis: 'Tokenizer is built for JS/TS and component files; benchmarked on JS/TS fixtures.' } },
    exclusions: ['test and spec files', 'import lists', 'comment-only blocks', 'short similar fragments'],
    falsePositiveExamples: ['dup-comment-blocks', 'dup-import-lists', 'dup-data-objects', 'dup-short-similar', 'dup-test-files'],
    severity: 'info',
  },
  {
    ruleId: 'react/god-file',
    title: 'Oversized module',
    evidence: 'File length above `godFileMaxLines` or React hook count above `godFileMaxHooks`. The line limit is doubled for Rust, Dart and Python. Thresholds are unshit settings.',
    references: [ISO_25010],
    languages: {
      [JS_TS]: { status: 'measured', basis: 'Holdout and hard-negative cases in benchmark/frozen (counts and results come from its runner).' },
      rust: { status: 'advisory', basis: 'Line count only; a hard-negative for polyglot limits exists, no recall cases for Rust.' },
      python: { status: 'advisory', basis: 'Line count only; god-python-test is a negative case, no recall cases.' },
      dart: { status: 'advisory', basis: 'Line count only; god-generated-dart is a negative case, no recall cases.' },
    },
    exclusions: ['test files', 'generated files', 'Python migrations'],
    falsePositiveExamples: ['god-exact-limits', 'god-generated-dart', 'god-hook-like-names', 'god-jsx-under-limit', 'god-polyglot-under-limit'],
    severity: 'warn',
  },
  {
    ruleId: 'slop/redundant-catch',
    title: 'Empty or rethrow-only catch block',
    evidence: 'A catch block with no statements and no comment, or one that only rethrows its own binding.',
    references: [
      {
        kind: 'cwe', name: 'CWE-1069: Empty Exception Block', url: 'https://cwe.mitre.org/data/definitions/1069.html', match: 'related',
        note: 'Read the CWE description: an exception handling block that contains no code. It covers the empty case only; the rethrow-only case is not part of that definition.',
      },
    ],
    languages: { [JS_TS]: { status: 'measured', basis: TS_ONLY_BASIS } },
    exclusions: ['catch blocks with an explanatory comment', 'cleanup then rethrow', 'rewrapping the error', 'returning a fallback', 'test files'],
    falsePositiveExamples: ['rc-cleanup-then-rethrow', 'rc-explanatory-comment', 'rc-fallback-return', 'rc-wrap-error', 'rc-log-and-rethrow'],
    severity: 'warn',
  },
  {
    ruleId: 'ts/no-explicit-any',
    title: 'Explicit any',
    evidence: 'An `any` keyword in a TypeScript type position, cast or generic argument.',
    references: [
      {
        kind: 'project-policy', name: 'unshit policy for AI-written TypeScript (no external standard verified)', url: 'https://github.com/elbayoumi/unshit', match: 'none',
        note: 'No external standard was verified for this rule.',
      },
    ],
    languages: { [JS_TS]: { status: 'measured', basis: 'TypeScript only. Plain JavaScript has no `any`.' } },
    exclusions: ['tests', 'declaration files', 'comments and strings', 'identifiers containing "any"'],
    falsePositiveExamples: ['ny-declaration-file', 'ny-identifier-names', 'ny-inferred', 'ny-string-comment', 'ny-unknown'],
    severity: 'warn',
  },
  {
    ruleId: 'ts/unused-export',
    title: 'Exported runtime value that nothing else references',
    evidence: 'An exported value with no reference from any other scanned file. Entry points, package exports and framework routes count as consumers.',
    references: [
      {
        kind: 'cwe', name: 'CWE-561: Dead Code', url: 'https://cwe.mitre.org/data/definitions/561.html', match: 'related',
        note: 'Read the CWE description: code that can never be executed. An export unused today can still be called by outside consumers, so this is a related smell, not that weakness.',
      },
    ],
    languages: { [JS_TS]: { status: 'measured', basis: 'Benchmarked on JS/TS fixtures; needs the whole import graph.' } },
    exclusions: ['package.json exports/main/bin targets', 'framework route files', 'barrel re-exports', 'tests and stories'],
    falsePositiveExamples: ['re-export-barrel', 'entry-index-exports', 'package-exports-target', 'types-usage', 'next-app-router'],
    severity: 'info',
  },
  {
    ruleId: 'ts/unused-type-export',
    title: 'Exported type that nothing else references',
    evidence: 'An exported type or interface with no reference from any other scanned file.',
    references: [
      {
        kind: 'cwe', name: 'CWE-561: Dead Code', url: 'https://cwe.mitre.org/data/definitions/561.html', match: 'related',
        note: 'Same caveat as ts/unused-export: related smell, not the "can never be executed" weakness.',
      },
    ],
    languages: { [JS_TS]: { status: 'measured', basis: 'Benchmarked on TypeScript fixtures.' } },
    exclusions: ['types used through import type', 'declaration files', 'published package types'],
    falsePositiveExamples: ['type-used-import', 'types-usage', 'type-reexport-barrel'],
    severity: 'info',
  },
  {
    ruleId: 'ts/unused-file',
    title: 'Source file that nothing imports',
    evidence: 'A source file imported by no other scanned file and not recognised as an entry point (package targets, framework routes, test setup, HTML scripts).',
    references: [
      {
        kind: 'cwe', name: 'CWE-561: Dead Code', url: 'https://cwe.mitre.org/data/definitions/561.html', match: 'related',
        note: 'Related smell only: an unimported file may still be run by tooling unshit does not model.',
      },
    ],
    languages: { [JS_TS]: { status: 'measured', basis: 'Benchmarked on JS/TS fixtures with framework entry conventions.' } },
    exclusions: ['entry points', 'test and story files', 'framework routes', 'files named in package scripts'],
    falsePositiveExamples: ['next-app-router', 'next-pages-router', 'vite-html-entry', 'storybook-story', 'test-setup-file'],
    severity: 'warn',
  },
  {
    ruleId: 'deps/unused-dependency',
    title: 'Declared dependency that nothing uses',
    evidence: 'A package.json dependency not imported, required, run by a script or named in a config or CI file.',
    references: [
      {
        kind: 'project-policy', name: 'unshit policy (no external standard verified)', url: 'https://github.com/elbayoumi/unshit', match: 'none',
        note: 'No standard clause was verified for this rule.',
      },
    ],
    languages: { [JS_TS]: { status: 'measured', basis: 'npm manifests only. Composer, Cargo and pip manifests are not read.' } },
    exclusions: ['common tooling packages', '@types for a used package', 'peer dependencies of used packages', 'packages named in config or scripts'],
    falsePositiveExamples: ['config-referenced-dep', 'css-plugin-dep', 'workspace-hoisted-dep'],
    severity: 'warn',
  },
  {
    ruleId: 'deps/unlisted-dependency',
    title: 'Imported package missing from package.json',
    evidence: 'A bare import specifier whose package is not declared in the root or nearest workspace package.json.',
    references: [
      {
        kind: 'project-policy', name: 'unshit policy (no external standard verified)', url: 'https://github.com/elbayoumi/unshit', match: 'none',
        note: 'No standard clause was verified for this rule.',
      },
    ],
    languages: { [JS_TS]: { status: 'measured', basis: 'npm manifests only.' } },
    exclusions: ['relative imports', 'node: built-ins', 'tsconfig path aliases', 'the project\'s own name', 'workspace packages'],
    falsePositiveExamples: ['unlisted-runtime-builtin', 'tsconfig-alias', 'workspace-packages', 'node-builtins'],
    severity: 'warn',
  },
];
