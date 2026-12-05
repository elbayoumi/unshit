import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, sep } from 'node:path';
import type { FileEntry, PluginConfig, UnshitConfig } from '../contracts.js';
import { renderPhpPluginScript } from '../plugins/php-validator.js';
import { renderShellPluginScript } from '../plugins/shell-validator.js';
import { runPlugin } from './plugin-runner.js';

export interface BootstrapFixturePair {
  good: { relPath: string; content: string };
  bad: { relPath: string; content: string };
}

export interface AutoBootstrapResult {
  ok: boolean;
  detectedExtensions: string[];
  addedExtensions: string[];
  addedPlugins: string[];
  error?: string;
}

const PHP_FIXTURES: BootstrapFixturePair = {
  good: {
    relPath: 'good.php',
    content: '<?php\nfunction add(int $a, int $b): int {\n    return $a + $b;\n}\n',
  },
  bad: {
    relPath: 'bad.php',
    content: '<?php\nvar_dump($x);\neval($code);\n',
  },
};

function isExcludedPath(rel: string, name: string, excludes: string[]): boolean {
  if (name.startsWith('.') && name !== '.agent') return true;
  return excludes.some((exclude) => exclude.includes('/')
    ? rel === exclude || rel.startsWith(`${exclude}/`)
    : name === exclude);
}

/**
 * Walks `rootDir` (skipping `config.exclude` and dotfiles) and returns extensions
 * present in the repo that are not yet in `config.include`.
 */
export async function detectUnconfiguredExtensions(
  rootDir: string,
  config: UnshitConfig,
): Promise<string[]> {
  const includeSet = new Set(config.include.map((e) => e.toLowerCase()));
  const found = new Set<string>();

  async function walk(dir: string, relPrefix: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!isExcludedPath(rel, entry.name, config.exclude)) {
          await walk(join(dir, entry.name), rel);
        }
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        if (ext && !includeSet.has(ext)) {
          found.add(ext);
        }
      }
    }
  }

  await walk(rootDir, '');
  return [...found].sort();
}

/**
 * Validates a plugin against a minimal good/bad fixture pair in an isolated temp directory
 * before it can be registered in `unshit.config.json`.
 */
