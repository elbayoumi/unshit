import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { Severity } from '../contracts.js';

export type SkillRuleId =
  | 'skills/invalid-frontmatter'
  | 'skills/stub-skill'
  | 'skills/bloated-skill'
  | 'skills/broken-ref'
  | 'skills/unsynced-split'
  | 'skills/overlap';

export interface SkillFinding {
  ruleId: SkillRuleId;
  severity: Severity;
  file: string;
  line: number;
  message: string;
  evidence: string;
}

export interface SkillEntryInfo {
  name: string;
  source: '.agents/skills' | '.claude/skills' | '.claude/agents';
  file: string;
  lines: number;
  bytes: number;
  auxFiles: number;
  description: string;
}

export interface SkillsAuditReport {
  rootDir: string;
  skills: SkillEntryInfo[];
  findings: SkillFinding[];
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  counts: { error: number; warn: number; info: number };
}

export interface SkillsDetoxAction {
  kind: 'sync-skill';
  from: string;
  to: string;
  applied: boolean;
}

const MAX_SKILL_LINES = 300;
const MIN_SKILL_LINES = 20;
const MAX_SKILL_DIR_BYTES = 512 * 1024;
const MAX_AUX_FILES = 20;
const OVERLAP_JACCARD_THRESHOLD = 0.48;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'use', 'when', 'this', 'that', 'from', 'into',
  'your', 'you', 'any', 'all', 'are', 'can', 'not', 'before', 'after', 'only',
  'في', 'من', 'على', 'إلى', 'عن', 'أو', 'كل', 'أي', 'قبل', 'بعد', 'فقط', 'هذا', 'هذه',
]);

