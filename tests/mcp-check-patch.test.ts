import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Finding } from '../src/contracts.js';

const BIN = resolve(import.meta.dirname, '../../bin/unshit.js');

interface RpcResponse {
  id: number | string;
  result?: {
    content?: Array<{ type: string; text: string }>;
    serverInfo?: { name?: string; version?: string };
    tools?: Array<{ name: string }>;
  };
}

/** Minimal MCP stdio client: sends JSON-RPC lines to the spawned server, resolves responses by id. */
class McpClient {
  private proc: ChildProcessWithoutNullStreams;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<number | string, (value: RpcResponse) => void>();

  constructor(bin: string) {
    this.proc = spawn(process.execPath, [bin, 'mcp'], { stdio: 'pipe' });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => this.onStdout(chunk));
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg: RpcResponse;
      try {
        msg = JSON.parse(line) as RpcResponse;
      } catch {
        continue;
      }
      const waiter = this.pending.get(msg.id);
      if (waiter) {
        this.pending.delete(msg.id);
        waiter(msg);
      }
    }
  }

  call(method: string, params?: Record<string, unknown>): Promise<RpcResponse> {
    const id = this.nextId++;
    return new Promise((resolvePromise) => {
      this.pending.set(id, resolvePromise);
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} })}\n`);
    });
  }

  close(): void {
    this.proc.stdin.end();
    this.proc.kill();
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error(`MCP call timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolvePromise(value);
      },
      (error) => {
        clearTimeout(timer);
        rejectPromise(error);
      },
    );
  });
}

async function withMcp<T>(fn: (client: McpClient) => Promise<T>): Promise<T> {
  const client = new McpClient(BIN);
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}

async function callTool(
  client: McpClient,
  name: string,
  args: Record<string, unknown>,
): Promise<{ path?: string; verdict?: string; introduced: Finding[]; error?: string }> {
  const res = await withTimeout(client.call('tools/call', { name, arguments: args }), 20000);
  const text = res.result?.content?.[0]?.text ?? '{}';
  const parsed = JSON.parse(text) as { path?: string; verdict?: string; introduced?: Finding[]; error?: string };
  return { path: parsed.path, verdict: parsed.verdict, introduced: parsed.introduced ?? [], error: parsed.error };
}

function toolNames(list: RpcResponse): string[] {
  return (list.result?.tools ?? []).map((tool) => tool.name);
}

async function withTempRepo(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'unshit-check-patch-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), content, 'utf8');
    }
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('MCP protocol: initialize and tools/list expose unshit_check_patch', async () => {
  await withMcp(async (client) => {
    const init = await withTimeout(client.call('initialize'), 10000);
    assert.equal(init.result?.serverInfo?.name, 'unshit');
    const names = toolNames(await withTimeout(client.call('tools/list'), 10000));
    assert.ok(names.includes('unshit_scan'));
    assert.ok(names.includes('unshit_check_patch'));
  });
});

test('unshit_check_patch: a clean { path, content } edit reports pass with no introduced findings', async () => {
  const content = 'export function add(a: number, b: number): number {\n  return a + b;\n}\n';
  await withTempRepo({ 'src/app.ts': content }, async (dir) => {
    await withMcp(async (client) => {
      const output = await callTool(client, 'unshit_check_patch', { root: dir, path: 'src/app.ts', content });
      assert.equal(output.verdict, 'pass');
      assert.equal(output.path, 'src/app.ts');
      assert.deepEqual(output.introduced, []);
    });
  });
});

test('unshit_check_patch: a { path, content } edit adding `any` + raw setTimeout reports fail with severity', async () => {
  const before = 'export const ready = true;\n';
  const after = `${before}export const run = (x: any): void => { setTimeout(() => x(), 1000); };\n`;
  await withTempRepo({ 'src/timer.ts': before }, async (dir) => {
    await withMcp(async (client) => {
      const output = await callTool(client, 'unshit_check_patch', { root: dir, path: 'src/timer.ts', content: after });
      assert.equal(output.verdict, 'fail');
      const rules = new Set((output.introduced ?? []).map((finding) => finding.ruleId));
      assert.ok(rules.has('ts/no-explicit-any'), `expected ts/no-explicit-any in ${JSON.stringify(rules)}`);
      assert.ok(rules.has('slop/magic-timer'), `expected slop/magic-timer in ${JSON.stringify(rules)}`);
      for (const finding of output.introduced ?? []) {
        assert.equal(typeof finding.severity, 'string');
        assert.ok(['error', 'warn', 'info'].includes(finding.severity));
      }
    });
  });
});

test('unshit_check_patch: a unified diff is applied and introducing diff reports fail', async () => {
  const diff = [
    '--- a/src/diffed.ts',
    '+++ b/src/diffed.ts',
    '@@ -1,1 +1,2 @@',
    ' export const a = 1;',
    '+export const b: any = 2;',
    '',
  ].join('\n');
  await withTempRepo({ 'src/diffed.ts': 'export const a = 1;\n' }, async (dir) => {
    await withMcp(async (client) => {
      const output = await callTool(client, 'unshit_check_patch', { root: dir, diff });
      assert.equal(output.verdict, 'fail');
      assert.ok((output.introduced ?? []).some((finding) => finding.ruleId === 'ts/no-explicit-any'));
    });
  });
});

