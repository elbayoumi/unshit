import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '..', '..');
const BUILD = join(ROOT, 'scripts', 'build-plugin.mjs');
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version;

function runBuild(outDir: string): void {
  execFileSync(process.execPath, [BUILD, '--out-dir', outDir], { cwd: ROOT, stdio: 'pipe' });
}

function readZipEntries(buf: Buffer): { name: string; data: Buffer }[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0, 'EOCD not found');
  const count = buf.readUInt16LE(eocd + 8);
  const cdOff = buf.readUInt32LE(eocd + 16);
  const out: { name: string; data: Buffer }[] = [];
  let pos = cdOff;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50);
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    const name = buf.slice(pos + 46, pos + 46 + nameLen).toString('utf8');
    const lp = localOff;
    const lNameLen = buf.readUInt16LE(lp + 26);
    const lExtraLen = buf.readUInt16LE(lp + 28);
    const dataOff = lp + 30 + lNameLen + lExtraLen;
    const compData = buf.slice(dataOff, dataOff + compSize);
    let data: Buffer;
    if (method === 0) data = compData;
    else if (method === 8) {
      const { inflateRawSync } = require('node:zlib');
      data = inflateRawSync(compData);
    } else throw new Error(`method ${method}`);
    out.push({ name, data });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function isolatedEnv(): { env: NodeJS.ProcessEnv; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'unshit hook tmp '));
  return { env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir }, dir };
}

let sessionCounter = 0;
function sessionId(): string {
  sessionCounter += 1;
  return `session-${sessionCounter}`;
}

test('build plugin produces manifest, hooks, mcp', { timeout: 120000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'unshit-build-'));
  try {
    runBuild(outDir);
    const unpacked = join(outDir, 'plugin');
    const manifest = JSON.parse(readFileSync(join(unpacked, '.claude-plugin', 'plugin.json'), 'utf8'));
    assert.equal(manifest.name, 'unshit');
    assert.equal(manifest.version, VERSION);
    const hooks = JSON.parse(readFileSync(join(unpacked, 'hooks', 'hooks.json'), 'utf8'));
    assert.deepEqual(hooks, {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Write|Edit|MultiEdit',
            hooks: [
              { type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/unshit.js', 'hook', '--stdin'] },
            ],
          },
        ],
      },
    });
    const mcp = JSON.parse(readFileSync(join(unpacked, '.mcp.json'), 'utf8'));
    assert.deepEqual(mcp, { mcpServers: { unshit: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/unshit.js', 'mcp'] } } });
    assert.ok(existsSync(join(outDir, `unshit-plugin-${VERSION}.zip`)));
    assert.ok(existsSync(join(outDir, `unshit-plugin-${VERSION}.zip.sha256`)));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('hook event is PreToolUse and matches init.ts', () => {
  const hooks = JSON.parse(readFileSync(join(ROOT, 'plugin', 'hooks', 'hooks.json'), 'utf8'));
  assert.ok(hooks.hooks.PreToolUse, 'expected PreToolUse');
  assert.equal(hooks.hooks.PostToolUse, undefined);
  const initSrc = readFileSync(join(ROOT, 'src', 'core', 'init.ts'), 'utf8');
  const m = initSrc.match(/const HOOK_MATCHER = '([^']+)'/);
  assert.ok(m);
  assert.equal(hooks.hooks.PreToolUse[0].matcher, m![1]);
});

test('zip extracts and hook blocks on payloads', { timeout: 180000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'unshit-build2-'));
  const extractDir = mkdtempSync(join(tmpdir(), 'plugin dir '));
  try {
    runBuild(outDir);
    const zipBuf = readFileSync(join(outDir, `unshit-plugin-${VERSION}.zip`));
    const entries = readZipEntries(zipBuf);
    for (const e of entries) {
      const dest = join(extractDir, e.name);
      mkdirSync(join(dest, '..'), { recursive: true });
      writeFileSync(dest, e.data);
    }
    const pluginRoot = extractDir;
    const bin = join(pluginRoot, 'bin', 'unshit.js');
    const proj = mkdtempSync(join(tmpdir(), 'proj '));
    const { env, dir: tmp } = isolatedEnv();

    function runHook(payload: unknown): number {
      try {
        execFileSync(process.execPath, [bin, 'hook', '--stdin'], {
          input: JSON.stringify(payload),
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          env,
        });
        return 0;
      } catch (e: any) {
        return e.status ?? 1;
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }

    const cleanPayload = {
      session_id: sessionId(),
      cwd: proj,
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: { file_path: join(proj, 'a.ts'), content: 'export const x = 1;\n' },
    };
    assert.equal(runHook(cleanPayload), 0);

    const blockingPayload = {
      session_id: sessionId(),
      cwd: proj,
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: { file_path: join(proj, 'b.ts'), content: 'export const x: any = 1;\n' },
    };
    assert.equal(runHook(blockingPayload), 2);

    // Edit
    const cFile = join(proj, 'c.ts');
    writeFileSync(cFile, 'export const y = 2;\n');
    const editPayload = {
      session_id: sessionId(),
      cwd: proj,
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: cFile, old_string: 'const y = 2', new_string: 'const y: any = 2' },
    };
    assert.equal(runHook(editPayload), 2);

    // MultiEdit
    const dFile = join(proj, 'd.ts');
    writeFileSync(dFile, 'export const z = 3;\n');
    const multiPayload = {
      session_id: sessionId(),
      cwd: proj,
      hook_event_name: 'PreToolUse',
      tool_name: 'MultiEdit',
      tool_input: { file_path: dFile, edits: [{ old_string: 'const z = 3', new_string: 'const z: any = 3' }] },
    };
    assert.equal(runHook(multiPayload), 2);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(extractDir, { recursive: true, force: true });
  }
});