function parseFrontmatter(content: string): { valid: boolean; name?: string; description?: string } {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return { valid: false };
  const end = normalized.indexOf('\n---\n', 4);
  if (end === -1) return { valid: false };
  const fm = normalized.slice(4, end);
  const nameMatch = fm.match(/^name:\s*(.+)$/m);
  const descMatch = fm.match(/^description:\s*(.+)$/m);
  const name = nameMatch?.[1]?.trim().replace(/^["']|["']$/g, '');
  const description = descMatch?.[1]?.trim().replace(/^["']|["']$/g, '');
  return {
    valid: Boolean(name && description),
    name,
    description,
  };
}

async function getDirStats(dirPath: string): Promise<{ bytes: number; fileCount: number }> {
  let bytes = 0;
  let fileCount = 0;
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const sub = await getDirStats(full);
      bytes += sub.bytes;
      fileCount += sub.fileCount;
    } else if (entry.isFile()) {
      const st = await stat(full);
      bytes += st.size;
      fileCount += 1;
    }
  }
  return { bytes, fileCount };
}

function tokenizeDescription(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[`'".,:;!?()[\]{}/\\|<>-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return new Set(words);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function isCheckableRepoPath(raw: string): boolean {
  if (!raw || raw.includes('...') || raw.includes('://') || raw.includes('*') || raw.includes('<') || raw.includes('>') || raw.includes('${') || raw.includes('[')) {
    return false;
  }
  return /^(docs|contracts|scripts|\.agents|\.claude|chix-app|chix_backend|chix_frontend|chix_web_admin|src|tests)\/[A-Za-z0-9._/-]+$/.test(raw);
}

async function getSubprojectRoots(absRoot: string): Promise<string[]> {
  const roots = [absRoot];
  try {
    const entries = await readdir(absRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const sub = join(absRoot, entry.name);
      if (existsSync(join(sub, 'package.json')) || existsSync(join(sub, 'pubspec.yaml'))) {
        roots.push(sub);
      }
    }
  } catch {
    // ignore unreadable root
  }
  return roots;
}

function refExistsInRoots(roots: string[], ref: string): boolean {
  return roots.some((r) => existsSync(join(r, ref)));
}

function extractRepoRefs(content: string): Array<{ ref: string; line: number }> {
  const refs: Array<{ ref: string; line: number }> = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const seen = new Set<string>();
  const linkRe = /\[[^\]]+\]\(([^)#\s]+)(?:#[^)]*)?\)/g;
  const codeRe = /`([A-Za-z0-9._/-]+\/[A-Za-z0-9._/-]+)`/g;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (const re of [linkRe, codeRe]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        const candidate = m[1]!.replace(/\/+$/, '');
        if (!isCheckableRepoPath(candidate)) continue;
        const key = `${i + 1}:${candidate}`;
        if (seen.has(key)) continue;
        seen.add(key);
        refs.push({ ref: candidate, line: i + 1 });
      }
    }
  }
  return refs;
}

function computeSkillsScore(findings: SkillFinding[]): {
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  counts: { error: number; warn: number; info: number };
} {
  let error = 0;
  let warn = 0;
  let info = 0;
  for (const f of findings) {
    if (f.severity === 'error') error += 1;
    else if (f.severity === 'warn') warn += 1;
    else info += 1;
  }
  const score = Math.max(0, Math.min(100, 100 - error * 12 - warn * 5 - info * 2));
  const grade = score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';
  return { score, grade, counts: { error, warn, info } };
}

export async function auditSkills(rootDir: string): Promise<SkillsAuditReport> {
  const absRoot = resolve(rootDir);
  const searchRoots = await getSubprojectRoots(absRoot);
  const skills: SkillEntryInfo[] = [];
  const findings: SkillFinding[] = [];

  const skillRoots: Array<{ rel: '.agents/skills' | '.claude/skills'; abs: string }> = [
    { rel: '.agents/skills', abs: join(absRoot, '.agents', 'skills') },
    { rel: '.claude/skills', abs: join(absRoot, '.claude', 'skills') },
  ];

  const bySource: Record<'.agents/skills' | '.claude/skills', Set<string>> = {
    '.agents/skills': new Set(),
    '.claude/skills': new Set(),
  };

  for (const sr of skillRoots) {
    if (!existsSync(sr.abs)) continue;
    const entries = await readdir(sr.abs, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillDir = join(sr.abs, entry.name);
      const skillMd = join(skillDir, 'SKILL.md');
      const relMd = relative(absRoot, skillMd).replace(/\\/g, '/');
      bySource[sr.rel].add(entry.name);

      if (!existsSync(skillMd)) {
        findings.push({
          ruleId: 'skills/invalid-frontmatter',
          severity: 'error',
          file: relMd,
          line: 1,
          message: `Skill directory "${entry.name}" is missing SKILL.md.`,
          evidence: relMd,
        });
        continue;
      }

      const content = await readFile(skillMd, 'utf8');
      const lines = content.replace(/\r\n/g, '\n').split('\n');
      const nonEmptyLines = lines.filter((l) => l.trim().length > 0).length;
      const dirStats = await getDirStats(skillDir);
      const fm = parseFrontmatter(content);

      skills.push({
        name: fm.name || entry.name,
        source: sr.rel,
        file: relMd,
        lines: lines.length,
        bytes: dirStats.bytes,
        auxFiles: Math.max(0, dirStats.fileCount - 1),
        description: fm.description ?? '',
      });

      if (!fm.valid) {
        findings.push({
          ruleId: 'skills/invalid-frontmatter',
          severity: 'error',
          file: relMd,
          line: 1,
          message: `Skill "${entry.name}" is missing valid YAML frontmatter with "name" and "description".`,
          evidence: lines[0] ?? '',
        });
      }

      if (nonEmptyLines < MIN_SKILL_LINES) {
        findings.push({
          ruleId: 'skills/stub-skill',
          severity: 'warn',
          file: relMd,
          line: 1,
          message: `Skill "${entry.name}" has only ${nonEmptyLines} non-empty lines (minimum recommended: ${MIN_SKILL_LINES}).`,
          evidence: `${nonEmptyLines} non-empty lines`,
        });
      }

      if (lines.length > MAX_SKILL_LINES || dirStats.bytes > MAX_SKILL_DIR_BYTES || dirStats.fileCount - 1 > MAX_AUX_FILES) {
        findings.push({
          ruleId: 'skills/bloated-skill',
          severity: 'warn',
          file: relMd,
          line: 1,
          message: `Skill "${entry.name}" is bloated (${lines.length} lines, ${Math.round(dirStats.bytes / 1024)} KB, ${Math.max(0, dirStats.fileCount - 1)} aux files).`,
          evidence: `${lines.length} lines / ${dirStats.bytes} bytes`,
        });
      }

      for (const { ref, line } of extractRepoRefs(content)) {
        if (!refExistsInRoots(searchRoots, ref)) {
          findings.push({
            ruleId: 'skills/broken-ref',
            severity: 'error',
            file: relMd,
            line,
            message: `Referenced path "${ref}" does not exist in repository.`,
            evidence: ref,
          });
        }
      }
    }
  }

  // Check .claude/agents/*.md frontmatter
  const agentsDir = join(absRoot, '.claude', 'agents');
  if (existsSync(agentsDir)) {
    const agentEntries = await readdir(agentsDir, { withFileTypes: true });
    for (const entry of agentEntries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const agentPath = join(agentsDir, entry.name);
      const relPath = relative(absRoot, agentPath).replace(/\\/g, '/');
      const content = await readFile(agentPath, 'utf8');
      const fm = parseFrontmatter(content);
      const lines = content.replace(/\r\n/g, '\n').split('\n');
      skills.push({
        name: fm.name || entry.name.replace(/\.md$/, ''),
        source: '.claude/agents',
        file: relPath,
        lines: lines.length,
        bytes: Buffer.byteLength(content, 'utf8'),
        auxFiles: 0,
        description: fm.description ?? '',
      });
      if (!fm.valid) {
        findings.push({
          ruleId: 'skills/invalid-frontmatter',
          severity: 'error',
          file: relPath,
          line: 1,
          message: `Agent role "${entry.name}" is missing valid YAML frontmatter with "name" and "description".`,
          evidence: lines[0] ?? '',
        });
      }
    }
  }

  // Check split between .claude/skills and .agents/skills
  for (const name of bySource['.claude/skills']) {
    if (!bySource['.agents/skills'].has(name)) {
      findings.push({
        ruleId: 'skills/unsynced-split',
        severity: 'warn',
        file: `.claude/skills/${name}/SKILL.md`,
        line: 1,
        message: `Skill "${name}" exists in .claude/skills/ but is missing from .agents/skills/ (non-Claude agents cannot see it).`,
        evidence: `.claude/skills/${name}`,
      });
    }
  }

  // Check root config files (AGENTS.md, CLAUDE.md, opencode.json)
  for (const rootFile of ['AGENTS.md', 'CLAUDE.md']) {
    const absFile = join(absRoot, rootFile);
    if (!existsSync(absFile)) continue;
    const content = await readFile(absFile, 'utf8');
    for (const { ref, line } of extractRepoRefs(content)) {
      if (!refExistsInRoots(searchRoots, ref)) {
        findings.push({
          ruleId: 'skills/broken-ref',
          severity: 'error',
          file: rootFile,
          line,
          message: `Referenced path "${ref}" in ${rootFile} does not exist.`,
          evidence: ref,
        });
      }
    }
  }

  const opencodePath = join(absRoot, 'opencode.json');
  if (existsSync(opencodePath)) {
    try {
      const raw = await readFile(opencodePath, 'utf8');
      const parsed = JSON.parse(raw) as { permission?: { external_directory?: Record<string, string> } };
      const extDirs = parsed.permission?.external_directory ?? {};
      for (const pattern of Object.keys(extDirs)) {
        if (pattern === '*') continue;
        const cleanDir = pattern.replace(/\/\*\*$/, '').replace(/\/\*$/, '');
        if (isAbsolute(cleanDir) && !existsSync(cleanDir)) {
          findings.push({
            ruleId: 'skills/broken-ref',
            severity: 'error',
            file: 'opencode.json',
            line: 1,
            message: `opencode.json external_directory path "${cleanDir}" does not exist on disk.`,
            evidence: pattern,
          });
        }
      }
    } catch {
      findings.push({
        ruleId: 'skills/invalid-frontmatter',
        severity: 'error',
        file: 'opencode.json',
        line: 1,
        message: 'opencode.json is not valid JSON.',
        evidence: 'opencode.json',
      });
    }
  }

  // Check overlap among .agents/skills descriptions
  const agentSkills = skills.filter((s) => s.source === '.agents/skills' && s.description.length > 0);
  const tokenized = agentSkills.map((s) => ({ skill: s, tokens: tokenizeDescription(s.description) }));
  for (let i = 0; i < tokenized.length; i++) {
    for (let j = i + 1; j < tokenized.length; j++) {
      const a = tokenized[i]!;
      const b = tokenized[j]!;
      const sim = jaccard(a.tokens, b.tokens);
      if (sim >= OVERLAP_JACCARD_THRESHOLD) {
        findings.push({
          ruleId: 'skills/overlap',
          severity: 'info',
          file: a.skill.file,
          line: 1,
          message: `Skill "${a.skill.name}" has high description overlap (${Math.round(sim * 100)}%) with "${b.skill.name}".`,
          evidence: `${a.skill.name} <-> ${b.skill.name}`,
        });
      }
    }
  }

  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.ruleId.localeCompare(b.ruleId));
  const { score, grade, counts } = computeSkillsScore(findings);
  return { rootDir: absRoot, skills, findings, score, grade, counts };
}

export async function applySkillsDetox(rootDir: string, apply: boolean): Promise<{
  report: SkillsAuditReport;
  actions: SkillFinding[] | SkillsDetoxAction[];
  syncActions: SkillsDetoxAction[];
}> {
  const report = await auditSkills(rootDir);
  const syncActions: SkillsDetoxAction[] = [];

  for (const f of report.findings) {
    if (f.ruleId !== 'skills/unsynced-split') continue;
    const skillName = f.evidence.replace('.claude/skills/', '');
    const fromDir = join(report.rootDir, '.claude', 'skills', skillName);
    const toDir = join(report.rootDir, '.agents', 'skills', skillName);
    if (!existsSync(fromDir) || existsSync(toDir)) continue;
    if (apply) {
      await mkdir(join(report.rootDir, '.agents', 'skills'), { recursive: true });
      await cp(fromDir, toDir, { recursive: true });
    }
    syncActions.push({
      kind: 'sync-skill',
      from: `.claude/skills/${skillName}`,
      to: `.agents/skills/${skillName}`,
      applied: apply,
    });
  }

  return { report, actions: syncActions, syncActions };
}
