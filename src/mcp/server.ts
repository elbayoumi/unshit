import { createInterface } from 'node:readline';
import { isAbsolute, resolve } from 'node:path';
import { loadConfig } from '../config.js';
import { evaluateGuard, getChangedFiles, getChangedLineRanges, loadBaseline, type LineRange } from '../core/pinner.js';
import { runScan } from '../core/scanner.js';
import { computeScore } from '../core/scorer.js';
import { VERSION } from '../version.js';
import { explainArchitecture } from './architecture-explain.js';
import { previewFixes } from './fix-preview.js';
import { checkPatch } from './patch-check.js';

interface JsonRpcReq {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const KNOWN_METHODS = new Set(['initialize', 'ping', 'tools/list', 'tools/call']);
const KNOWN_TOOLS = new Set([
  'unshit_scan',
  'unshit_score',
  'unshit_guard',
  'unshit_check_patch',
  'unshit_explain_architecture',
  'unshit_fix_preview',
]);

function baseDir(): string {
  const env = process.env.CLAUDE_PROJECT_DIR;
  if (typeof env === 'string' && env.trim()) return env.trim();
  return process.cwd();
}

function resolveRoot(raw?: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return resolve(baseDir());
  const trimmed = raw.trim();
  if (isAbsolute(trimmed)) return resolve(trimmed);
  return resolve(baseDir(), trimmed);
}

function send(msg: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function sendInitialize(req: JsonRpcReq): void {
  send({
    jsonrpc: '2.0',
    id: req.id ?? null,
    result: {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'unshit', version: VERSION },
    },
  });
}

function sendToolsList(req: JsonRpcReq): void {
  const rootDesc = 'Scan root (default: CLAUDE_PROJECT_DIR or server working directory).';
  send({
    jsonrpc: '2.0',
    id: req.id ?? null,
    result: {
      tools: [
        { name: 'unshit_scan', description: 'Read-only codebase scan for dead code, clones, CSS !important, i18n leaks, and slop.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: rootDesc }, root: { type: 'string', description: rootDesc } } } },
        { name: 'unshit_score', description: 'Compute 0-100 codebase health score.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: rootDesc }, root: { type: 'string', description: rootDesc } } } },
        {
          name: 'unshit_guard',
          description: 'Verify current codebase against unshit.baseline.json (or git-changed files/lines with changed: true).',
          inputSchema: {
            type: 'object',
            properties: {
              path: { type: 'string', description: `${rootDesc} (alias for root).` },
              root: { type: 'string', description: rootDesc },
              changed: { type: 'boolean', description: 'Scope guard to git-changed files only.' },
              baseRef: { type: 'string', description: 'Git base ref for changed comparison (default: HEAD).' },
              lines: { type: 'boolean', description: 'Scope guard to changed line ranges only (requires changed: true).' },
            },
          },
        },
        {
          name: 'unshit_check_patch',
          description: 'Read-only check: the unshit findings a proposed patch (unified diff or { path, content }) would introduce versus current file content; writes nothing to disk.',
          inputSchema: {
            type: 'object',
            properties: {
              root: { type: 'string', description: rootDesc },
              path: { type: 'string', description: 'File the proposed edit concerns (root-relative path; diff mode defaults to the diff +++ path).' },
              diff: { type: 'string', description: 'Unified diff to apply to current file content.' },
              content: { type: 'string', description: 'Proposed full file content (alternative to diff).' },
            },
          },
        },
        {
          name: 'unshit_explain_architecture',
          description: 'Read-only layer map (config layers/structure, project shape and structure verdict); with a path, the file\'s layer, allowed imports, importers and architecture findings.',
          inputSchema: {
            type: 'object',
            properties: {
              root: { type: 'string', description: rootDesc },
              path: { type: 'string', description: 'Optional root-relative file to explain.' },
            },
            required: ['root'],
          },
        },
        {
          name: 'unshit_fix_preview',
          description: 'Read-only dry run: unified diffs of the deterministic safe fixes that would be applied to a file, without writing anything to disk.',
          inputSchema: {
            type: 'object',
            properties: {
              root: { type: 'string', description: rootDesc },
              path: { type: 'string', description: 'Root-relative file to preview fixes for.' },
              ruleId: { type: 'string', description: 'Optional rule id to restrict the preview.' },
            },
            required: ['root', 'path'],
          },
        },
      ],
    },
  });
}

async function toolPayload(req: JsonRpcReq, rootDir: string): Promise<unknown> {
  const name = String(req.params?.name ?? '');
  const args = (req.params?.arguments ?? {}) as {
    path?: string;
    ruleId?: string;
    changed?: boolean;
    baseRef?: string;
    lines?: boolean;
  };
  const config = await loadConfig(rootDir);

  if (name === 'unshit_guard') {
    const changed = args.changed === true;
    const lines = args.lines === true;
    const baseRef = typeof args.baseRef === 'string' && args.baseRef.trim() ? args.baseRef.trim() : 'HEAD';
    let changedFiles: Set<string> | undefined;
    let changedLineRanges: Map<string, LineRange[]> | undefined;
    if (changed) {
      try {
        changedFiles = await getChangedFiles(rootDir, baseRef);
        if (lines) changedLineRanges = await getChangedLineRanges(rootDir, baseRef);
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    }
    const baseline = await loadBaseline(rootDir);
    if (!baseline && !changed) {
      return { error: 'Missing unshit.baseline.json. Run unshit pin first.' };
    }
    const scan = await runScan(rootDir, config, [], { noCache: true, onlyFiles: changedFiles });
    return evaluateGuard(scan, baseline, changedFiles, changedLineRanges);
  }

  const scan = await runScan(rootDir, config, [], { noCache: true });
  const score = computeScore(scan.files, scan.findings);
  if (name === 'unshit_score') return score;
  if (name === 'unshit_explain_architecture') return explainArchitecture(scan, args.path);
  if (name === 'unshit_fix_preview') return previewFixes(scan, args.path ?? '', args.ruleId);
  return { score, findings: scan.findings.slice(0, 100), totalFindings: scan.findings.length };
}

function sendToolError(req: JsonRpcReq, err: unknown): void {
  send({
    jsonrpc: '2.0',
    id: req.id ?? null,
    result: { content: [{ type: 'text', text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) }], isError: true },
  });
}

async function handleRequest(req: JsonRpcReq): Promise<void> {
  const isNotification = req.id === undefined;

  if (req.method === 'ping') {
    if (!isNotification) send({ jsonrpc: '2.0', id: req.id ?? null, result: {} });
    return;
  }
  if (req.method.startsWith('notifications/')) return;
  if (!KNOWN_METHODS.has(req.method)) {
    if (!isNotification) send({ jsonrpc: '2.0', id: req.id ?? null, error: { code: -32601, message: `Method not found: ${req.method}` } });
    return;
  }
  if (req.method === 'initialize') return sendInitialize(req);
  if (req.method === 'tools/list') return sendToolsList(req);
  if (req.method !== 'tools/call') return;

  const name = String(req.params?.name ?? '');
  if (!KNOWN_TOOLS.has(name)) {
    if (!isNotification) send({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: { content: [{ type: 'text', text: JSON.stringify({ error: `Unknown tool: ${name}` }) }], isError: true },
    });
    return;
  }

  try {
    if (name === 'unshit_check_patch') {
      await sendCheckPatchResult(req);
      return;
    }

    const args = (req.params?.arguments ?? {}) as { path?: string; root?: string };
    const isRootPathTool = name === 'unshit_scan' || name === 'unshit_score' || name === 'unshit_guard';
    const rootArg = typeof args.root === 'string'
      ? args.root
      : (isRootPathTool && typeof args.path === 'string' ? args.path : undefined);
    const rootDir = resolveRoot(rootArg);

    const payload = await toolPayload(req, rootDir);
    if (isNotification) return;
    send({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] },
    });
  } catch (err) {
    if (isNotification) return;
    sendToolError(req, err);
  }
}

/** Routes tools/call to unshit_check_patch with its { path, diff, content } arguments. */
async function sendCheckPatchResult(req: JsonRpcReq): Promise<void> {
  const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
  const rootDir = resolveRoot(typeof args.root === 'string' ? args.root : undefined);
  const output = await checkPatch(rootDir, {
    path: typeof args.path === 'string' ? args.path : undefined,
    diff: typeof args.diff === 'string' ? args.diff : undefined,
    content: typeof args.content === 'string' ? args.content : undefined,
  });
  send({
    jsonrpc: '2.0',
    id: req.id ?? null,
    result: { content: [{ type: 'text', text: JSON.stringify(output, null, 2) }] },
  });
}

/**
 * Minimal stdio MCP server exposing read-only `unshit_scan`, `unshit_score`, `unshit_guard`,
 * `unshit_check_patch`, `unshit_explain_architecture` and `unshit_fix_preview`.
 */
export async function runMcpServer(): Promise<number> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  for await (const line of rl) {
    if (!line.trim()) continue;
    let req: JsonRpcReq;
    try {
      req = JSON.parse(line) as JsonRpcReq;
    } catch {
      continue;
    }
    if (!req || typeof req.method !== 'string') continue;
    try {
      await handleRequest(req);
    } catch (err) {
      const isNotification = req.id === undefined;
      if (!isNotification) sendToolError(req, err);
    }
  }

  return 0;
}
