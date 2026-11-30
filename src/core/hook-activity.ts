import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { VERSION } from '../version.js';
import type { Finding } from '../contracts.js';

export async function recordHookActivity(
  directory: string,
  outcome: 'no-blocking-findings' | 'blocked' | 'block-suppressed',
  findings: readonly Finding[],
): Promise<void> {
  const stateDirectory = join(directory, '.unshit');
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  if (!(await lstat(stateDirectory)).isDirectory()) throw new Error('Invalid activity directory');

  const event = {
    schemaVersion: 1,
    at: new Date().toISOString(),
    version: VERSION,
    source: 'hook',
    outcome,
    findingCount: findings.length,
    ruleIds: [...new Set(findings.map((finding) => finding.ruleId))].sort(),
  };
  const log = await open(
    join(stateDirectory, 'hook-activity.jsonl'),
    constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    if (!(await log.stat()).isFile()) throw new Error('Invalid activity log');
    await log.appendFile(`${JSON.stringify(event)}\n`, 'utf8');
  } finally {
    await log.close();
  }
}
