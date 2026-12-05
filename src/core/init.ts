import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_CONFIG, loadConfig } from '../config.js';
import { runAutoBootstrap } from './auto-bootstrap.js';
import { createBaseline } from './pinner.js';
import { runScan } from './scanner.js';

const CONFIG_FILENAME = 'unshit.config.json';
const BASELINE_FILENAME = 'unshit.baseline.json';
const SETTINGS_DIR = '.claude';
const SETTINGS_FILENAME = 'settings.json';
const SETTINGS_BACKUP_FILENAME = 'settings.json.bak';
const HOOK_MATCHER = 'Write|Edit|MultiEdit';
const HOOK_COMMAND = 'unshit hook --stdin';
const UNSHIT_HOOK_RE = /^(?:npx -y unshit|unshit) hook --stdin((?:\s+(?:--allow-plugins|--no-cache))*)\s*$/;

function isEditMatcher(matcher: unknown): matcher is string {
  if (typeof matcher !== 'string' || matcher.trim() === '') return false;
  const tokens = matcher.split('|').map((t) => t.trim());
  return tokens.length > 0 && tokens.every((t) => t === 'Write' || t === 'Edit' || t === 'MultiEdit');
}

function isCurrentUnshitCommand(command: string): boolean {
  return command.trim().startsWith('unshit hook --stdin');
}

