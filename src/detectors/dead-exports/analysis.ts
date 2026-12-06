import ts from 'typescript';
import type { DetectorContext, FileEntry } from '../../contracts.js';
import { createSourceFileForEntry } from '../../walker.js';
import { createTsSpecResolver } from '../../core/import-graph.js';
import { COMPONENT_EXTS, MDX_EXTS } from '../../core/import-graph/constants.js';
import { extractComponentScript, extractMdxScript } from '../../walker.js';
import { entryPointFileSet, typeEntryPointFileSet, valueOnlyEntryPointFileSet } from './entries.js';
import type { ReexportInfo, Analysis, FileAnalysis, AnalysisState } from './handlers.js';
import { processStatementsFirstPass, walkDynamic, processNamespaceUsage, recordExports, consume } from './handlers.js';
import {
  TS_LIKE,
  STAR,
  IDENT_RE,
  TYPE_MARK,
  TYPES_STAR,
  VALUES_STAR,
} from './utils.js';
import { isSwizzledThemeFile } from '../unused-file-refs.js';

const analysisCache = new WeakMap<DetectorContext, Analysis>();

function extractTemplateText(content: string, ext: string): string {
  let text = content;
  if (ext === '.astro') {
    text = text.replace(/^\uFEFF?\s*---\r?\n[\s\S]*?\r?\n---/, (m) => m.replace(/[^\r\n]/g, ' '));
  }
  text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, (m) => m.replace(/[^\r\n]/g, ' '));
  return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\r\n]/g, ' '));
}

function applyComponentTemplateNamespaceUsage(fa: FileAnalysis): void {
  if (!COMPONENT_EXTS.has(fa.file.ext) || fa.nsLocals.size === 0) return;
  const templateText = extractTemplateText(fa.file.content, fa.file.ext);
  for (const local of fa.nsLocals.keys()) {
    const entry = fa.nsMembers.get(local);
    if (!entry) continue;
    const esc = local.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const memberRe = new RegExp(`(?<![A-Za-z0-9_$.-])${esc}(?![A-Za-z0-9_$])\\s*(?:\\?\\.)?\\.\\s*([A-Za-z_$][\\w$]*)`, 'g');
    for (const m of templateText.matchAll(memberRe)) {
      if (m[1]) entry.members.add(m[1]);
    }
    const bareRe = new RegExp(`(?<![A-Za-z0-9_$.-])${esc}(?![A-Za-z0-9_$])(?!\\s*(?:\\?\\.)?\\.\\s*[A-Za-z_$]|[-:=])`, 'g');
    if (bareRe.test(templateText)) entry.star = true;
  }
}

