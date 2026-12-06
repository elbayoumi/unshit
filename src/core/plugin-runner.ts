import { execFile } from 'node:child_process';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Category, DetectorTier, FileEntry, Finding, Fixability, PluginConfig, PluginFailure, Severity, UnshitConfig } from '../contracts.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const SAFE_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'SystemRoot', 'PATHEXT'] as const;

const VALID_CATEGORIES = new Set<Category>([
  'css', 'types', 'i18n', 'architecture', 'slop', 'duplication', 'dead-code', 'performance',
]);
const VALID_SEVERITIES = new Set<Severity>(['error', 'warn', 'info']);
const VALID_TIERS = new Set<DetectorTier>(['structural', 'heuristic']);
const VALID_FIXABILITY = new Set<Fixability>(['safe', 'unsafe', 'ai', 'manual']);

export interface PluginRunResult {
  findings: Finding[];
  error?: string;
}

/** Builds a minimal restricted environment so external plugins never inherit host secrets. */
export function buildRestrictedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SAFE_ENV_KEYS) {
    const val = process.env[key];
    if (typeof val === 'string') env[key] = val;
  }
  return env;
}

function normalizePluginFilePath(rootDir: string, rawFile: string): string | null {
  const trimmed = rawFile.trim().replaceAll('\\', '/');
  if (!trimmed) return null;
  const rootResolved = resolve(rootDir);
  const abs = isAbsolute(trimmed) ? resolve(trimmed) : resolve(rootResolved, trimmed);
  const rel = relative(rootResolved, abs).replaceAll('\\', '/');
  if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return null;
  return rel;
}

function validateFinding(raw: unknown, rootDir: string): Finding | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.ruleId !== 'string' || r.ruleId.trim() === '') return null;
  if (typeof r.file !== 'string' || r.file.trim() === '') return null;
  if (typeof r.message !== 'string' || r.message.trim() === '') return null;

  const relFile = normalizePluginFilePath(rootDir, r.file);
  if (!relFile) return null;

  if (typeof r.span !== 'object' || r.span === null || Array.isArray(r.span)) return null;
  const spanRaw = r.span as Record<string, unknown>;
  const line = spanRaw.line;
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) return null;
  const column = typeof spanRaw.column === 'number' && Number.isInteger(spanRaw.column) && spanRaw.column >= 1
    ? spanRaw.column
    : 1;

  const severity: Severity = typeof r.severity === 'string' && VALID_SEVERITIES.has(r.severity as Severity)
    ? (r.severity as Severity)
    : 'warn';
  if (r.severity !== undefined && !VALID_SEVERITIES.has(r.severity as Severity)) return null;

  const category: Category = typeof r.category === 'string' && VALID_CATEGORIES.has(r.category as Category)
    ? (r.category as Category)
    : 'slop';
  if (r.category !== undefined && !VALID_CATEGORIES.has(r.category as Category)) return null;

  const tier: DetectorTier = typeof r.tier === 'string' && VALID_TIERS.has(r.tier as DetectorTier)
    ? (r.tier as DetectorTier)
    : 'heuristic';
  const fixability: Fixability = typeof r.fixability === 'string' && VALID_FIXABILITY.has(r.fixability as Fixability)
    ? (r.fixability as Fixability)
    : 'manual';
  const confidence = typeof r.confidence === 'number' && Number.isFinite(r.confidence) && r.confidence >= 0 && r.confidence <= 1
    ? r.confidence
    : 0.9;
  const evidence = typeof r.evidence === 'string' ? r.evidence : '';

  const span: Finding['span'] = { line, column };
  if (typeof spanRaw.endLine === 'number' && Number.isInteger(spanRaw.endLine) && spanRaw.endLine >= line) {
    span.endLine = spanRaw.endLine;
  }
  if (typeof spanRaw.endColumn === 'number' && Number.isInteger(spanRaw.endColumn) && spanRaw.endColumn >= 1) {
    span.endColumn = spanRaw.endColumn;
  }

  return {
    ruleId: r.ruleId.trim(),
    category,
    tier,
    severity,
    fixability,
    confidence,
    file: relFile,
    span,
    message: r.message.trim(),
    evidence,
  };
}

function execPluginProcess(
  plugin: PluginConfig,
  rootDir: string,
  stdinPayload: string,
): Promise<{ stdout: string; stderr: string }> {
  const timeout = plugin.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolvePromise, rejectPromise) => {
    const child = execFile(
      plugin.command,
      plugin.args ?? [],
      {
        cwd: rootDir,
        env: buildRestrictedEnv(),
        timeout,
        maxBuffer: MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          const killed = (err as { killed?: boolean }).killed;
          const signal = (err as { signal?: string }).signal;
          if (killed || signal === 'SIGTERM') {
            rejectPromise(new Error(`timed out after ${timeout}ms`));
            return;
          }
          rejectPromise(new Error(stderr?.trim() || err.message));
          return;
        }
        resolvePromise({ stdout, stderr });
      },
    );
    child.stdin?.end(stdinPayload);
  });
}

/**
 * Runs a single out-of-process plugin against matching files and strictly validates JSON `Finding[]` output.
 */
export async function runPlugin(
  plugin: PluginConfig,
  rootDir: string,
  files: FileEntry[],
  disabledRules: Set<string> = new Set(),
): Promise<PluginRunResult> {
  if (plugin.enabled === false) return { findings: [] };

  const extFilter = plugin.extensions && plugin.extensions.length > 0
    ? new Set(plugin.extensions.map((e) => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`)))
    : null;

  const targetFiles = extFilter
    ? files.filter((f) => extFilter.has(f.ext.toLowerCase()))
    : files;

  if (targetFiles.length === 0) return { findings: [] };

  const payload = JSON.stringify({
    rootDir,
    files: targetFiles.map((f) => ({ relPath: f.relPath, absPath: f.absPath, ext: f.ext })),
  });

  let stdout: string;
  try {
    ({ stdout } = await execPluginProcess(plugin, rootDir, payload));
  } catch (err) {
    return { findings: [], error: err instanceof Error ? err.message : String(err) };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    return {
      findings: [],
      error: `invalid JSON output (${err instanceof Error ? err.message : String(err)})`,
    };
  }

  if (!Array.isArray(parsed)) {
    return { findings: [], error: 'plugin output must be a JSON array of Finding objects' };
  }

  const findings: Finding[] = [];
  for (const item of parsed) {
    const validated = validateFinding(item, rootDir);
    if (!validated) {
      return { findings: [], error: 'plugin output contains an invalid Finding entry' };
    }
    if (!disabledRules.has(validated.ruleId)) {
      findings.push(validated);
    }
  }

  return { findings };
}

/**
 * Executes all configured `config.plugins[]` sequentially, collecting valid findings
 * and every plugin that failed, so callers cannot mistake a failure for a clean run.
 */
export async function runPlugins(
  rootDir: string,
  config: UnshitConfig,
  files: FileEntry[],
): Promise<{ findings: Finding[]; failures: PluginFailure[] }> {
  const failures: PluginFailure[] = [];
  const plugins = config.plugins;
  if (!plugins || plugins.length === 0) return { findings: [], failures };

  const disabled = new Set(config.disabledRules);
  const allFindings: Finding[] = [];
  for (const plugin of plugins) {
    const res = await runPlugin(plugin, rootDir, files, disabled);
    if (res.error) {
      console.error(`[unshit plugin:${plugin.name}] ${res.error}`);
      failures.push({ plugin: plugin.name, error: res.error });
      continue;
    }
    allFindings.push(...res.findings);
  }
  return { findings: allFindings, failures };
}
