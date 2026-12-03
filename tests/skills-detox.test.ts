import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../src/cli.js';
import { applySkillsDetox, auditSkills } from '../src/core/skills-detox.js';

async function makeTempRepo(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'unshit-skills-'));
}

function validSkillContent(name: string, description: string, extraLines = 22): string {
  const body = Array.from({ length: extraLines }, (_, i) => `- Step ${i + 1}: follow project contract.`).join('\n');
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${body}\n`;
}

test('auditSkills returns 100/A for clean skills and agent roles', async () => {
  const dir = await makeTempRepo();
  try {
    await mkdir(join(dir, '.agents', 'skills', 'clean-skill'), { recursive: true });
    await mkdir(join(dir, '.claude', 'agents'), { recursive: true });
    await writeFile(
      join(dir, '.agents', 'skills', 'clean-skill', 'SKILL.md'),
      validSkillContent('clean-skill', 'Guides TypeScript clean architecture checks.'),
    );
    await writeFile(
      join(dir, '.claude', 'agents', 'reviewer.md'),
      '---\nname: reviewer\ndescription: Independent read-only diff reviewer.\n---\n\n# Reviewer\n',
    );

    const report = await auditSkills(dir);
    assert.equal(report.score, 100);
    assert.equal(report.grade, 'A');
    assert.equal(report.findings.length, 0);
    assert.equal(report.skills.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('auditSkills detects invalid frontmatter, stub, bloated, broken-ref, unsynced-split, and overlap', async () => {
  const dir = await makeTempRepo();
  try {
    await mkdir(join(dir, '.agents', 'skills', 'bad-fm'), { recursive: true });
    await writeFile(join(dir, '.agents', 'skills', 'bad-fm', 'SKILL.md'), '# Missing frontmatter\nJust text\n');

    await mkdir(join(dir, '.agents', 'skills', 'tiny-stub'), { recursive: true });
    await writeFile(
      join(dir, '.agents', 'skills', 'tiny-stub', 'SKILL.md'),
      '---\nname: tiny-stub\ndescription: Short stub skill.\n---\n\nOnly one line.\n',
    );

    await mkdir(join(dir, '.agents', 'skills', 'huge-skill'), { recursive: true });
    await writeFile(
      join(dir, '.agents', 'skills', 'huge-skill', 'SKILL.md'),
      validSkillContent('huge-skill', 'Database migration audit helper.', 310),
    );

    await mkdir(join(dir, '.agents', 'skills', 'broken-ref-skill'), { recursive: true });
    await writeFile(
      join(dir, '.agents', 'skills', 'broken-ref-skill', 'SKILL.md'),
      `${validSkillContent('broken-ref-skill', 'Checks documentation links.')}\nSee [missing](docs/does-not-exist.md).\n`,
    );

    await mkdir(join(dir, '.claude', 'skills', 'claude-only'), { recursive: true });
    await writeFile(
      join(dir, '.claude', 'skills', 'claude-only', 'SKILL.md'),
      validSkillContent('claude-only', 'Claude-only workflow.'),
    );

    await mkdir(join(dir, '.agents', 'skills', 'overlap-a'), { recursive: true });
    await writeFile(
      join(dir, '.agents', 'skills', 'overlap-a', 'SKILL.md'),
      validSkillContent('overlap-a', 'Visual identity brand design color palette typography system'),
    );
    await mkdir(join(dir, '.agents', 'skills', 'overlap-b'), { recursive: true });
    await writeFile(
      join(dir, '.agents', 'skills', 'overlap-b', 'SKILL.md'),
      validSkillContent('overlap-b', 'Visual identity brand design color palette typography guide'),
    );

    await writeFile(
      join(dir, 'opencode.json'),
      JSON.stringify({ permission: { external_directory: { '/nonexistent/path/with /space/**': 'allow' } } }),
    );

    const report = await auditSkills(dir);
    const rules = new Set(report.findings.map((f) => f.ruleId));
    assert.ok(rules.has('skills/invalid-frontmatter'));
    assert.ok(rules.has('skills/stub-skill'));
    assert.ok(rules.has('skills/bloated-skill'));
    assert.ok(rules.has('skills/broken-ref'));
    assert.ok(rules.has('skills/unsynced-split'));
    assert.ok(rules.has('skills/overlap'));
    assert.ok(report.score < 100);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('applySkillsDetox respects dry-run by default and syncs on apply=true', async () => {
  const dir = await makeTempRepo();
  try {
    await mkdir(join(dir, '.claude', 'skills', 'call-flow'), { recursive: true });
    await writeFile(
      join(dir, '.claude', 'skills', 'call-flow', 'SKILL.md'),
      validSkillContent('call-flow', 'Call flow protection rules.'),
    );

    const dry = await applySkillsDetox(dir, false);
    assert.equal(dry.syncActions.length, 1);
    assert.equal(dry.syncActions[0]?.applied, false);
    assert.equal(existsSync(join(dir, '.agents', 'skills', 'call-flow', 'SKILL.md')), false);

    const applied = await applySkillsDetox(dir, true);
    assert.equal(applied.syncActions.length, 1);
    assert.equal(applied.syncActions[0]?.applied, true);
    assert.equal(existsSync(join(dir, '.agents', 'skills', 'call-flow', 'SKILL.md')), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('cli dispatch: unshit skills --fail-on error returns 1 when broken-ref exists', async () => {
  const dir = await makeTempRepo();
  try {
    await writeFile(join(dir, 'AGENTS.md'), 'Read `docs/missing.md` first.\n');
    const code = await main(['skills', dir, '--json', '--fail-on', 'error']);
    assert.equal(code, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
