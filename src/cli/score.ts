import { EXIT_INCOMPLETE, failedPluginNames, type CommandContext } from './shared.js';

export function runScoreCommand({ score, format }: CommandContext): number {
  if (format === 'json') {
    console.log(JSON.stringify(score, null, 2));
  } else {
    const verdict = score.incomplete
      ? `INCOMPLETE, no grade (plugin failed: ${failedPluginNames(score.pluginFailures ?? [])}) — partial score ${score.score}/100`
      : `${score.score}/100 (Grade ${score.grade})`;
    console.log(`unshit score: ${verdict} — ${score.totalFindings} findings across ${score.totalFiles} files (${score.totalLines} lines)${score.strict ? ` [strict: -${score.absolutePenalty} absolute]` : ''}`);
    console.log('By category:', JSON.stringify(score.byCategory));
  }
  return score.incomplete ? EXIT_INCOMPLETE : 0;
}