test('unshit_check_patch: a unified diff that changes nothing reports pass', async () => {
  const diff = [
    '--- a/src/same.ts',
    '+++ b/src/same.ts',
    '@@ -1,1 +1,2 @@',
    ' export const a = 1;',
    '+// a harmless comment',
    '',
  ].join('\n');
  await withTempRepo({ 'src/same.ts': 'export const a = 1;\n' }, async (dir) => {
    await withMcp(async (client) => {
      const output = await callTool(client, 'unshit_check_patch', { root: dir, diff });
      assert.equal(output.verdict, 'pass');
      assert.equal(output.introduced.length, 0);
    });
  });
});

test('unshit_check_patch: malformed input returns an error payload', async () => {
  await withTempRepo({ 'src/app.ts': 'export const a = 1;\n' }, async (dir) => {
    await withMcp(async (client) => {
      const noInput = await callTool(client, 'unshit_check_patch', { root: dir });
      assert.ok(typeof noInput.error === 'string' && noInput.error.length > 0);
      const badDiff = await callTool(client, 'unshit_check_patch', { root: dir, diff: 'not a diff' });
      assert.ok(typeof badDiff.error === 'string' && badDiff.error.length > 0);
    });
  });
});

test('unshit_check_patch: rejects traversal, absolute-outside, and symlink-escape paths', async () => {
  await withTempRepo({ 'src/app.ts': 'export const a = 1;\n' }, async (dir) => {
    symlinkSync('/etc', join(dir, 'escape'));
    symlinkSync('/etc/hosts', join(dir, 'src', 'link.ts'));
    await withMcp(async (client) => {
      const traversal = await callTool(client, 'unshit_check_patch', { root: dir, path: '../etc/passwd', content: 'x' });
      assert.match(traversal.error as string, /\.\.\/etc\/passwd/);
      const absoluteOutside = await callTool(client, 'unshit_check_patch', { root: dir, path: '/etc/passwd', content: 'x' });
      assert.match(absoluteOutside.error as string, /\/etc\/passwd/);
      const symlinkEscape = await callTool(client, 'unshit_check_patch', { root: dir, path: 'escape/secret.ts', content: 'x' });
      assert.match(symlinkEscape.error as string, /escape\/secret\.ts/);
      const symlinkFile = await callTool(client, 'unshit_check_patch', { root: dir, path: 'src/link.ts', content: 'x' });
      assert.match(symlinkFile.error as string, /src\/link\.ts/);
    });
  });
});

test('unshit_check_patch: rejects dangling symlinks', async () => {
  await withTempRepo({ 'src/app.ts': 'export const a = 1;\n' }, async (dir) => {
    symlinkSync('/no/such/target', join(dir, 'dangling'));
    await withMcp(async (client) => {
      const out = await callTool(client, 'unshit_check_patch', { root: dir, path: 'dangling/file.ts', content: 'x' });
      assert.match(out.error as string, /dangling\/file\.ts/);
    });
  });
});

test('unshit_check_patch: accepts absolute paths inside root and new files', async () => {
  await withTempRepo({ 'src/app.ts': 'export const a = 1;\n' }, async (dir) => {
    await withMcp(async (client) => {
      const absoluteInside = await callTool(client, 'unshit_check_patch', { root: dir, path: join(dir, 'src', 'app.ts'), content: 'export const a = 2;\n' });
      assert.equal(absoluteInside.path, 'src/app.ts');
      assert.equal(typeof absoluteInside.error, 'undefined');
      const newFile = await callTool(client, 'unshit_check_patch', { root: dir, path: 'src/brand-new.ts', content: 'export const n = 1;\n' });
      assert.equal(newFile.path, 'src/brand-new.ts');
      assert.equal(typeof newFile.error, 'undefined');
    });
  });
});

test('unshit_check_patch: rejects traversal in diff mode too', async () => {
  await withTempRepo({ 'src/app.ts': 'export const a = 1;\n' }, async (dir) => {
    await withMcp(async (client) => {
      const diff = ['--- a/../outside.ts', '+++ b/../outside.ts', '@@ -1,1 +1,2 @@', ' export const a = 1;', '+export const b = 2;', ''].join('\n');
      const out = await callTool(client, 'unshit_check_patch', { root: dir, diff });
      assert.match(out.error as string, /outside\.ts/);
    });
  });
});

test('unshit_check_patch: rejects symlink-escape paths in diff mode too', async () => {
  await withTempRepo({ 'src/app.ts': 'export const a = 1;\n' }, async (dir) => {
    symlinkSync('/etc', join(dir, 'escape'));
    await withMcp(async (client) => {
      const diff = ['--- a/escape/secret.ts', '+++ b/escape/secret.ts', '@@ -1,1 +1,2 @@', ' export const a = 1;', '+export const b = 2;', ''].join('\n');
      const out = await callTool(client, 'unshit_check_patch', { root: dir, diff });
      assert.match(out.error as string, /escape\/secret\.ts/);
    });
  });
});
