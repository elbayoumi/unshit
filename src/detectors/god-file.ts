import type { Detector, DetectorContext, Finding } from '../contracts.js';
import { COMPONENT_EXTS, componentScriptLineCount } from '../core/component-script.js';

const HOOK_RE = /\buse(State|Effect|Memo|Callback|Ref|Reducer|Context|LayoutEffect)\s*\(/g;
const POLYGLOT_CODE_EXTS = new Set(['.rs', '.dart', '.py']);
const POLYGLOT_LINE_FACTOR = 2;
const TEST_FILE_RE = /\.(test|spec)\.|_test\.(rs|dart|py)$|(^|\/)test_[^/]*\.py$|(^|\/)(tests?|__tests__|spec|migrations)\//;
const GENERATED_SUFFIX_RE = /\.(g|freezed|gr|mocks)\.dart$|_pb2(_grpc)?\.py$/;

export const godFileDetector: Detector = {
  id: 'react/god-file',
  category: 'architecture',
  tier: 'heuristic',
  severity: 'warn',
  description: 'Flags oversized modules exceeding line/hook-density thresholds.',
  detect(ctx: DetectorContext): Finding[] {
    const findings: Finding[] = [];
    const { godFileMaxLines, godFileMaxHooks } = ctx.config;

    for (const file of ctx.files) {
      if ((!file.sourceFile && !POLYGLOT_CODE_EXTS.has(file.ext)) || TEST_FILE_RE.test(file.relPath) || GENERATED_SUFFIX_RE.test(file.relPath)) {
        continue;
      }
      // Components are judged on their script logic; template and style markup do not count.
      const lineCount = COMPONENT_EXTS.has(file.ext) ? componentScriptLineCount(file.content) : file.lines.length;
      const hookMatches = file.sourceFile ? file.content.match(HOOK_RE) : null;
      const hookCount = hookMatches ? hookMatches.length : 0;

      // The line limit is React-calibrated; Rust/Dart/Python modules legitimately run longer.
      const lineLimit = file.sourceFile ? godFileMaxLines : godFileMaxLines * POLYGLOT_LINE_FACTOR;
      if (lineCount > lineLimit || hookCount > godFileMaxHooks) {
        findings.push({
          ruleId: this.id,
          category: this.category,
          tier: this.tier,
          severity: this.severity,
          fixability: 'ai',
          confidence: 0.9,
          file: file.relPath,
          span: { line: 1, column: 1 },
          // Hooks are a React idea: a Rust/Dart/Python module is judged on lines alone.
          message: file.sourceFile
            ? `Oversized module (${lineCount} ${COMPONENT_EXTS.has(file.ext) ? 'script ' : ''}lines${hookCount ? `, ${hookCount} hooks` : ''}; limits: ${lineLimit} lines / ${godFileMaxHooks} hooks). Split by domain.`
            : `Oversized module (${lineCount} lines; limit: ${lineLimit} lines). Split by domain.`,
          evidence: `${lineCount} LOC${hookCount ? `, ${hookCount} React hooks` : ''}`,
        });
      }
    }
    return findings;
  },
};
