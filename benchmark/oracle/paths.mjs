// Path-reference resolution for the independent text oracle.
//
// Recovers, from raw file text, repo-relative targets that point at a corpus
// file, WITHOUT any module-resolution knowledge of unshit and WITHOUT reading
// node_modules. Nothing here imports src/ or dist/.
//
// Two precise evidence shapes are recognised (no basename-only matching):
//
//   1. Path tokens (`a/b`, `./a`, `a/b.js`, `name=a/b`, `--flag` stripped)
//      resolved against the directory of the file that mentions them. This
//      makes `src/index.js` inside a NESTED package.json mean
//      `<pkgDir>/src/index.js`, and a package.json `name=path` entry
//      (e.g. esbuild `name=path`) resolve to a real source file.
//
//   2. Paths assembled from several string arguments in a `path.join` /
//      `path.resolve` call whose base is explicitly `__dirname` or
//      `import.meta.dirname`, i.e. the referencing file's own directory, then
//      normalised (`.` / `..` folded). `path.join` keeps join semantics;
//      `path.resolve` lets a later absolute segment reset the base.
//
// A reference only counts when the normalised result equals an existing
// corpus path; we never match a bare basename.

import { posix as posixPath } from 'node:path';
import { toPosix, KNOWN_EXT, lineStarts, lineAt, evidence } from './util.mjs';

