import { pathToFileURL } from 'node:url';

/**
 * Returns a self-contained ESM plugin script for `.php` files:
 * runs `php -l` syntax check (when `php` is on PATH) plus basic PHP rules,
 * outputting strict JSON `Finding[]` on stdout.
 */
export function renderPhpPluginScript(): string {
  return `import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PHP_RULES = [
  {
    ruleId: 'php/eval-usage',
    severity: 'error',
    regex: /\\beval\\s*\\(/,
    message: 'Avoid eval() on dynamic PHP code; use explicit dispatch or templates.',
  },
  {
    ruleId: 'php/debug-dump',
    severity: 'warn',
    regex: /\\b(?:var_dump|dd|print_r)\\s*\\(/,
    message: 'Remove debug dump call (var_dump/dd/print_r) before committing.',
  },
  {
    ruleId: 'php/extract-usage',
    severity: 'warn',
    regex: /\\bextract\\s*\\(/,
    message: 'Avoid extract(); it pollutes symbol tables and hides variable origins.',
  },
  {
    ruleId: 'php/error-suppression',
    severity: 'warn',
    regex: /\\berror_reporting\\s*\\(\\s*0\\s*\\)/,
    message: 'Avoid error_reporting(0); handle or log errors explicitly.',
  },
];

async function checkPhpSyntax(absPath, relPath) {
  try {
    await execFileAsync('php', ['-l', absPath], { timeout: 5000 });
    return null;
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    const output = [err?.stderr, err?.stdout, err?.message].filter(Boolean).join('\\n').trim() || 'PHP syntax error';
    const lineMatch = /on line (\\d+)/i.exec(output);
    const line = lineMatch ? Math.max(1, Number(lineMatch[1])) : 1;
    return {
      ruleId: 'php/syntax-error',
      category: 'types',
      tier: 'structural',
      severity: 'error',
      fixability: 'manual',
      confidence: 1,
      file: relPath,
      span: { line, column: 1 },
      message: output.split(/\\r?\\n/)[0] || 'PHP syntax error',
      evidence: output.slice(0, 120),
    };
  }
}

function scanPhpRules(content, relPath) {
  const findings = [];
  const lines = content.split(/\\r?\\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? '';
    const trimmed = lineText.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) continue;
    for (const rule of PHP_RULES) {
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

export async function analyzePhpFiles(files) {
  const findings = [];
  for (const file of files) {
    if (!file || typeof file.absPath !== 'string' || typeof file.relPath !== 'string') continue;
    const syntaxFinding = await checkPhpSyntax(file.absPath, file.relPath);
    if (syntaxFinding) findings.push(syntaxFinding);
    try {
      const content = await readFile(file.absPath, 'utf8');
      findings.push(...scanPhpRules(content, file.relPath));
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
  const findings = await analyzePhpFiles(files);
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

async function runCli(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  const input = raw ? (JSON.parse(raw) as { files?: Array<{ absPath: string; relPath: string }> }) : { files: [] };
  const mod = await import(`data:text/javascript;base64,${Buffer.from(renderPhpPluginScript()).toString('base64')}`) as {
    analyzePhpFiles: (files: Array<{ absPath: string; relPath: string }>) => Promise<unknown[]>;
  };
  const findings = await mod.analyzePhpFiles(Array.isArray(input.files) ? input.files : []);
  process.stdout.write(JSON.stringify(findings));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    process.stderr.write(String(err instanceof Error ? err.message : err));
    process.exit(1);
  });
}
