import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

const BIN = resolve(import.meta.dirname, '../../bin/unshit.js');

const SIX_TOOLS = [
  'unshit_scan',
  'unshit_score',
  'unshit_guard',
  'unshit_check_patch',
  'unshit_explain_architecture',
  'unshit_fix_preview',
];

class McpClient {
  private proc: ChildProcessWithoutNullStreams;
  private buffer = '';
  private pending = new Map<number, (msg: any) => void>();
  private nextId = 1;

  constructor(env: Record<string, string> = {}) {
    this.proc = spawn(process.execPath, [BIN, 'mcp'], {
      stdio: 'pipe',
      env: { ...process.env, ...env },
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg && msg.id !== undefined && this.pending.has(msg.id)) {
          const resolve = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          resolve(msg);
        }
      }
    });
  }

  call(method: string, params: Record<string, unknown> = {}, timeoutMs = 10000, id?: number): Promise<any> {
    const reqId = id ?? this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        this.kill();
        rejectPromise(new Error(`MCP call timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(reqId, (msg) => {
        clearTimeout(timer);
        resolvePromise(msg);
      });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params }) + '\n');
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  kill(): void {
    try {
      this.proc.stdin.end();
    } catch {
      // ignore
    }
    try {
      this.proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }

  close(): void {
    this.kill();
  }
}

async function withClient<T>(env: Record<string, string>, fn: (client: McpClient) => Promise<T>): Promise<T> {
  const client = new McpClient(env);
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}

function tempProject(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'unshit-mcp-stdio-'));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), content, 'utf8');
  }
  return dir;
}

test('initialize over stdio', { timeout: 20000 }, async () => {
  await withClient({}, async (client) => {
    const res = await client.call('initialize', {});
    assert.equal(res.result.serverInfo.name, 'unshit');
  });
});

test('ping returns the same id with result {}', { timeout: 20000 }, async () => {
  await withClient({}, async (client) => {
    const res = await client.call('ping', {}, 10000, 42);
    assert.equal(res.id, 42);
    assert.deepEqual(res.result, {});
  });
});

test('tools/list returns exactly six tools', { timeout: 20000 }, async () => {
  await withClient({}, async (client) => {
    const res = await client.call('tools/list', {});
    assert.equal(res.result.tools.length, 6);
    assert.deepEqual(new Set(res.result.tools.map((t: any) => t.name)), new Set(SIX_TOOLS));
  });
});

test('no reply to a notification', { timeout: 20000 }, async () => {
  await withClient({}, async (client) => {
    client.notify('notifications/initialized', {});
    const res = await client.call('ping', {}, 10000, 7);
    assert.equal(res.id, 7);
    assert.deepEqual(res.result, {});
  });
});

test('unknown method returns JSON-RPC error -32601', { timeout: 20000 }, async () => {
  await withClient({}, async (client) => {
    const res = await client.call('totally/unknown', {});
    assert.equal(res.error.code, -32601);
  });
});

test('unknown tool returns an error and opens no project', { timeout: 20000 }, async () => {
  const missing = join(tmpdir(), 'unshit-mcp-missing-project-' + Date.now());
  await withClient({ CLAUDE_PROJECT_DIR: missing }, async (client) => {
    const res = await client.call('tools/call', { name: 'nope_tool', arguments: {} });
    assert.ok(res.error || (res.result && res.result.isError === true), JSON.stringify(res));
    const text = res.result?.content?.[0]?.text ?? '{}';
    assert.ok(JSON.parse(text).error, JSON.stringify(res));
    const ping = await client.call('ping', {});
    assert.deepEqual(ping.result, {});
  });
});

test('corrupt unshit.baseline.json returns an error and later ping works', { timeout: 20000 }, async () => {
  const dir = tempProject({ 'src/a.ts': 'export const x: any = 1;\n' });
  writeFileSync(join(dir, 'unshit.baseline.json'), '{bad json', 'utf8');
  try {
    await withClient({ CLAUDE_PROJECT_DIR: dir }, async (client) => {
      const res = await client.call('tools/call', { name: 'unshit_guard', arguments: {} });
      const text = res.result?.content?.[0]?.text ?? '{}';
      const payload = JSON.parse(text);
      assert.ok(typeof payload.error === 'string' && payload.error.length > 0, JSON.stringify(res));
      const ping = await client.call('ping', {});
      assert.deepEqual(ping.result, {});
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLAUDE_PROJECT_DIR is used for missing and relative roots', { timeout: 30000 }, async () => {
  const dir = tempProject({ 'src/a.ts': 'export const x: any = 1;\n' });
  try {
    await withClient({ CLAUDE_PROJECT_DIR: dir }, async (client) => {
      const missing = await client.call('tools/call', { name: 'unshit_scan', arguments: {} });
      const missingPayload = JSON.parse(missing.result.content[0].text);
      assert.ok(missingPayload.findings.some((f: any) => f.file === 'src/a.ts'), JSON.stringify(missingPayload));

      const relative = await client.call('tools/call', { name: 'unshit_scan', arguments: { root: '.' } });
      const relativePayload = JSON.parse(relative.result.content[0].text);
      assert.ok(relativePayload.findings.some((f: any) => f.file === 'src/a.ts'), JSON.stringify(relativePayload));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('explicit absolute root overrides CLAUDE_PROJECT_DIR', { timeout: 30000 }, async () => {
  const envDir = tempProject({ 'src/a.ts': 'export const x: any = 1;\n' });
  const explicitDir = tempProject({ 'src/b.ts': 'export const y: any = 2;\n' });
  try {
    await withClient({ CLAUDE_PROJECT_DIR: envDir }, async (client) => {
      const res = await client.call('tools/call', { name: 'unshit_scan', arguments: { root: explicitDir } });
      const payload = JSON.parse(res.result.content[0].text);
      assert.ok(payload.findings.some((f: any) => f.file === 'src/b.ts'), JSON.stringify(payload));
      assert.ok(!payload.findings.some((f: any) => f.file === 'src/a.ts'), JSON.stringify(payload));
    });
  } finally {
    rmSync(envDir, { recursive: true, force: true });
    rmSync(explicitDir, { recursive: true, force: true });
  }
});

test('unshit_scan and unshit_score write no cache', { timeout: 30000 }, async () => {
  const dir = tempProject({ 'src/a.ts': 'export const x: any = 1;\n' });
  try {
    await withClient({ CLAUDE_PROJECT_DIR: dir }, async (client) => {
      await client.call('tools/call', { name: 'unshit_scan', arguments: {} });
      await client.call('tools/call', { name: 'unshit_score', arguments: {} });
    });
    assert.ok(!existsSync(join(dir, '.unshit')), 'expected no .unshit directory to be written');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
