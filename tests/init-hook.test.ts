import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInit } from '../src/core/init.js';

async function withTempProject(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-init-hook-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const full = join(dir, name);
      await (await import('node:fs/promises')).mkdir(join(full, '..'), { recursive: true }).catch(() => {});
      await writeFile(full, content, 'utf8');
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('init writes the new global unshit hook command', async () => {
  await withTempProject({ 'ok.ts': 'export const ok = 1;\n' }, async (dir) => {
    const code = await runInit(dir);
    assert.equal(code, 0);
    const settings = JSON.parse(await readFile(join(dir, '.claude', 'settings.json'), 'utf8')) as {
      hooks?: { PreToolUse?: { matcher: string; hooks: { type: string; command: string }[] }[] };
    };
    const group = settings.hooks?.PreToolUse?.[0];
    assert.equal(group?.matcher, 'Write|Edit|MultiEdit');
    assert.equal(group?.hooks[0]?.command, 'unshit hook --stdin');
  });
});

test('init migrates legacy npx hook command and keeps flags', async () => {
  await withTempProject({ 'ok.ts': 'export const ok = 1;\n' }, async (dir) => {
    await (await import('node:fs/promises')).mkdir(join(dir, '.claude'), { recursive: true });
    await writeFile(
      join(dir, '.claude', 'settings.json'),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                matcher: 'Write|Edit|MultiEdit',
                hooks: [{ type: 'command', command: 'npx -y unshit hook --stdin --no-cache' }],
              },
            ],
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    const code = await runInit(dir);
    assert.equal(code, 0);
    const settings = JSON.parse(await readFile(join(dir, '.claude', 'settings.json'), 'utf8')) as {
      hooks?: { PreToolUse?: { hooks: { command: string }[] }[] };
    };
    assert.equal(settings.hooks?.PreToolUse?.[0]?.hooks[0]?.command, 'unshit hook --stdin --no-cache');
  });
});

test('init collapses duplicate unshit hooks preferring the one without --allow-plugins', async () => {
  await withTempProject({ 'ok.ts': 'export const ok = 1;\n' }, async (dir) => {
    await (await import('node:fs/promises')).mkdir(join(dir, '.claude'), { recursive: true });
    await writeFile(
      join(dir, '.claude', 'settings.json'),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                matcher: 'Write|Edit|MultiEdit',
                hooks: [
                  { type: 'command', command: 'unshit hook --stdin --allow-plugins' },
                  { type: 'command', command: 'npx -y unshit hook --stdin --no-cache' },
                ],
              },
            ],
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    const code = await runInit(dir);
    assert.equal(code, 0);
    const settings = JSON.parse(await readFile(join(dir, '.claude', 'settings.json'), 'utf8')) as {
      hooks?: { PreToolUse?: { hooks: { command: string }[] }[] };
    };
    const hooks = settings.hooks?.PreToolUse?.[0]?.hooks ?? [];
    const unshit = hooks.filter((h) => h.command.includes('unshit hook --stdin'));
    assert.equal(unshit.length, 1);
    assert.equal(unshit[0]?.command, 'unshit hook --stdin --no-cache');
  });
});

test('init does not rewrite settings.json when nothing changes', async () => {
  await withTempProject({ 'ok.ts': 'export const ok = 1;\n' }, async (dir) => {
    await runInit(dir);
    const settingsPath = join(dir, '.claude', 'settings.json');
    const before = await readFile(settingsPath, 'utf8');
    const { mtimeMs: m1 } = await (await import('node:fs')).promises.stat(settingsPath);
    await runInit(dir);
    const after = await readFile(settingsPath, 'utf8');
    const { mtimeMs: m2 } = await (await import('node:fs')).promises.stat(settingsPath);
    assert.equal(before, after);
    assert.equal(m1, m2);
  });
});

test('init with hook false does not read or touch settings.json', async () => {
  await withTempProject({ 'ok.ts': 'export const ok = 1;\n' }, async (dir) => {
    const settingsPath = join(dir, '.claude', 'settings.json');
    await (await import('node:fs/promises')).mkdir(join(dir, '.claude'), { recursive: true });
    const sentinel = '{not valid json';
    await writeFile(settingsPath, sentinel, 'utf8');
    const code = await runInit(dir, { hook: false });
    assert.equal(code, 0);
    assert.equal(await readFile(settingsPath, 'utf8'), sentinel);
  });
});