type HookEntry = { type?: string; command?: string; [key: string]: unknown };
type HookGroup = { matcher?: string; hooks?: HookEntry[]; [key: string]: unknown };
interface ClaudeSettings {
  hooks?: Record<string, HookGroup[]>;
  [key: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isErrno(value: unknown, code: string): boolean {
  return (
    value instanceof Error &&
    'code' in value &&
    (value as NodeJS.ErrnoException).code === code
  );
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch (err) {
    if (isErrno(err, 'ENOENT')) return false;
    throw err;
  }
}

async function backupSettingsAndReport(
  settingsPath: string,
  backupPath: string,
  raw: string,
  reason: string,
): Promise<number> {
  await writeFile(backupPath, raw, 'utf8');
  console.error(
    `[unshit init] ${reason} in ${settingsPath}; backed up to ${backupPath}. ` +
      `Add this hook manually: matcher "${HOOK_MATCHER}", command "${HOOK_COMMAND}".`,
  );
  return 2;
}

function parseUnshitHookFlags(command: string): string | null {
  const match = command.trim().match(UNSHIT_HOOK_RE);
  if (!match) return null;
  return match[1].trim();
}

function isUnshitHookEntry(hook: unknown): hook is HookEntry {
  return (
    isRecord(hook) &&
    hook.type === 'command' &&
    typeof hook.command === 'string' &&
    parseUnshitHookFlags(hook.command) !== null
  );
}

/**
 * Reads or creates `.claude/settings.json` and adds the unshit PreToolUse hook
 * without removing other settings, hooks, or hook groups.
 */
async function ensureClaudeHook(rootDir: string): Promise<number> {
  const dir = join(rootDir, SETTINGS_DIR);
  const settingsPath = join(dir, SETTINGS_FILENAME);
  const backupPath = join(dir, SETTINGS_BACKUP_FILENAME);

  let raw: string | undefined;
  try {
    raw = await readFile(settingsPath, 'utf8');
  } catch (err) {
    if (!isErrno(err, 'ENOENT')) throw err;
  }

  if (raw === undefined) {
    const settings: ClaudeSettings = {
      hooks: { PreToolUse: [{ matcher: HOOK_MATCHER, hooks: [{ type: 'command', command: HOOK_COMMAND }] }] },
    };
    await mkdir(dir, { recursive: true });
    await writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
    console.log(`[unshit init] Created ${settingsPath} with unshit PreToolUse hook.`);
    return 0;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return backupSettingsAndReport(
      settingsPath,
      backupPath,
      raw,
      `Invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }

  if (!isRecord(parsed)) {
    return backupSettingsAndReport(settingsPath, backupPath, raw, 'Expected a JSON object');
  }
  if ('hooks' in parsed && parsed.hooks !== undefined && !isRecord(parsed.hooks)) {
    return backupSettingsAndReport(settingsPath, backupPath, raw, 'Invalid "hooks" section');
  }

  const hooks = (isRecord(parsed.hooks) ? parsed.hooks : {}) as Record<string, unknown>;
  if ('PreToolUse' in hooks && hooks.PreToolUse !== undefined && !Array.isArray(hooks.PreToolUse)) {
    return backupSettingsAndReport(settingsPath, backupPath, raw, 'Invalid "hooks.PreToolUse" section');
  }

  const preToolUse = (Array.isArray(hooks.PreToolUse) ? [...hooks.PreToolUse] : []) as HookGroup[];

  // Validate hook arrays for edit-matcher groups up front.
  for (const group of preToolUse) {
    if (!isRecord(group) || !isEditMatcher(group.matcher)) continue;
    if (group.hooks === undefined) continue;
    if (!Array.isArray(group.hooks)) {
      return backupSettingsAndReport(settingsPath, backupPath, raw, 'Invalid PreToolUse "hooks" array');
    }
  }

  // Collect unshit hook entries across all edit-matcher groups.
  const candidates: { flags: string; group: HookGroup; command: string }[] = [];
  for (const group of preToolUse) {
    if (!isRecord(group) || !isEditMatcher(group.matcher) || !Array.isArray(group.hooks)) continue;
    for (const hook of group.hooks) {
      const flags = isUnshitHookEntry(hook) ? parseUnshitHookFlags(hook.command as string) : null;
      if (flags !== null) candidates.push({ flags: flags as string, group, command: hook.command as string });
    }
  }

  const candidateInFullGroup =
    candidates.length === 1 && candidates[0].group.matcher === HOOK_MATCHER;
  const needsChange =
    !(candidates.length === 1 &&
      isCurrentUnshitCommand(candidates[0].command) &&
      candidateInFullGroup);

  if (!needsChange) {
    console.log(`[unshit init] Kept existing unshit hook in ${settingsPath}.`);
    return 0;
  }

  // Remove all unshit hook entries from edit-matcher groups, tracking emptied groups.
  const emptied = new Set<HookGroup>();
  for (const group of preToolUse) {
    if (!isRecord(group) || !isEditMatcher(group.matcher) || !Array.isArray(group.hooks)) continue;
    const hadUnshit = group.hooks.some((h) => isUnshitHookEntry(h));
    const filtered = group.hooks.filter((hook) => !isUnshitHookEntry(hook));
    if (filtered.length !== group.hooks.length) {
      group.hooks = filtered;
    }
    if (hadUnshit && Array.isArray(group.hooks) && group.hooks.length === 0) {
      emptied.add(group);
    }
  }

  // Drop groups that became empty after removing unshit hooks.
  for (let i = preToolUse.length - 1; i >= 0; i--) {
    if (emptied.has(preToolUse[i])) preToolUse.splice(i, 1);
  }

  // Choose flags: prefer a variant without --allow-plugins.
  let chosenFlags = '';
  if (candidates.length > 0) {
    const withoutAllow = candidates.filter((c) => !c.flags.split(/\s+/).includes('--allow-plugins'));
    const chosen = withoutAllow.length > 0 ? withoutAllow[0] : candidates[0];
    chosenFlags = chosen.flags;
  }

  const migratedCommand = chosenFlags ? `${HOOK_COMMAND} ${chosenFlags}` : HOOK_COMMAND;

  // Find or create the full matcher group for the single active hook.
  let primary = preToolUse.find((group) => isRecord(group) && group.matcher === HOOK_MATCHER);
  if (!primary) {
    primary = { matcher: HOOK_MATCHER, hooks: [] };
    preToolUse.push(primary);
  }
  if (primary.hooks === undefined) {
    primary.hooks = [];
  } else if (!Array.isArray(primary.hooks)) {
    return backupSettingsAndReport(settingsPath, backupPath, raw, 'Invalid PreToolUse "hooks" array');
  }
  primary.hooks.push({ type: 'command', command: migratedCommand });

  const next: ClaudeSettings = {
    ...parsed,
    hooks: { ...hooks, PreToolUse: preToolUse },
  };
  await writeFile(settingsPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  console.log(`[unshit init] Merged unshit PreToolUse hook into ${settingsPath}.`);
  return 0;
}


/**
 * Bootstraps unshit config, the Claude Code guardrail hook, and a baseline snapshot.
 * Returns 0 on success and a non-zero exit code on failure.
 */
export async function runInit(
  rootDir: string,
  options: { force?: boolean; auto?: boolean; hook?: boolean } = {},
): Promise<number> {
  const force = options.force === true;
  const auto = options.auto === true;
  const hook = options.hook !== false;
  const configPath = join(rootDir, CONFIG_FILENAME);
  const baselinePath = join(rootDir, BASELINE_FILENAME);

  try {
    if (force || !(await exists(configPath))) {
      await writeFile(configPath, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, 'utf8');
      console.log(`[unshit init] Wrote ${configPath}.`);
    } else {
      console.log(`[unshit init] Kept existing ${configPath}.`);
    }

    if (auto) {
      const config = await loadConfig(rootDir);
      const bootstrap = await runAutoBootstrap(rootDir, config);
      if (!bootstrap.ok) {
        console.error(`[unshit init --auto] ${bootstrap.error}`);
        return 2;
      }
      if (bootstrap.addedExtensions.length > 0 || bootstrap.addedPlugins.length > 0) {
        await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
        console.log(
          `[unshit init --auto] Validated and registered plugins (${bootstrap.addedPlugins.join(', ')}) ` +
            `for extensions (${bootstrap.addedExtensions.join(', ')}) in ${configPath}.`,
        );
        if (bootstrap.addedPlugins.length > 0) {
          console.log(
            `[unshit init --auto] The guardrail hook skips config plugins unless you add ` +
              `\`--allow-plugins\` to the hook command in your own Claude settings, and only for repositories you trust.`,
          );
        }
      } else {
        console.log(
          `[unshit init --auto] No new auto-bootstrap plugins needed ` +
            `(unconfigured extensions seen: ${bootstrap.detectedExtensions.join(', ') || 'none'}).`,
        );
      }
    }

    if (hook) {
      const settingsCode = await ensureClaudeHook(rootDir);
      if (settingsCode !== 0) return settingsCode;
      console.log(
        `[unshit init] The hook uses the global \`unshit\` binary; install it with \`npm install -g unshit\`.`,
      );
    }

    if (force || !(await exists(baselinePath))) {
      const config = await loadConfig(rootDir);
      const scan = await runScan(rootDir, config);
      const snapshot = await createBaseline(scan);
      console.log(
        `[unshit init] Wrote ${baselinePath}: ${snapshot.score.score}/100 ` +
          `(${snapshot.fingerprints.length} findings, ${Object.keys(snapshot.fileHashes).length} files).`,
      );
    } else {
      console.log(`[unshit init] Kept existing ${baselinePath}.`);
    }
    return 0;
  } catch (err) {
    console.error(`[unshit init] ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}
