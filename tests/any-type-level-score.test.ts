import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runScan } from '../src/core/scanner.js';

test('any inside pure type positions is info, value-level any stays warn', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-any-'));
  try {
    await writeFile(join(dir, 'a.ts'), `
export type Fn = (...args: any[]) => any;
export type Ctor<T = any> = new (...args: any[]) => T;
export interface Box<T extends any[] = any[]> { v: T }
export function id<T extends (...a: any) => any>(f: T): T { return f; }
export function bad(x: any) { const y: any = x; return y; }
`, 'utf8');
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const anys = scan.findings.filter((f) => f.ruleId === 'ts/no-explicit-any');
    const byLine = (l: number) => anys.filter((f) => f.span.line === l).map((f) => f.severity);
    for (const l of [2, 3, 4, 5]) assert.ok(byLine(l).length > 0 && byLine(l).every((s) => s === 'info'), `line ${l}`);
    assert.deepEqual(byLine(6), ['warn', 'warn']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('any in type-test files is info', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-any-'));
  try {
    await mkdir(join(dir, 'test-d'));
    await writeFile(join(dir, 'test-d', 'x.ts'), 'declare function expectType<T>(v: unknown): void;\nexpectType<any>(1 as any);\n', 'utf8');
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const anys = scan.findings.filter((f) => f.ruleId === 'ts/no-explicit-any');
    assert.ok(anys.length > 0 && anys.every((f) => f.severity === 'info'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