function parseUsageSourceFile(file: FileEntry): ts.SourceFile | null {
  if (COMPONENT_EXTS.has(file.ext)) {
    const { text, lang } = extractComponentScript(file.content, file.ext);
    return ts.createSourceFile(
      file.relPath,
      text,
      ts.ScriptTarget.Latest,
      true,
      lang === 'ts' ? ts.ScriptKind.TS : ts.ScriptKind.JS,
    );
  }
  if (MDX_EXTS.has(file.ext)) {
    const { text } = extractMdxScript(file.content);
    return ts.createSourceFile(file.relPath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  }
  return file.sourceFile ?? null;
}

function processUsageOnly(state: AnalysisState, file: FileEntry, sf: ts.SourceFile): void {
  const reexp: ReexportInfo = { named: [], stars: [] };
  state.reexports.set(file.relPath, reexp);
  const bindings = new Map<string, { target: string | null; internal: boolean; imported: string }>();
  const nsLocals = new Map<string, { target: string | null; internal: boolean }>();
  const topLevelKinds = new Map<string, boolean>();
  const nsMembers = new Map<string, { members: Set<string>; star: boolean }>();
  const fa: FileAnalysis = { state, file, sf, bindings, nsLocals, topLevelKinds, reexp, nsMembers };
  processStatementsFirstPass(fa);
  walkDynamic(fa);
  applyComponentTemplateNamespaceUsage(fa);
  processNamespaceUsage(fa);
  if (reexp.named.length > 0 || reexp.stars.length > 0) {
    consume(state, file.relPath, STAR);
  }
}

function createState(ctx: DetectorContext): AnalysisState {
  const fileSet = new Set(ctx.files.map((f) => f.relPath));
  return {
    ctx,
    resolveFile: createTsSpecResolver(ctx),
    fileSet,
    entryPoints: entryPointFileSet(ctx, ctx.files),
    typeEntryPoints: typeEntryPointFileSet(ctx, ctx.files),
    valueOnlyEntryPoints: valueOnlyEntryPointFileSet(ctx, ctx.files),
    decls: [],
    consumed: new Map(),
    fuzzy: new Set(),
    reexports: new Map(),
    queue: [],
  };
}


const COMPONENT_FILE_RE = /\.(vue|svelte|astro)$/;

function processFile(state: AnalysisState, file: FileEntry): void {
  if (state.valueOnlyEntryPoints.has(file.relPath)) consume(state, file.relPath, VALUES_STAR);
  else if (state.entryPoints.has(file.relPath)) consume(state, file.relPath, STAR);
  if (state.typeEntryPoints.has(file.relPath)) consume(state, file.relPath, TYPES_STAR);
  if (isSwizzledThemeFile(state.ctx.rootDir, file.relPath)) consume(state, file.relPath, 'default');
  const isComponent = COMPONENT_FILE_RE.test(file.relPath);
  if (isComponent) {
    // Component templates reference names the script AST cannot see: be conservative and treat every identifier as a use.
    IDENT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = IDENT_RE.exec(file.content)) !== null) state.fuzzy.add(m[0]);
  }
  if (isComponent || MDX_EXTS.has(file.ext)) {
    const usage = parseUsageSourceFile(file);
    if (usage) processUsageOnly(state, file, usage);
    return;
  }
  if (!TS_LIKE.has(file.ext)) return;
  const sf = file.sourceFile ?? createSourceFileForEntry(file);
  if (!sf) return;
  const reexp: ReexportInfo = { named: [], stars: [] };
  state.reexports.set(file.relPath, reexp);
  const bindings = new Map<string, { target: string | null; internal: boolean; imported: string }>();
  const nsLocals = new Map<string, { target: string | null; internal: boolean }>();
  const topLevelKinds = new Map<string, boolean>();
  const nsMembers = new Map<string, { members: Set<string>; star: boolean }>();
  const fa: FileAnalysis = { state, file, sf, bindings, nsLocals, topLevelKinds, reexp, nsMembers };
  processStatementsFirstPass(fa);
  walkDynamic(fa);
  processNamespaceUsage(fa);
  recordExports(fa);
}

export function analyze(ctx: DetectorContext): Analysis {
  const cached = analysisCache.get(ctx);
  if (cached) return cached;
  const state = createState(ctx);
  for (const file of ctx.files) processFile(state, file);
  for (const file of ctx.usageSources ?? []) {
    const sf = parseUsageSourceFile(file);
    if (sf) processUsageOnly(state, file, sf);
  }

  while (state.queue.length > 0) {
    const [file, name] = state.queue.pop()!;
    const info = state.reexports.get(file);
    if (!info) continue;
    if (name.startsWith(TYPE_MARK)) {
      // Type-only consumption: forward it without consuming any value export.
      const typeName = name.slice(TYPE_MARK.length);
      for (const r of info.named) {
        if (typeName === STAR || r.exported === typeName) consume(state, r.target, r.orig === STAR ? TYPES_STAR : TYPE_MARK + r.orig);
      }
      for (const target of info.stars) {
        if (typeName !== 'default') consume(state, target, name);
      }
      continue;
    }
    if (name === VALUES_STAR) {
      for (const r of info.named) consume(state, r.target, r.orig === STAR ? VALUES_STAR : r.orig);
      for (const target of info.stars) consume(state, target, VALUES_STAR);
      continue;
    }
    for (const r of info.named) {
      if (name === STAR || r.exported === name) consume(state, r.target, r.orig);
    }
    for (const target of info.stars) {
      if (name === STAR) consume(state, target, STAR);
      else if (name !== 'default') consume(state, target, name);
    }
  }

  const analysis = { decls: state.decls, consumed: state.consumed, fuzzy: state.fuzzy };
  analysisCache.set(ctx, analysis);
  return analysis;
}