test('mcp initialize/tools/call works from extracted plugin', { timeout: 180000 }, async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'unshit-build3-'));
  const extractDir = mkdtempSync(join(tmpdir(), 'plugin mcp '));
  try {
    runBuild(outDir);
    const zipBuf = readFileSync(join(outDir, `unshit-plugin-${VERSION}.zip`));
    const entries = readZipEntries(zipBuf);
    for (const e of entries) {
      const dest = join(extractDir, e.name);
      mkdirSync(join(dest, '..'), { recursive: true });
      writeFileSync(dest, e.data);
    }
    const bin = join(extractDir, 'bin', 'unshit.js');
    const { env, dir: tmp } = isolatedEnv();
    const proc = spawn(process.execPath, [bin, 'mcp'], { stdio: ['pipe', 'pipe', 'pipe'], env });
    let buf = '';
    proc.stdout.on('data', (c: Buffer) => { buf += c.toString(); });

    function waitForResponse(id: number, timeoutMs: number): Promise<any> {
      return new Promise((resolvePromise, rejectPromise) => {
        const start = Date.now();
        const timer = setInterval(() => {
          const lines = buf.split(/\n/);
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const msg = JSON.parse(line);
              if (msg && msg.id === id) {
                clearInterval(timer);
                resolvePromise(msg);
                return;
              }
            } catch {}
          }
          if (Date.now() - start > timeoutMs) {
            clearInterval(timer);
            rejectPromise(new Error(`timeout waiting for response ${id}`));
          }
        }, 50);
      });
    }

    const send = (o: unknown) => proc.stdin.write(JSON.stringify(o) + '\n');
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    const initRes = await waitForResponse(1, 5000);
    assert.equal(initRes.result.serverInfo.name, 'unshit');

    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const listRes = await waitForResponse(2, 5000);
    assert.ok(Array.isArray(listRes.result.tools));

    // fixture for scan
    const proj = mkdtempSync(join(tmpdir(), 'scanproj '));
    writeFileSync(join(proj, 'a.ts'), 'export const x: any = 1;\n');
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'unshit_scan', arguments: { root: proj } } });
    const scanRes = await waitForResponse(3, 10000);
    const text = scanRes.result.content[0].text;
    assert.ok(text.includes('ts/no-explicit-any') || text.includes('findings'), text);
    proc.kill();
    rmSync(tmp, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(extractDir, { recursive: true, force: true });
  }
});

test('typescript resolves to plugin node_modules', { timeout: 180000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'unshit-build4-'));
  const extractDir = mkdtempSync(join(tmpdir(), 'plugin ts '));
  try {
    runBuild(outDir);
    const zipBuf = readFileSync(join(outDir, `unshit-plugin-${VERSION}.zip`));
    const entries = readZipEntries(zipBuf);
    for (const e of entries) {
      const dest = join(extractDir, e.name);
      mkdirSync(join(dest, '..'), { recursive: true });
      writeFileSync(dest, e.data);
    }
    const require = createRequire(join(extractDir, 'dist', 'src', 'cli.js'));
    const resolved = require.resolve('typescript/package.json');
    assert.ok(!resolved.includes(ROOT), resolved);
    assert.ok(resolved.includes('typescript/package.json'), resolved);
    const ts = require('typescript');
    assert.ok(typeof ts.createSourceFile === 'function');
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(extractDir, { recursive: true, force: true });
  }
});

test('npm pack contains nothing from plugin/', () => {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const parsed = JSON.parse(out);
  const files = parsed[0]?.files?.map((f: any) => f.path) ?? [];
  assert.deepEqual(files.filter((f: string) => f.startsWith('plugin/')), []);
});
