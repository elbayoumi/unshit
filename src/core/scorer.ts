import type { Category, FileEntry, Finding, PluginFailure, ScoreBreakdown, Severity } from '../contracts.js';

const WEIGHT: Record<Severity, number> = {
  error: 4,
  warn: 2,
  info: 0.5,
};

export interface ScoreOptions {
  /**
   * Adds an absolute penalty on top of the density penalty, so a large codebase
   * cannot dilute its findings into a clean score. Off by default: the default
   * score of a project does not change when this option exists.
   */
  strict?: boolean;
  /** Plugins that failed in this scan; any entry makes the result incomplete. */
  pluginFailures?: PluginFailure[];
}

/** Weight of the strict absolute penalty; scaled by sqrt(points) to stay sublinear. */
const STRICT_PENALTY_FACTOR = 3.5;
/** The strict penalty never removes more than this many points on its own. */
const STRICT_PENALTY_CAP = 45;

/**
 * Computes a deterministic 0-100 codebase health score from findings and codebase size.
 */
export function computeScore(files: FileEntry[], findings: Finding[], options: ScoreOptions = {}): ScoreBreakdown {
  const totalFiles = files.length;
  const totalLines = files.reduce((acc, f) => acc + f.lines.length, 0);

  const byCategory: Record<Category, number> = {
    css: 0,
    types: 0,
    i18n: 0,
    architecture: 0,
    slop: 0,
    duplication: 0,
    'dead-code': 0,
    performance: 0,
  };
  const bySeverity: Record<Severity, number> = { error: 0, warn: 0, info: 0 };

  let penaltyPoints = 0;
  for (const f of findings) {
    byCategory[f.category] += 1;
    bySeverity[f.severity] += 1;
    penaltyPoints += WEIGHT[f.severity];
  }

  const kloc = Math.max(1, totalLines / 1000);
  const densityPenalty = (penaltyPoints / kloc) * 1.4;
  const absolutePenalty = options.strict
    ? Math.min(STRICT_PENALTY_CAP, STRICT_PENALTY_FACTOR * Math.sqrt(penaltyPoints))
    : 0;
  const score = Math.max(0, Math.min(100, Math.round(100 - densityPenalty - absolutePenalty)));

  let grade: NonNullable<ScoreBreakdown['grade']> = 'F';
  if (score >= 90) grade = 'A';
  else if (score >= 78) grade = 'B';
  else if (score >= 62) grade = 'C';
  else if (score >= 45) grade = 'D';

  const failed = options.pluginFailures ?? [];

  return {
    score,
    grade: failed.length > 0 ? null : grade,
    ...(failed.length > 0 ? { incomplete: true as const, pluginFailures: failed } : {}),
    ...(options.strict
      ? { strict: true, absolutePenalty: Math.round(absolutePenalty * 10) / 10 }
      : {}),
    totalFiles,
    totalLines,
    totalFindings: findings.length,
    byCategory,
    bySeverity,
  };
}
