// Scope handling for recall-extra's ts/unused-type-export injections.
// Kept separate from inject.mjs so neither benchmark helper exceeds the
// react/god-file line limit when unshit scans its own repository.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickN, listSourceFiles as rawListSourceFiles } from '../recall/lib.mjs';

function listSourceFiles(work) {
  const excluded = /(^|\/)(fixtures|__fixtures__|\.oss-bench|research|benchmark\/frozen|\.unshit|playwright-report|vendor|storage|__pycache__|venv|\.venv|\.dart_tool|static\/lib)\//;
  return rawListSourceFiles(work).filter((f) => !excluded.test(f));
}

export { listSourceFiles as listExtraSourceFiles };

/** Report-only row for unused types in STAR-consumed entry/public-API files. */
export const UNUSED_TYPE_ENTRY_ROW = 'ts/unused-type-export [entry-point, out of scope]';

function appendBlock(filePath, text) {
  const prev = readFileSync(filePath, 'utf8');
  const sep = prev.endsWith('\n') ? '' : '\n';
  writeFileSync(filePath, prev + sep + text + '\n', 'utf8');
  return prev.split('\n').length + (sep ? 1 : 0);
}

/**
 * Deliberate out-of-scope injections: unused types placed in STAR-consumed
 * entry/public-API files. Measured in a separate row and excluded from the
 * in-scope recall denominator. The caller supplies the file list (derived
 * from unshit's compiled dead-export analysis), not a heuristic.
 */
export function injectUnusedTypeExportEntryPoints(work, files, n, rand) {
  const candidates = files.filter((f) => /\.(ts|tsx)$/.test(f) && !/\.d\.ts$/.test(f));
  const picked = pickN(candidates, Math.min(n, candidates.length), rand);
  const injections = [];
  for (let i = 0; i < picked.length; i++) {
    const file = picked[i];
    const marker = `__unshitRecallUnusedTypeEntry_${i}_${Math.floor(rand() * 1e6)}`;
    const line = appendBlock(join(work, file), `export type ${marker} = { __marker: '${marker}' };`);
    injections.push({
      ruleId: 'ts/unused-type-export',
      reportRuleId: UNUSED_TYPE_ENTRY_ROW,
      outOfScope: true,
      file,
      line,
      marker,
      kind: 'unused-type-export-entry',
    });
  }
  return injections;
}