test('init preserves custom commands and other hooks', async () => {
  await withTempProject({ 'ok.ts': 'export const ok = 1;\n' }, async (dir) => {
    await (await import('node:fs/promises')).mkdir(join(dir, '.claude'), { recursive: true });
    await writeFile(
      join(dir, '.claude', 'settings.json'),
      JSON.stringify(
        {
          foo: 'bar',
          hooks: {
            PreToolUse: [
              {
                matcher: 'Write|Edit|MultiEdit',
                hooks: [
                  { type: 'command', command: 'echo custom' },
                  { type: 'command', command: 'npx -y unshit hook --stdin' },
                ],
              },
              { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo bash' }] },
            ],
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    const code = await runInit(dir);
    assert.equal(code, 0);
    const settings = JSON.parse(await readFile(join(dir, '.claude', 'settings.json'), 'utf8')) as any;
    assert.equal(settings.foo, 'bar');
    const editGroup = settings.hooks.PreToolUse[0];
    assert.ok(editGroup.hooks.some((h: any) => h.command === 'echo custom'));
    const bashGroup = settings.hooks.PreToolUse.find((g: any) => g.matcher === 'Bash');
    assert.ok(bashGroup);
  });
});

test('init migrates a README Write|Edit group, keeping custom hooks and removing emptied group', async () => {
  await withTempProject({ 'ok.ts': 'export const ok = 1;\n' }, async (dir) => {
    await (await import('node:fs/promises')).mkdir(join(dir, '.claude'), { recursive: true });
    await writeFile(
      join(dir, '.claude', 'settings.json'),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                matcher: 'Write|Edit',
                hooks: [
                  { type: 'command', command: 'npx -y unshit hook --stdin' },
                  { type: 'command', command: 'echo custom' },
                ],
              },
              {
                matcher: 'Write|Edit',
                hooks: [{ type: 'command', command: 'unshit hook --stdin' }],
              },
              { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo bash' }] },
            ],
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    const code = await runInit(dir);
    assert.equal(code, 0);
    const settings = JSON.parse(await readFile(join(dir, '.claude', 'settings.json'), 'utf8')) as any;
    const groups = settings.hooks.PreToolUse;
    // custom hook stays in its original Write|Edit group
    const oldGroup = groups.find((g: any) => g.matcher === 'Write|Edit');
    assert.ok(oldGroup);
    assert.ok(oldGroup.hooks.some((h: any) => h.command === 'echo custom'));
    // exactly one unshit hook, in the full matcher group
    const allUnshit = groups.flatMap((g: any) => (g.hooks ?? []).filter((h: any) => String(h.command).includes('unshit hook --stdin')));
    assert.equal(allUnshit.length, 1);
    const fullGroup = groups.find((g: any) => g.matcher === 'Write|Edit|MultiEdit');
    assert.ok(fullGroup);
    assert.equal(fullGroup.hooks[0].command, 'unshit hook --stdin');
    // Bash group untouched
    assert.ok(groups.some((g: any) => g.matcher === 'Bash'));
  });
});

test('init removes an emptied edit group after migration', async () => {
  await withTempProject({ 'ok.ts': 'export const ok = 1;\n' }, async (dir) => {
    await (await import('node:fs/promises')).mkdir(join(dir, '.claude'), { recursive: true });
    await writeFile(
      join(dir, '.claude', 'settings.json'),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                matcher: 'Write|Edit',
                hooks: [{ type: 'command', command: 'npx -y unshit hook --stdin' }],
              },
            ],
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    const code = await runInit(dir);
    assert.equal(code, 0);
    const settings = JSON.parse(await readFile(join(dir, '.claude', 'settings.json'), 'utf8')) as any;
    const groups = settings.hooks.PreToolUse;
    assert.equal(groups.length, 1);
    assert.equal(groups[0].matcher, 'Write|Edit|MultiEdit');
  });
});
