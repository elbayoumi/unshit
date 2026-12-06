import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const BIN = join(ROOT, 'bin', 'unshit.js');

const BROKEN = { name: 'golint', command: 'unshit-test-no-such-binary', extensions: ['.go'] };

function project(plugin: object = BROKEN): string {
  const dir = mkdtempSync(join(tmpdir(), 'unshit-plugin-fail-'));
  writeFileSync(join(dir, 'a.go'), 'package a\n', 'utf8');
  writeFileSync(join(dir, 'unshit.config.json'), JSON.stringify({ include: ['.go'], plugins: [plugin] }), 'utf8');
  return dir;
}

function run(dir: string, ...args: string[]): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, [BIN, ...args, dir, '--no-cache'], { encoding: 'utf8' });
}

function withProject(fn: (dir: string) => void, plugin?: object): void {
  const dir = project(plugin);
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('score and scan give no grade and exit 3 when a plugin fails', () => {
  withProject((dir) => {
    for (const command of ['score', 'scan']) {
      const human = run(dir, command, '--allow-plugins');
      assert.equal(human.status, 3, command);
      assert.match(human.stdout, /INCOMPLETE/);
      assert.match(human.stdout, /golint/);
      assert.doesNotMatch(human.stdout, /Grade [A-F]/);
    }
    const score = JSON.parse(run(dir, 'score', '--allow-plugins', '--format', 'json').stdout);
    assert.equal(score.grade, null);
    assert.equal(score.incomplete, true);
    assert.equal(score.pluginFailures[0].plugin, 'golint');

    const sarif = JSON.parse(run(dir, 'scan', '--allow-plugins', '--format', 'sarif').stdout);
    assert.equal(sarif.runs[0].invocations[0].executionSuccessful, false);

    const markdown = run(dir, 'scan', '--allow-plugins', '--format', 'markdown').stdout;
    assert.match(markdown, /INCOMPLETE/);
  });
});

test('invalid plugin output is a failure too', () => {
  withProject(
    (dir) => {
      assert.equal(run(dir, 'score', '--allow-plugins').status, 3);
    },
    { name: 'golint', command: process.execPath, args: ['-e', 'console.log("not json")'], extensions: ['.go'] },
  );
});

test('a working plugin and a run without --allow-plugins keep their grade', () => {
  withProject(
    (dir) => {
      const result = run(dir, 'score', '--allow-plugins');
      assert.equal(result.status, 0);
      assert.match(result.stdout, /Grade A/);
      assert.doesNotMatch(result.stdout, /INCOMPLETE/);
    },
    { name: 'golint', command: process.execPath, args: ['-e', 'console.log("[]")'], extensions: ['.go'] },
  );
  withProject((dir) => {
    assert.equal(run(dir, 'score').status, 0);
  });
});

test('pin writes no baseline and guard does not pass when a plugin fails', () => {
  withProject((dir) => {
    const pin = run(dir, 'pin', '--allow-plugins');
    assert.equal(pin.status, 3);
    assert.equal(existsSync(join(dir, 'unshit.baseline.json')), false);

    assert.equal(run(dir, 'pin').status, 0);
    const guard = run(dir, 'guard', '--allow-plugins');
    assert.equal(guard.status, 3);
    assert.match(guard.stdout, /INCOMPLETE/);
    assert.doesNotMatch(guard.stdout, /PASS/);
  });
});

test('pr reports an incomplete verdict when a plugin fails', () => {
  withProject((dir) => {
    const git = (...args: string[]): void => {
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
        cwd: dir,
        stdio: 'ignore',
      });
    };
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    writeFileSync(join(dir, 'b.go'), 'package a\n', 'utf8');
    git('add', '-A');
    git('commit', '-q', '-m', 'change');

    const result = run(dir, 'pr', '--allow-plugins', '--base', 'HEAD~1', '--format', 'json');
    assert.equal(result.status, 3);
    const report = JSON.parse(result.stdout);
    assert.equal(report.verdict, 'incomplete');
    assert.equal(report.scoreDelta, null);
  });
});
