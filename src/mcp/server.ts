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

const ROOT_DESC = 'Scan root (default: CLAUDE_PROJECT_DIR or server working directory).';

interface ToolDef {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, { type: string; description?: string }>; required?: string[] };
}

const TOOLS: ToolDef[] = [
  { name: 'unshit_scan', description: 'Read-only codebase scan for dead code, clones, CSS !important, i18n leaks, and slop.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: ROOT_DESC }, root: { type: 'string', description: ROOT_DESC } } } },
  { name: 'unshit_score', description: 'Compute 0-100 codebase health score.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: ROOT_DESC }, root: { type: 'string', description: ROOT_DESC } } } },
  {
    name: 'unshit_guard',
    description: 'Verify current codebase against unshit.baseline.json (or git-changed files/lines with changed: true).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: ROOT_DESC },
        root: { type: 'string', description: 'Scan root (alias for path).' },
        changed: { type: 'boolean', description: 'Scope guard to git-changed files only.' },
        baseRef: { type: 'string', description: 'Git base ref for changed comparison (default: HEAD).' },
        lines: { type: 'boolean', description: 'Scope guard to changed line ranges only (requires changed: true).' },
        fast: { type: 'boolean', description: 'Scan only the changed files and skip cross-file rules such as unused files and exports (requires changed: true).' },
      },
    },
  },
  {
    name: 'unshit_check_patch',
    description: 'Read-only check: the unshit findings a proposed patch (unified diff or { path, content }) would introduce versus current file content; writes nothing to disk.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: ROOT_DESC },
        path: { type: 'string', description: 'File the proposed edit concerns (diff mode: defaults to the diff +++ path).' },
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
        root: { type: 'string', description: ROOT_DESC },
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
        root: { type: 'string', description: ROOT_DESC },
        path: { type: 'string', description: 'Root-relative file to preview fixes for.' },
        ruleId: { type: 'string', description: 'Optional rule id to restrict the preview.' },
      },
      required: ['root', 'path'],
    },
  },
];
const TOOL_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

function sendToolsList(req: JsonRpcReq): void {
  send({ jsonrpc: '2.0', id: req.id ?? null, result: { tools: TOOLS } });
}

async function toolPayload(req: JsonRpcReq, rootDir: string): Promise<unknown> {
  const name = String(req.params?.name ?? '');
  const args = (req.params?.arguments ?? {}) as {
    path?: string;
    ruleId?: string;
    changed?: boolean;
    baseRef?: string;
    lines?: boolean;
    fast?: boolean;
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
    const scan = await runScan(rootDir, config, [], { noCache: true, onlyFiles: args.fast === true ? changedFiles : undefined });
    return evaluateGuard(scan, baseline, changedFiles, changedLineRanges);
  }

  const scan = await runScan(rootDir, config, [], { noCache: true });
  const score = computeScore(scan.files, scan.findings);
  if (name === 'unshit_score') return score;
  if (name === 'unshit_explain_architecture') return explainArchitecture(scan, args.path);
  if (name === 'unshit_fix_preview') return previewFixes(scan, args.path ?? '', args.ruleId);
  return { score, findings: scan.findings.slice(0, 100), totalFindings: scan.findings.length };
}

const ERROR_CODES = { parse: -32700, method: -32601, internal: -32603 } as const;

function sendError(id: JsonRpcReq['id'], code: number, message: string): void {
  send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
}

function toolReply(req: JsonRpcReq, payload: unknown, isError = false): void {
  send({
    jsonrpc: '2.0',
    id: req.id ?? null,
    result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], ...(isError ? { isError: true } : {}) },
  });
}

function toolError(req: JsonRpcReq, message: string): void {
  toolReply(req, { error: message }, true);
}

/** Why the arguments do not fit the tool's schema, or null when they do. */
function argumentProblem(tool: ToolDef, args: unknown): string | null {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object';
  const record = args as Record<string, unknown>;
  const known = tool.inputSchema.properties;
  const unknown = Object.keys(record).filter((key) => !(key in known));
  if (unknown.length > 0) {
    return `Unknown argument${unknown.length > 1 ? 's' : ''} ${unknown.map((key) => `\`${key}\``).join(', ')} for ${tool.name}. Accepted: ${Object.keys(known).join(', ')}.`;
  }
  for (const key of tool.inputSchema.required ?? []) {
    if (record[key] === undefined) return `Missing required argument \`${key}\` for ${tool.name}.`;
  }
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined && typeof value !== known[key]!.type) {
      return `Argument \`${key}\` of ${tool.name} must be a ${known[key]!.type}.`;
    }
  }
  if (tool.name === 'unshit_guard' && record.changed !== true) {
    for (const key of ['lines', 'fast']) {
      if (record[key] === true) return `Argument \`${key}\` of unshit_guard requires \`changed: true\`.`;
    }
  }
  return null;
}

function isErrorPayload(payload: unknown): boolean {
  return typeof payload === 'object' && payload !== null && typeof (payload as { error?: unknown }).error === 'string';
}

async function handleToolCall(req: JsonRpcReq): Promise<void> {
  const name = String(req.params?.name ?? '');
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) return toolError(req, `Unknown tool: ${name}. Available: ${TOOLS.map((t) => t.name).join(', ')}.`);
  const rawArgs = req.params?.arguments ?? {};
  const problem = argumentProblem(tool, rawArgs);
  if (problem) return toolError(req, problem);
  const args = rawArgs as { path?: string; root?: string };
  const isRootPathTool = name === 'unshit_scan' || name === 'unshit_score' || name === 'unshit_guard';
  const rootDir = resolveRoot(typeof args.root === 'string' ? args.root : (isRootPathTool ? args.path : undefined));
  const payload = name === 'unshit_check_patch'
    ? await checkPatch(rootDir, {
      path: typeof args.path === 'string' ? args.path : undefined,
      diff: typeof (rawArgs as { diff?: unknown }).diff === 'string' ? (rawArgs as { diff: string }).diff : undefined,
      content: typeof (rawArgs as { content?: unknown }).content === 'string' ? (rawArgs as { content: string }).content : undefined,
    })
    : await toolPayload(req, rootDir);
  if (req.id !== undefined) toolReply(req, payload, isErrorPayload(payload));
}

async function handleRequest(req: JsonRpcReq): Promise<void> {
  // Notifications carry no id and get no reply.
  if (req.id === undefined || req.method.startsWith('notifications/')) return;
  if (req.method === 'ping') return send({ jsonrpc: '2.0', id: req.id, result: {} });
  if (req.method === 'initialize') return sendInitialize(req);
  if (req.method === 'tools/list') return sendToolsList(req);
  if (req.method === 'tools/call') return handleToolCall(req);
  sendError(req.id, ERROR_CODES.method, `Method not found: ${req.method}`);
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
      sendError(null, ERROR_CODES.parse, 'Parse error: request is not valid JSON.');
      continue;
    }
    if (!req || typeof req.method !== 'string') continue;
    try {
      await handleRequest(req);
    } catch (err) {
      if (req.id === undefined) continue;
      const message = err instanceof Error ? err.message : String(err);
      if (req.method === 'tools/call') toolError(req, message);
      else sendError(req.id, ERROR_CODES.internal, message);
    }
  }

  return 0;
}
