import type { Severity } from '../contracts.js';
import { applySkillsDetox, auditSkills, type SkillsAuditReport } from '../core/skills-detox.js';
import { getFlag, getOpt, getTargetPath, SEV_RANK } from './shared.js';

function formatHuman(report: SkillsAuditReport): string {
  const lines: string[] = [
    `unshit skills: ${report.score}/100 (Grade ${report.grade}) — ${report.findings.length} findings across ${report.skills.length} skills/roles`,
    `By severity: error=${report.counts.error}, warn=${report.counts.warn}, info=${report.counts.info}`,
  ];
  if (report.findings.length === 0) {
    lines.push('No skill or agent-config issues found.');
    return lines.join('\n');
  }
  lines.push('');
  for (const f of report.findings) {
    lines.push(`[${f.severity.toUpperCase()}] ${f.ruleId} ${f.file}:${f.line} — ${f.message}`);
  }
  return lines.join('\n');
}

function formatMarkdown(report: SkillsAuditReport): string {
  const lines: string[] = [
    `# unshit skills report`,
    '',
    `- **Score:** ${report.score}/100 (Grade ${report.grade})`,
    `- **Skills/Roles scanned:** ${report.skills.length}`,
    `- **Findings:** ${report.findings.length} (error: ${report.counts.error}, warn: ${report.counts.warn}, info: ${report.counts.info})`,
    '',
  ];
  if (report.findings.length > 0) {
    lines.push('| Severity | Rule | File | Line | Message |');
    lines.push('|---|---|---|---|---|');
    for (const f of report.findings) {
      lines.push(`| ${f.severity} | ${f.ruleId} | \`${f.file}\` | ${f.line} | ${f.message} |`);
    }
  }
  return lines.join('\n');
}

export async function runSkillsCommand(rest: string[]): Promise<number> {
  const targetDir = getTargetPath(rest);
  const rawFormat = getOpt(rest, '--format') ?? (getFlag(rest, '--json') ? 'json' : 'human');
  if (!['human', 'json', 'markdown'].includes(rawFormat)) {
    console.error(`Invalid --format: ${rawFormat}. Expected human|json|markdown.`);
    return 2;
  }

  const failOn = getOpt(rest, '--fail-on') as Severity | undefined;
  if (failOn && !(failOn in SEV_RANK)) {
    console.error(`Invalid --fail-on: ${failOn}. Expected error|warn|info.`);
    return 2;
  }

  const fix = getFlag(rest, '--fix');
  const apply = getFlag(rest, '--apply');

  if (fix || apply) {
    const { report, syncActions } = await applySkillsDetox(targetDir, apply);
    if (rawFormat === 'json') {
      console.log(JSON.stringify({ ...report, syncActions }, null, 2));
    } else {
      console.log(formatHuman(report));
      if (syncActions.length > 0) {
        console.log('');
        for (const act of syncActions) {
          const prefix = act.applied ? 'APPLIED' : 'DRY-RUN';
          console.log(`[${prefix}] sync ${act.from} -> ${act.to}`);
        }
      }
    }
    return 0;
  }

  const report = await auditSkills(targetDir);
  if (rawFormat === 'json') {
    console.log(JSON.stringify(report, null, 2));
  } else if (rawFormat === 'markdown') {
    console.log(formatMarkdown(report));
  } else {
    console.log(formatHuman(report));
  }

  if (failOn) {
    const threshold = SEV_RANK[failOn];
    if (report.findings.some((f) => SEV_RANK[f.severity] >= threshold)) {
      return 1;
    }
  }
  return 0;
}
