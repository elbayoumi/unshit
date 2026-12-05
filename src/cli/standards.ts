import { buildStandardsReport, renderStandardsReport } from '../standards/report.js';
import type { CommandContext } from './shared.js';

/** Opt-in: reads the scan the other commands already run and adds rule-card context. Never changes their output. */
export function runStandardsCommand({ scan, format, config }: CommandContext): number {
  const report = buildStandardsReport(scan.files, scan.findings, undefined, new Set(config.disabledRules));
  console.log(format === 'json' ? JSON.stringify(report, null, 2) : renderStandardsReport(report));
  return 0;
}
