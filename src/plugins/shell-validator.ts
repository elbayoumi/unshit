import { pathToFileURL } from 'node:url';

/**
 * Returns a self-contained ESM plugin script for `.sh` / `.bash` files:
 * runs `bash -n` syntax check (when `bash` is on PATH) plus basic shell safety rules,
 * outputting strict JSON `Finding[]` on stdout.
 */
export function renderShellPluginScript(): string {
  return `import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SHELL_RULES = [
  {
    ruleId: 'shell/eval-usage',
    severity: 'error',
    regex: /(?:^|[;&|\\s])eval\\s+/,
    message: 'Avoid eval in shell scripts; use arrays or explicit command invocation.',
  },
  {
    ruleId: 'shell/curl-pipe-sh',
    severity: 'error',
    regex: /\\b(?:curl|wget)\\b[^|]*\\|\\s*(?:sh|bash)\\b/,
    message: 'Avoid piping curl/wget directly into sh/bash; download and verify first.',
  },
];

async function checkShellSyntax(absPath, relPath) {
  try {
    await execFileAsync('bash', ['-n', absPath], { timeout: 5000 });
    return null;
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    const output = String(err?.stderr || err?.stdout || err?.message || 'Shell syntax error').trim();
    const lineMatch = /line (\\d+)/i.exec(output);
    const line = lineMatch ? Math.max(1, Number(lineMatch[1])) : 1;
    return {
      ruleId: 'shell/syntax-error',
      category: 'types',
      tier: 'structural',
      severity: 'error',
      fixability: 'manual',
      confidence: 1,
      file: relPath,
      span: { line, column: 1 },
      message: output.split(/\\r?\\n/)[0] || 'Shell syntax error',
      evidence: output.slice(0, 120),
    };
  }
}

function scanShellRules(content, relPath) {
  const findings = [];
  const lines = content.split(/\\r?\\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? '';
    const trimmed = lineText.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    for (const rule of SHELL_RULES) {
      const m = rule.regex.exec(lineText);
      if (!m) continue;
      findings.push({
        ruleId: rule.ruleId,
        category: 'slop',
        tier: 'heuristic',
        severity: rule.severity,
        fixability: 'manual',
        confidence: 0.9,
        file: relPath,
        span: { line: i + 1, column: (m.index ?? 0) + 1 },
        message: rule.message,
        evidence: trimmed.slice(0, 120),
      });
    }
  }
  return findings;
}

export async function analyzeShellFiles(files) {
  const findings = [];
  for (const file of files) {
    if (!file || typeof file.absPath !== 'string' || typeof file.relPath !== 'string') continue;
    const syntaxFinding = await checkShellSyntax(file.absPath, file.relPath);
    if (syntaxFinding) findings.push(syntaxFinding);
    try {
      const content = await readFile(file.absPath, 'utf8');
      findings.push(...scanShellRules(content, file.relPath));
    } catch {
      /* unreadable file */
    }
  }
  return findings;
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  const input = raw ? JSON.parse(raw) : { files: [] };
  const files = Array.isArray(input.files) ? input.files : [];
  const findings = await analyzeShellFiles(files);
  process.stdout.write(JSON.stringify(findings));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(String(err instanceof Error ? err.message : err));
    process.exit(1);
  });
}
`;
}

export const SHELL_PLUGIN_SOURCE_URL = pathToFileURL(import.meta.filename ?? '').href;
