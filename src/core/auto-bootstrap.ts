import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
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

    const pluginsDir = join(rootDir, '.unshit', 'plugins');
    const scriptAbs = join(rootDir, spec.scriptRel);
    await mkdir(pluginsDir, { recursive: true });
    await writeFile(scriptAbs, spec.renderScript(), 'utf8');

    const plugin: PluginConfig = {
      name: spec.name,
      command: 'node',
      args: [spec.scriptRel],
      extensions: spec.extensions,
      timeoutMs: 10_000,
    };

    const validation = await validatePluginWithFixtures(plugin, rootDir, spec.fixtures);
    if (!validation.valid) {
      await rm(scriptAbs, { force: true });
      return {
        ok: false,
        detectedExtensions,
        addedExtensions,
        addedPlugins,
        error: `Auto-bootstrap rejected ${spec.name}: ${validation.reason}`,
      };
    }

    for (const ext of spec.extensions) {
      if (!config.include.includes(ext)) {
        config.include = [...config.include, ext];
        addedExtensions.push(ext);
      }
    }
    config.plugins = [...(config.plugins ?? []), plugin];
    addedPlugins.push(plugin.name);
  }

  return {
    ok: true,
    detectedExtensions,
    addedExtensions,
    addedPlugins,
  };
}
