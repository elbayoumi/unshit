import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function callMcp(requests: Record<string, unknown>[]): Promise<Array<Record<string, unknown>>> {
  const binPath = join(process.cwd(), 'bin', 'unshit.js');
  const input = requests.map((r) => JSON.stringify(r)).join('\n') + '\n';
  return new Promise((resolvePromise, rejectPromise) => {
    const child = execFile(process.execPath, [binPath, 'mcp'], { cwd: process.cwd() }, (err, stdout, stderr) => {
      if (err) {
        rejectPromise(new Error(stderr || err.message));
        return;
      }
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      resolvePromise(lines.map((line) => JSON.parse(line) as Record<string, unknown>));
    });
    child.stdin?.end(input);
  });
}

test('MCP tools/list advertises changed, baseRef, and lines on unshit_guard', async () => {
  const responses = await callMcp([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ]);
  const listRes = responses.find((r) => r.id === 2) as {
    result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> };
  };
  const guardTool = listRes.result.tools.find((t) => t.name === 'unshit_guard');
  assert.ok(guardTool);
  assert.ok('changed' in guardTool.inputSchema.properties);
  assert.ok('baseRef' in guardTool.inputSchema.properties);
  assert.ok('lines' in guardTool.inputSchema.properties);
});

test('MCP unshit_guard supports changed, baseRef, and lines options without baseline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-mcp-guard-'));
  try {
    await execFileAsync('git', ['init'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });

    await writeFile(
      join(dir, 'app.ts'),
      'export function safe(a: number): number {\n  return a + 1;\n}\n',
      'utf8',
    );
    await execFileAsync('git', ['add', 'app.ts'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });

    // Introduce an `any` on line 5 in the working tree
    await writeFile(
      join(dir, 'app.ts'),
      'export function safe(a: number): number {\n  return a + 1;\n}\n\nexport function risky(x: any) { return x; }\n',
      'utf8',
    );

    const responses = await callMcp([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'unshit_guard',
          arguments: { root: dir, changed: true, baseRef: 'HEAD', lines: true },
        },
      },
    ]);

    const res = responses[0] as { result: { content: Array<{ text: string }> } };
    const payload = JSON.parse(res.result.content[0]!.text) as {
      passed: boolean;
      newFindings: Array<{ ruleId: string; span: { line: number } }>;
    };
    assert.equal(payload.passed, false);
    assert.ok(payload.newFindings.some((f) => f.ruleId === 'ts/no-explicit-any' && f.span.line === 5));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
