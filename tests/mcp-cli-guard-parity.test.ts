import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const BIN = join(process.cwd(), 'bin', 'unshit.js');

interface McpReply {
  id?: number | null;
  result?: { content?: Array<{ text: string }>; isError?: boolean };
  error?: { code: number; message: string };
}

async function git(dir: string, ...args: string[]): Promise<void> {
  await execFileAsync('git', args, { cwd: dir });
}

async function withRepo(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-parity-'));
  try {
    await git(dir, 'init', '-q');
    await git(dir, 'config', 'user.email', 'test@example.com');
    await git(dir, 'config', 'user.name', 'Test');
    await writeFile(join(dir, 'app.ts'), 'export function safe(a: number): number {\n  return a + 1;\n}\n', 'utf8');
    await git(dir, 'add', 'app.ts');
    await git(dir, 'commit', '-q', '-m', 'init');
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface CliRun {
  code: number;
  out: string;
  err: string;
}

async function cli(dir: string, ...args: string[]): Promise<CliRun> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [BIN, 'guard', dir, ...args]);
    return { code: 0, out: stdout, err: stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? -1, out: e.stdout ?? '', err: e.stderr ?? '' };
  }
}

function mcp(requests: Array<Record<string, unknown> | string>): Promise<McpReply[]> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = execFile(process.execPath, [BIN, 'mcp'], (err, stdout, stderr) => {
      if (err) return rejectPromise(new Error(`server exited: ${stderr || err.message}`));
      resolvePromise(stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as McpReply));
    });
    child.stdin?.end(requests.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
  });
}

const guardCall = (id: number, args: Record<string, unknown>) =>
  ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'unshit_guard', arguments: args } });

async function mcpGuard(dir: string, args: Record<string, unknown>): Promise<{ isError: boolean; payload: Record<string, unknown> & { passed?: boolean; newFindings?: Array<{ ruleId: string; file: string; span: { line: number } }> } }> {
  const [reply] = await mcp([guardCall(1, { root: dir, ...args })]);
  const text = reply?.result?.content?.[0]?.text ?? '{}';
  return { isError: reply?.result?.isError === true, payload: JSON.parse(text) };
}

function cliNew(run: CliRun): string[] {
  return [...run.err.matchAll(/NEW \[([^\]]+)\] (\S+):(\d+)/g)].map((m) => `${m[1]}|${m[2]}|${m[3]}`).sort();
}

function mcpNew(payload: { newFindings?: Array<{ ruleId: string; file: string; span: { line: number } }> }): string[] {
  return (payload.newFindings ?? []).map((f) => `${f.ruleId}|${f.file}|${f.span.line}`).sort();
}

const RISKY = 'export function safe(a: number): number {\n  return a + 1;\n}\n\nexport function risky(x: any) { return x; }\n';

test('CLI and MCP give the same decision and findings for a clean change, a new finding, and a line scope', async () => {
  await withRepo(async (dir) => {
    const clean = await cli(dir, '--changed');
    const cleanMcp = await mcpGuard(dir, { changed: true });
    assert.equal(clean.code, 0);
    assert.equal(cleanMcp.payload.passed, true);

    await writeFile(join(dir, 'app.ts'), RISKY, 'utf8');
    for (const lines of [false, true]) {
      const c = await cli(dir, '--changed', ...(lines ? ['--lines'] : []));
      const m = await mcpGuard(dir, { changed: true, ...(lines ? { lines: true } : {}) });
      assert.equal(c.code, 1, `cli lines=${lines}`);
      assert.equal(m.payload.passed, false, `mcp lines=${lines}`);
      assert.ok(cliNew(c).length > 0);
      assert.deepEqual(cliNew(c), mcpNew(m.payload), `findings lines=${lines}`);
    }

    // An edit away from the existing finding: file scope still fails, line scope passes, on both.
    await git(dir, 'add', 'app.ts');
    await git(dir, 'commit', '-q', '-m', 'risky');
    await writeFile(join(dir, 'app.ts'), RISKY.replace('a + 1', 'a + 2'), 'utf8');
    const fileScope = await cli(dir, '--changed');
    const fileScopeMcp = await mcpGuard(dir, { changed: true });
    assert.equal(fileScope.code, 1);
    assert.deepEqual(cliNew(fileScope), mcpNew(fileScopeMcp.payload));
    const lineScope = await cli(dir, '--changed', '--lines');
    const lineScopeMcp = await mcpGuard(dir, { changed: true, lines: true });
    assert.equal(lineScope.code, 0);
    assert.equal(lineScopeMcp.payload.passed, true);
  });
});

test('a base ref that does not exist fails on both: CLI exit 3, MCP isError, never a pass', async () => {
  await withRepo(async (dir) => {
    const c = await cli(dir, '--changed', '--base', 'no-such-ref');
    const m = await mcpGuard(dir, { changed: true, baseRef: 'no-such-ref' });
    assert.equal(c.code, 3);
    assert.equal(m.isError, true);
    assert.equal(m.payload.passed, undefined);
    assert.match(String(m.payload.error), /no-such-ref/);
  });
});

