import type { FileEntry, Finding } from '../contracts.js';
import { RULE_CARDS, type AssessmentStatus, type RuleCard, type RuleReference } from './cards.js';

/** The only place that knows about file extensions: everything after it works on language families. */
const LANGUAGE_BY_EXT: Record<string, string> = {
  '.ts': 'js-ts', '.tsx': 'js-ts', '.mts': 'js-ts', '.cts': 'js-ts',
  '.js': 'js-ts', '.jsx': 'js-ts', '.mjs': 'js-ts', '.cjs': 'js-ts',
  '.vue': 'js-ts', '.svelte': 'js-ts', '.json': 'js-ts',
  '.rs': 'rust', '.py': 'python', '.dart': 'dart', '.php': 'php',
  '.css': 'css', '.scss': 'css',
};

export function languageOf(relPath: string): string {
  const dot = relPath.lastIndexOf('.');
  return (dot === -1 ? undefined : LANGUAGE_BY_EXT[relPath.slice(dot).toLowerCase()]) ?? 'other';
}

export interface StandardsRuleRow {
  ruleId: string;
  title: string;
  status: AssessmentStatus;
  /** Findings of this rule in this language; null when the rule does not assess the language. */
  findings: number | null;
  basis: string;
  references: Array<Pick<RuleReference, 'name' | 'url' | 'match'>>;
  severity: RuleCard['severity'];
}

export interface StandardsLanguageReport {
  language: string;
  files: number;
  rules: StandardsRuleRow[];
}

export interface StandardsReport {
  schema: 'unshit.standards/1';
  experimental: true;
  notes: string[];
  languages: StandardsLanguageReport[];
}

export const STANDARDS_NOTES = [
  'Experimental and opt-in: this report does not change scan, score, guard, hook or fix results.',
  'measured: the rule is scored against the frozen benchmark for this language family. advisory: the rule runs here but no benchmark covers it. not-assessed: the rule does not look at this language, so zero findings says nothing.',
  'disabled: the project turns the rule off, so it did not run and a count would say nothing.',
  'Standards are cited as vocabulary. No unshit threshold is an ISO or CWE requirement, and a reference marked related is not a claim of conformance.',
];

export function buildStandardsReport(
  files: FileEntry[],
  findings: Finding[],
  cards: RuleCard[] = RULE_CARDS,
  /** Rules the project turns off: they never ran, so a count of zero would be a claim the report cannot make. */
  disabledRules: ReadonlySet<string> = new Set<string>(),
): StandardsReport {
  const fileCounts = new Map<string, number>();
  for (const file of files) {
    const language = languageOf(file.relPath);
    fileCounts.set(language, (fileCounts.get(language) ?? 0) + 1);
  }
  const findingCounts = new Map<string, number>();
  for (const finding of findings) {
    const key = `${languageOf(finding.file)}\u0000${finding.ruleId}`;
    findingCounts.set(key, (findingCounts.get(key) ?? 0) + 1);
  }
  const languages = [...fileCounts.keys()].sort().map((language): StandardsLanguageReport => ({
    language,
    files: fileCounts.get(language) ?? 0,
    rules: cards.map((card): StandardsRuleRow => {
      const entry = card.languages[language];
      const disabled = disabledRules.has(card.ruleId);
      const status: AssessmentStatus = disabled ? 'disabled' : entry?.status ?? 'not-assessed';
      return {
        ruleId: card.ruleId,
        title: card.title,
        status,
        findings: status === 'not-assessed' || disabled ? null : findingCounts.get(`${language}\u0000${card.ruleId}`) ?? 0,
        basis: disabled ? 'The project turns this rule off, so it did not run here.' : entry?.basis ?? 'This rule does not look at this language.',
        references: card.references.map(({ name, url, match }) => ({ name, url, match })),
        severity: card.severity,
      };
    }),
  }));
  return { schema: 'unshit.standards/1', experimental: true, notes: STANDARDS_NOTES, languages };
}

export function renderStandardsReport(report: StandardsReport): string {
  const lines = ['unshit standards (experimental, opt-in)', ''];
  for (const language of report.languages) {
    lines.push(`${language.language} (${language.files} files)`);
    for (const rule of language.rules) {
      const count = rule.findings === null ? '-' : String(rule.findings);
      lines.push(`  ${rule.status.padEnd(12)} ${rule.ruleId.padEnd(26)} findings: ${count}`);
    }
    lines.push('');
  }
  lines.push(...report.notes.map((note) => `* ${note}`));
  return lines.join('\n');
}
