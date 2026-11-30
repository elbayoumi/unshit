import type TS from 'typescript';

/** Single-file component formats whose `<script>` blocks hold TS/JS. */
export const COMPONENT_EXTS = new Set(['.vue', '.svelte']);

const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const LANG_RE = /\blang\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

interface ScriptBody {
  start: number;
  end: number;
  lang: string | undefined;
}

function scriptBodies(content: string): ScriptBody[] {
  const bodies: ScriptBody[] = [];
  for (const match of content.matchAll(SCRIPT_RE)) {
    const body = match[2] ?? '';
    if (!body.trim()) continue;
    const start = (match.index ?? 0) + match[0].indexOf('>') + 1;
    const lang = LANG_RE.exec(match[1] ?? '');
    bodies.push({ start, end: start + body.length, lang: lang?.[1] ?? lang?.[2] ?? lang?.[3] });
  }
  return bodies;
}

/**
 * Blanks everything outside `<script>` bodies with spaces, keeping newlines,
 * so offsets, lines and columns in the result match the original file.
 */
export function maskComponentScripts(content: string): string | null {
  const bodies = scriptBodies(content);
  if (bodies.length === 0) return null;
  let masked = '';
  let cursor = 0;
  const blank = (text: string): string => text.replace(/[^\r\n]/g, ' ');
  for (const body of bodies) {
    masked += blank(content.slice(cursor, body.start)) + content.slice(body.start, body.end);
    cursor = body.end;
  }
  return masked + blank(content.slice(cursor));
}

/** Number of lines inside non-empty `<script>` bodies. */
export function componentScriptLineCount(content: string): number {
  let lines = 0;
  for (const body of scriptBodies(content)) {
    lines += content.slice(body.start, body.end).trim().split('\n').length;
  }
  return lines;
}

function scriptKind(ts: typeof TS, content: string): TS.ScriptKind {
  const lang = scriptBodies(content).find((body) => body.lang)?.lang?.trim().toLowerCase();
  if (lang === 'tsx') return ts.ScriptKind.TSX;
  if (lang === 'jsx') return ts.ScriptKind.JSX;
  return ts.ScriptKind.TS;
}

/**
 * Parses a component's script blocks as one source file positioned over the
 * original text; undefined for template-only components.
 */
export function createComponentSourceFile(ts: typeof TS, relPath: string, content: string): TS.SourceFile | undefined {
  const masked = maskComponentScripts(content);
  if (masked === null) return undefined;
  return ts.createSourceFile(relPath, masked, ts.ScriptTarget.Latest, true, scriptKind(ts, content));
}
