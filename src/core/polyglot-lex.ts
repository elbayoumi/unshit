function blankKeepNewlines(out: string[], i: number, content: string): void {
  if (content[i] !== '\n') out[i] = ' ';
}

function skipLineComment(content: string, out: string[], i: number): number {
  let j = i;
  while (j < content.length && content[j] !== '\n') { out[j] = ' '; j++; }
  return j;
}

function skipBlockComment(content: string, out: string[], i: number): number {
  out[i] = ' '; out[i + 1] = ' ';
  let j = i + 2;
  let depth = 1;
  while (j < content.length && depth > 0) {
    if (content[j] === '/' && content[j + 1] === '*') { out[j] = ' '; out[j + 1] = ' '; j += 2; depth++; continue; }
    if (content[j] === '*' && content[j + 1] === '/') { out[j] = ' '; out[j + 1] = ' '; j += 2; depth--; continue; }
    blankKeepNewlines(out, j, content);
    j++;
  }
  return j;
}

function skipRustCharLiteral(content: string, out: string[], i: number): number | null {
  if (i + 2 < content.length && content[i + 2] === "'") {
    out[i] = out[i + 1] = out[i + 2] = ' ';
    return i + 3;
  }
  if (i + 3 < content.length && content[i + 1] === '\\' && content[i + 3] === "'") {
    out[i] = out[i + 1] = out[i + 2] = out[i + 3] = ' ';
    return i + 4;
  }
  return null;
}

function skipTripleQuotedString(content: string, out: string[], i: number, q: string): number {
  out[i] = out[i + 1] = out[i + 2] = ' ';
  let j = i + 3;
  while (j < content.length) {
    if (content[j] === '\\' && j + 1 < content.length) {
      blankKeepNewlines(out, j, content);
      blankKeepNewlines(out, j + 1, content);
      j += 2;
      continue;
    }
    if (content[j] === q && content[j + 1] === q && content[j + 2] === q) {
      out[j] = out[j + 1] = out[j + 2] = ' ';
      return j + 3;
    }
    blankKeepNewlines(out, j, content);
    j++;
  }
  return j;
}

function skipQuotedString(content: string, out: string[], i: number, q: string): number {
  out[i] = ' ';
  let j = i + 1;
  while (j < content.length) {
    const ch = content[j]!;
    if (ch === '\n') break;
    if (ch === '\\' && j + 1 < content.length) {
      blankKeepNewlines(out, j, content);
      blankKeepNewlines(out, j + 1, content);
      j += 2;
      continue;
    }
    out[j] = ' ';
    j++;
    if (ch === q) break;
  }
  return j;
}

const IDENTIFIER_CHAR_RE = /[\w$]/;

/** A raw string literal: `r'…'`, `r"…"` or the triple-quoted form, never an identifier ending in `r`. */
function isRawStringStart(content: string, i: number): boolean {
  if (content[i] !== 'r') return false;
  const quote = content[i + 1];
  if (quote !== '"' && quote !== "'") return false;
  const previous = i > 0 ? content[i - 1] : undefined;
  return previous === undefined || !IDENTIFIER_CHAR_RE.test(previous);
}

/**
 * Skips a raw string, where a backslash is an ordinary character: `r'''ends with a backslash\'''`
 * closes at those quotes, so what follows is code and must not stay masked.
 */
function skipRawString(content: string, out: string[], i: number): number {
  const quote = content[i + 1]!;
  out[i] = ' ';
  let j = i + 1;
  const triple = content[j + 1] === quote && content[j + 2] === quote;
  const opener = triple ? 3 : 1;
  for (let k = 0; k < opener; k++) out[j + k] = ' ';
  j += opener;
  while (j < content.length) {
    if (content[j] === quote) {
      if (!triple) { out[j] = ' '; return j + 1; }
      if (content[j + 1] === quote && content[j + 2] === quote) {
        out[j] = out[j + 1] = out[j + 2] = ' ';
        return j + 3;
      }
    }
    if (!triple && content[j] === '\n') return j;
    blankKeepNewlines(out, j, content);
    j++;
  }
  return j;
}

function skipStringLike(lang: 'rust' | 'dart' | 'python', content: string, out: string[], i: number, c: string): number {
  if (lang === 'rust' && c === "'") {
    const next = skipRustCharLiteral(content, out, i);
    return next ?? i + 1;
  }
  if (lang !== 'rust' && content[i + 1] === c && content[i + 2] === c) {
    return skipTripleQuotedString(content, out, i, c);
  }
  return skipQuotedString(content, out, i, c);
}

/**
 * Masks comments and string literals with spaces while preserving line and column offsets.
 */
export function maskCommentsAndStrings(lang: 'rust' | 'dart' | 'python', content: string): string {
  const out = content.split('');
  let i = 0;
  while (i < content.length) {
    const c = content[i] ?? '';
    const next = content[i + 1] ?? '';
    if ((lang === 'rust' || lang === 'dart') && c === '/' && next === '/') { i = skipLineComment(content, out, i); continue; }
    if (lang === 'python' && c === '#') { i = skipLineComment(content, out, i); continue; }
    if ((lang === 'rust' || lang === 'dart') && c === '/' && next === '*') { i = skipBlockComment(content, out, i); continue; }
    if (isRawStringStart(content, i)) { i = skipRawString(content, out, i); continue; }
    if (c === '"' || c === "'") { i = skipStringLike(lang, content, out, i, c); continue; }
    i++;
  }
  return out.join('');
}