test('a corrupt or missing baseline is an error on both and the MCP server keeps answering', async () => {
  await withRepo(async (dir) => {
    const missingCli = await cli(dir);
    const missingMcp = await mcpGuard(dir, {});
    assert.equal(missingCli.code, 2);
    assert.equal(missingMcp.isError, true);

    await writeFile(join(dir, 'unshit.baseline.json'), '{not json', 'utf8');
    const corruptCli = await cli(dir);
    assert.equal(corruptCli.code, 2);
    assert.match(corruptCli.err, /Corrupt/);
    const replies = await mcp([
      guardCall(1, { root: dir }),
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    ]);
    assert.equal(replies.length, 2, 'server answered the request after the failing one');
    assert.equal(replies[0]!.result?.isError, true);
    assert.match(replies[0]!.result?.content?.[0]?.text ?? '', /Corrupt/);
    assert.ok(replies[1]!.result);
  });
});

test('unknown or mistyped MCP arguments are rejected instead of ignored', async () => {
  await withRepo(async (dir) => {
    await writeFile(join(dir, 'app.ts'), RISKY, 'utf8');
    const wrongName = await mcpGuard(dir, { changed: true, base: 'HEAD' });
    assert.equal(wrongName.isError, true);
    assert.equal(wrongName.payload.passed, undefined);
    assert.match(String(wrongName.payload.error), /`base`/);
    assert.match(String(wrongName.payload.error), /baseRef/);

    const wrongType = await mcpGuard(dir, { changed: 'true' });
    assert.equal(wrongType.isError, true);
    assert.match(String(wrongType.payload.error), /changed/);

    const linesAlone = await mcpGuard(dir, { lines: true });
    assert.equal(linesAlone.isError, true);
    assert.equal((await cli(dir, '--lines')).code, 2);

    const scan = await mcp([{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'unshit_scan', arguments: { pathh: dir } } }]);
    assert.equal(scan[0]!.result?.isError, true);
  });
});

test('an unknown tool, an unknown method and invalid JSON each get a reply and leave the server running', async () => {
  const replies = await mcp([
    'this is not json',
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'unshit_nope', arguments: {} } },
    { jsonrpc: '2.0', id: 2, method: 'resources/list', params: {} },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
  ]);
  assert.equal(replies.length, 4);
  assert.equal(replies[0]!.error?.code, -32700);
  assert.equal(replies[1]!.result?.isError, true);
  assert.equal(replies[2]!.error?.code, -32601);
  assert.ok(replies[3]!.result);
});

test('a new unused file fails guard --changed on both, and --fast opts out of cross-file rules', async () => {
  await withRepo(async (dir) => {
    await writeFile(join(dir, 'orphan.ts'), 'export const orphan = 1;\n', 'utf8');
    for (const lines of [false, true]) {
      const c = await cli(dir, '--changed', ...(lines ? ['--lines'] : []));
      const m = await mcpGuard(dir, { changed: true, ...(lines ? { lines: true } : {}) });
      assert.equal(c.code, 1, `cli lines=${lines}`);
      assert.equal(m.payload.passed, false, `mcp lines=${lines}`);
      assert.deepEqual(cliNew(c), mcpNew(m.payload));
      assert.ok(cliNew(c).some((x) => x.startsWith('ts/unused-file|orphan.ts')));
    }
    const fastCli = await cli(dir, '--changed', '--fast');
    const fastMcp = await mcpGuard(dir, { changed: true, fast: true });
    assert.equal(fastCli.code, 0);
    assert.equal(fastMcp.payload.passed, true);
    assert.match(fastCli.out, /fast: cross-file rules skipped/);
    assert.equal((await cli(dir, '--fast')).code, 2);
    assert.equal((await mcpGuard(dir, { fast: true })).isError, true);
  });
});

test('an edit that was staged and then undone, or committed and then reverted, is not a change', async () => {
  await withRepo(async (dir) => {
    const original = await import('node:fs/promises').then((fs) => fs.readFile(join(dir, 'app.ts'), 'utf8'));
    await writeFile(join(dir, 'app.ts'), RISKY, 'utf8');
    await git(dir, 'add', 'app.ts');
    await writeFile(join(dir, 'app.ts'), original, 'utf8');
    assert.equal((await cli(dir, '--changed')).code, 0, 'staged then undone');

    await git(dir, 'checkout', '-q', '-b', 'topic');
    await writeFile(join(dir, 'app.ts'), RISKY, 'utf8');
    await git(dir, 'commit', '-q', '-am', 'risky');
    await writeFile(join(dir, 'app.ts'), original, 'utf8');
    await git(dir, 'commit', '-q', '-am', 'revert');
    const base = await execFileAsync('git', ['rev-parse', 'HEAD~2'], { cwd: dir }).then((r) => r.stdout.trim());
    assert.equal((await cli(dir, '--changed', '--base', base)).code, 0, 'committed then reverted');
    assert.equal((await mcpGuard(dir, { changed: true, baseRef: base })).payload.passed, true);
  });
});