export async function validatePluginWithFixtures(
  plugin: PluginConfig,
  rootDir: string,
  fixtures: BootstrapFixturePair,
): Promise<{ valid: boolean; reason?: string }> {
  const tmpDir = await mkdtemp(join(tmpdir(), 'unshit-bootstrap-'));
  try {
    const goodAbs = join(tmpDir, fixtures.good.relPath);
    const badAbs = join(tmpDir, fixtures.bad.relPath);
    await writeFile(goodAbs, fixtures.good.content, 'utf8');
    await writeFile(badAbs, fixtures.bad.content, 'utf8');

    const entries: FileEntry[] = [
      {
        absPath: goodAbs,
        relPath: fixtures.good.relPath,
        ext: extname(fixtures.good.relPath).toLowerCase(),
        content: fixtures.good.content,
        lines: fixtures.good.content.split(/\r?\n/),
      },
      {
        absPath: badAbs,
        relPath: fixtures.bad.relPath,
        ext: extname(fixtures.bad.relPath).toLowerCase(),
        content: fixtures.bad.content,
        lines: fixtures.bad.content.split(/\r?\n/),
      },
    ];

    // Resolve relative script args against rootDir so the plugin runs from tmpDir safely.
    const resolvedPlugin: PluginConfig = {
      ...plugin,
      args: (plugin.args ?? []).map((arg) =>
        arg.startsWith('.unshit/') || arg.startsWith('./') ? join(rootDir, arg) : arg,
      ),
    };

    const res = await runPlugin(resolvedPlugin, tmpDir, entries);
    if (res.error) {
      return { valid: false, reason: `plugin execution failed: ${res.error}` };
    }
    const goodFindings = res.findings.filter((f) => f.file === fixtures.good.relPath);
    const badFindings = res.findings.filter((f) => f.file === fixtures.bad.relPath);
    if (goodFindings.length > 0) {
      return {
        valid: false,
        reason: `plugin reported ${goodFindings.length} false-positive finding(s) on good fixture`,
      };
    }
    if (badFindings.length === 0) {
      return {
        valid: false,
        reason: 'plugin reported 0 findings on bad fixture',
      };
    }
    return { valid: true };
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

interface BootstrapSpec {
  name: string;
  extensions: string[];
  scriptRel: string;
  renderScript: () => string;
  fixtures: BootstrapFixturePair;
}

const BOOTSTRAP_SPECS: BootstrapSpec[] = [
  {
    name: 'php-validator',
    extensions: ['.php'],
    scriptRel: '.unshit/plugins/php-validator.mjs',
    renderScript: renderPhpPluginScript,
    fixtures: PHP_FIXTURES,
  },
  {
    name: 'shell-validator',
    extensions: ['.sh', '.bash'],
    scriptRel: '.unshit/plugins/shell-validator.mjs',
    renderScript: renderShellPluginScript,
    fixtures: {
      good: {
        relPath: 'good.sh',
        content: '#!/usr/bin/env bash\nset -euo pipefail\necho "ok"\n',
      },
      bad: {
        relPath: 'bad.sh',
        content: '#!/usr/bin/env bash\neval "$USER_INPUT"\n',
      },
    },
  },
];

/**
 * Detects unconfigured extensions, scaffolds local validators, verifies each against
 * a minimal good/bad fixture pair, and only registers verified plugins in `config`.
 */
function isErrno(err: unknown, code: string): boolean {
  return (
    err instanceof Error &&
    'code' in err &&
    (err as NodeJS.ErrnoException).code === code
  );
}

/**
 * Ensures every component of `relPath` (relative to `rootDir`) is a real directory
 * inside the repository, creating missing components. Never follows symlinks and
 * refuses directories that escape the repository root.
 */
async function ensureSafeDir(rootDir: string, relPath: string): Promise<void> {
  const rootReal = await realpath(rootDir);
  const segments = relPath.split('/').filter((s) => s.length > 0 && s !== '.');
  let current = rootDir;
  for (const segment of segments) {
    current = join(current, segment);
    let st;
    try {
      st = await lstat(current);
    } catch (err) {
      if (!isErrno(err, 'ENOENT')) throw err;
      await mkdir(current);
      st = await lstat(current);
    }
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to follow symlinked directory: ${current}`);
    }
    if (!st.isDirectory()) {
      throw new Error(`Not a directory: ${current}`);
    }
    const real = await realpath(current);
    if (real !== rootReal && !real.startsWith(rootReal + sep)) {
      throw new Error(`Directory escapes repository root: ${current}`);
    }
  }
}

export async function runAutoBootstrap(
  rootDir: string,
  config: UnshitConfig,
): Promise<AutoBootstrapResult> {
  const detectedExtensions = await detectUnconfiguredExtensions(rootDir, config);
  const addedExtensions: string[] = [];
  const addedPlugins: string[] = [];

  for (const spec of BOOTSTRAP_SPECS) {
    const matchedExts = spec.extensions.filter((ext) => detectedExtensions.includes(ext));
    const alreadyConfigured = (config.plugins ?? []).some((p) => p.name === spec.name);
    if (matchedExts.length === 0 || alreadyConfigured) continue;

    const scriptContent = spec.renderScript();
    const scriptBytes = Buffer.from(scriptContent, 'utf8');
    const scriptAbs = join(rootDir, spec.scriptRel);

    // Validate the packaged script bytes in a private temp directory first, executing
    // only that temp copy. The repository destination is never executed for validation.
    const tempDir = await mkdtemp(join(tmpdir(), 'unshit-bootstrap-'));
    let tempScriptAbs = '';
    try {
      tempScriptAbs = join(tempDir, 'validator.mjs');
      await writeFile(tempScriptAbs, scriptContent, 'utf8');

      const plugin: PluginConfig = {
        name: spec.name,
        command: 'node',
        args: [spec.scriptRel],
        extensions: spec.extensions,
        timeoutMs: 10_000,
      };

      const validationPlugin: PluginConfig = {
        ...plugin,
        args: [tempScriptAbs],
      };

      const validation = await validatePluginWithFixtures(validationPlugin, rootDir, spec.fixtures);
      if (!validation.valid) {
        return {
          ok: false,
          detectedExtensions,
          addedExtensions,
          addedPlugins,
          error: `Auto-bootstrap rejected ${spec.name}: ${validation.reason}`,
        };
      }

      // Only after validation: safely create/use the destination, never following
      // symlinks and never overwriting a different existing file.
      try {
        await ensureSafeDir(rootDir, '.unshit/plugins');
      } catch (err) {
        return {
          ok: false,
          detectedExtensions,
          addedExtensions,
          addedPlugins,
          error: `Auto-bootstrap rejected ${spec.name}: ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      // Inspect destination without following it.
      let destStatus: 'missing' | 'identical' | 'different' = 'missing';
      try {
        const st = await lstat(scriptAbs);
        if (st.isSymbolicLink()) {
          throw new Error(`Refusing to follow symlinked destination: ${scriptAbs}`);
        }
        if (!st.isFile()) {
          throw new Error(`Destination is not a regular file: ${scriptAbs}`);
        }
        const existing = await readFile(scriptAbs);
        destStatus = Buffer.compare(existing, scriptBytes) === 0 ? 'identical' : 'different';
      } catch (err) {
        if (!isErrno(err, 'ENOENT')) {
          return {
            ok: false,
            detectedExtensions,
            addedExtensions,
            addedPlugins,
            error: `Auto-bootstrap rejected ${spec.name}: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        destStatus = 'missing';
      }

      if (destStatus === 'different') {
        return {
          ok: false,
          detectedExtensions,
          addedExtensions,
          addedPlugins,
          error: `Auto-bootstrap rejected ${spec.name}: destination already exists with different content: ${scriptAbs}`,
        };
      }

      if (destStatus === 'missing') {
        try {
          const handle = await open(
            scriptAbs,
            constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
            0o600,
          );
          try {
            await handle.writeFile(scriptContent, 'utf8');
          } finally {
            await handle.close();
          }
        } catch (err) {
          // If it now exists identically, reuse it; otherwise report.
          let nowIdentical = false;
          try {
            const st = await lstat(scriptAbs);
            if (st.isFile() && !st.isSymbolicLink()) {
              const existing = await readFile(scriptAbs);
              nowIdentical = Buffer.compare(existing, scriptBytes) === 0;
            }
          } catch {
            nowIdentical = false;
          }
          if (!nowIdentical) {
            return {
              ok: false,
              detectedExtensions,
              addedExtensions,
              addedPlugins,
              error: `Auto-bootstrap rejected ${spec.name}: could not create destination ${scriptAbs}: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }
      }

      for (const ext of spec.extensions) {
        if (!config.include.includes(ext)) {
          config.include = [...config.include, ext];
          addedExtensions.push(ext);
        }
      }
      config.plugins = [...(config.plugins ?? []), plugin];
      addedPlugins.push(plugin.name);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }

  return {
    ok: true,
    detectedExtensions,
    addedExtensions,
    addedPlugins,
  };
}