// `path.join(...)` / `path.resolve(...)`, incl. `path.posix` / `path.win32`.
// No nested parentheses inside the argument list (see LIMITATIONS).
const PATH_CALL_RE = /\bpath\s*\.\s*(?:posix\s*\.\s*|win32\s*\.\s*)?(join|resolve)\s*\(([^()]*)\)/g;
// Explicit referencing-directory base: `__dirname` or `import.meta.dirname`.
const DIRNAME_BASE_SRC = '__dirname|import\\s*\\.\\s*meta\\s*\\.\\s*dirname';
// `const X = __dirname` / `const X = import.meta.dirname` aliases.
const DIRNAME_ALIAS_RE = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:__dirname|import\s*\.\s*meta\s*\.\s*dirname)\s*;?/g;
// Single- or double-quoted strings and plain template literals (no `${}`).
const STRING_SRC = `'(?:\\\\.|[^'\\\\])*'|"(?:\\\\.|[^"\\\\])*"|\`(?:\\\\.|[^\`\\\\])*\``;
const STRING_ARG_RE = new RegExp(STRING_SRC, 'g');
// Split raw text into candidate tokens.
const LINE_SEP_RE = /[\s'"`=,;(){}[\]]+/;
// `name=value` entry-name prefix (esbuild `name=path`); rejects `--flag=`.
const NAME_EQ_RE = /^(?!-)(?:[A-Za-z_$][\w$-]*)=/;

function unescapeString(raw) {
  return raw.replace(/\\(.)/g, (_, ch) => {
    if (ch === 'n') return '\n';
    if (ch === 't') return '\t';
    if (ch === 'r') return '\r';
    return ch;
  });
}

// The literal segments of `BASE, 'a', 'b'`, or null unless the base comes first
// and EVERY other argument is a string literal: one unknown segment makes the
// whole path unknown, so it must not be skipped.
function literalSegments(argStr, aliases) {
  const base = [DIRNAME_BASE_SRC, ...aliases.map(escapeReLocal)].join('|');
  const shape = new RegExp(`^\\s*(?:${base})\\s*((?:,\\s*(?:${STRING_SRC})\\s*)+),?\\s*$`);
  const m = shape.exec(argStr);
  if (!m) return null;
  const segments = (m[1].match(STRING_ARG_RE) ?? []).map((quoted) => quoted.slice(1, -1));
  if (segments.some((raw) => raw.includes('${'))) return null;
  return segments.map(unescapeString);
}

function dirOf(relFile) {
  const d = posixPath.dirname(toPosix(relFile));
  return d === '.' ? '' : d;
}

function rootAbsOf(project) {
  return posixPath.normalize(toPosix(project.root ?? '.')).replace(/\/+$/, '');
}

function absToRepoRel(rootAbs, abs) {
  const rel = posixPath.relative(rootAbs, posixPath.normalize(abs));
  if (!rel || rel.startsWith('..') || posixPath.isAbsolute(rel)) return null;
  return rel.replace(/^\.\//, '');
}

// `path.join` semantics (no reset on `/`) for join; reset on `/` for resolve.
function repoRelFromSegments(rootAbs, baseDirRel, kind, segments) {
  if (segments.length === 0) return null;
  const baseAbs = posixPath.join(rootAbs, toPosix(baseDirRel));
  const cleaned = segments.map((s) => toPosix(String(s)));
  const abs = kind === 'resolve' ? posixPath.resolve(baseAbs, ...cleaned) : posixPath.join(baseAbs, ...cleaned);
  return absToRepoRel(rootAbs, abs);
}

function repoRelFromToken(rootAbs, baseDirRel, token) {
  let t = token.trim();
  if (!t) return null;
  if (t.startsWith('-') || t.startsWith('#') || t.includes('://')) return null;
  // esbuild `name=path`: drop the entry-name; never strip `--flag=`.
  t = t.replace(NAME_EQ_RE, '');
  if (!t) return null;
  const baseAbs = posixPath.join(rootAbs, toPosix(baseDirRel));
  return absToRepoRel(rootAbs, posixPath.resolve(baseAbs, toPosix(t)));
}

function isPathlike(t) {
  if (!t || t.length < 2) return false;
  if (t.startsWith('-') || t.startsWith('#') || t.includes('://')) return false;
  if (t.startsWith('@')) return false; // npm scope, not a file
  const body = t.replace(NAME_EQ_RE, '');
  if (!body || body.length < 2) return false;
  if (body.includes('/') || body.includes('\\')) return true;
  if (body.startsWith('.')) return true;
  return KNOWN_EXT.some((ext) => body.toLowerCase().endsWith(ext));
}

function lineTextAt(text, starts, index) {
  const lineNo = lineAt(starts, index);
  const lines = text.split('\n');
  return { line: lineNo, text: (lines[lineNo - 1] ?? '').trim() };
}

function dirnameAliases(text) {
  const names = [];
  DIRNAME_ALIAS_RE.lastIndex = 0;
  let m;
  while ((m = DIRNAME_ALIAS_RE.exec(text)) !== null) names.push(m[1]);
  return names;
}

function escapeReLocal(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// shape 2: `path.join(...)` / `path.resolve(...)` with a `__dirname` base.
function scanJoinedPaths(f, ctx) {
  const aliases = dirnameAliases(f.text);
  PATH_CALL_RE.lastIndex = 0;
  let m;
  while ((m = PATH_CALL_RE.exec(f.text)) !== null) {
    const segments = literalSegments(m[2], aliases);
    if (!segments) continue; // base or a segment not provable
    const rel = repoRelFromSegments(ctx.rootAbs, ctx.baseDir, m[1], segments);
    if (rel === ctx.target && ctx.byPath.has(rel)) {
      const { line, text } = lineTextAt(f.text, ctx.starts, m.index);
      ctx.push(f.path, line, text);
    }
  }
}

// shape 1: plain path tokens, incl. `name=value`, per line.
function scanLineTokens(f, ctx) {
  const lines = f.text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    for (const piece of lines[i].split(LINE_SEP_RE)) {
      if (!piece || !isPathlike(piece)) continue;
      const rel = repoRelFromToken(ctx.rootAbs, ctx.baseDir, piece);
      if (rel === ctx.target && ctx.byPath.has(rel)) ctx.push(f.path, i + 1, lines[i].trim());
    }
  }
}

/**
 * Scan `project` for textual references that resolve to `findingFile`.
 * Returns oracle `evidence(file, line, text)` records. Excludes the file
 * itself, documentation and lockfiles. Pure text; never reads node_modules.
 */
export function resolvedPathReferences(project, findingFile) {
  const target = toPosix(findingFile);
  const rootAbs = rootAbsOf(project);
  const refs = [];
  const seen = new Set();
  const push = (file, line, text) => {
    const key = `${file}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(evidence(file, line, text));
  };

  for (const f of project.files) {
    if (toPosix(f.path) === target) continue;
    if (f.category === 'doc' || f.category === 'lock') continue;
    const ctx = {
      target, rootAbs, baseDir: dirOf(f.path), starts: lineStarts(f.text),
      byPath: project.byPath, push,
    };
    scanJoinedPaths(f, ctx);
    // Plain-token resolution is only sound where the base directory is known:
    // a package.json's `scripts` run in, `main`/`bin` resolve in, and
    // `name=path` entries belong to that manifest's own directory. A bare
    // `src/index.js` string in ordinary source resolves against `cwd`, which
    // we cannot prove; `path.join(__dirname, ...)` (scanJoinedPaths) is the
    // precise way such code is evidence. Shell scripts similarly have no
    // provable base.
    if (f.category === 'package') scanLineTokens(f, ctx);
  }

  return refs;
}
