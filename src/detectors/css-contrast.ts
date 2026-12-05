import type { Detector, FileEntry, Finding } from '../contracts.js';
import { buildLineOffsets, lineAtOffset, stripCommentsAndStringsPreserveLines, walkCssScopes } from './css-parse.js';

const MARKER = /^\/\*\s*unshit-contrast:/;
const PAIR = /^\/\*\s*unshit-contrast:\s*(text|large-text|ui)\s+(--[A-Za-z0-9_-]+)\s+(--[A-Za-z0-9_-]+)\s*\*\/$/;
const HEX = /^#([\da-f]{3}|[\da-f]{6}|[\da-f]{3}f|[\da-f]{6}ff)$/i;
const DECLARATION = /^\s*(--[A-Za-z0-9_-]+)\s*:/;

type Declaration = { endOffset: number; value: string };
type Annotation = { offset: number; text: string };

function luminance(value: string): number | undefined {
  const match = HEX.exec(value);
  if (!match) return undefined;
  const hex = match[1]!;
  const channels = hex.length <= 4 ? [...hex.slice(0, 3)].map((digit) => digit + digit)
    : [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6)];
  const [red, green, blue] = channels.map((channel) => {
    const s = parseInt(channel, 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function collectDeclarations(masked: string, source: string, offset: number): Map<string, Declaration[]> {
  const declarations = new Map<string, Declaration[]>();
  let parens = 0;
  let start = 0;
  for (let i = 0; i <= masked.length; i++) {
    const ch = masked[i];
    if (ch === '(') parens++;
    if (ch === ')') parens--;
    if (parens !== 0 || (ch !== ';' && i !== masked.length)) continue;
    const entry = masked.slice(start, i);
    const match = DECLARATION.exec(entry);
    if (match) {
      const name = match[1]!;
      const raw = source.slice(offset + start + match[0].length, offset + i);
      const item = {
        endOffset: offset + start + match[0].length + raw.trimEnd().length,
        value: raw.trim(),
      };
      declarations.set(name, [...(declarations.get(name) ?? []), item]);
    }
    start = i + 1;
  }
  return declarations;
}

function assess(file: FileEntry): Finding[] {
  if (file.ext !== '.css' || !file.content.includes('unshit-contrast:')) return [];
  const annotations: Annotation[] = [];
  const clean = stripCommentsAndStringsPreserveLines(file.content, false, (offset, end) => {
    const text = file.content.slice(offset, end);
    if (MARKER.test(text)) annotations.push({ offset, text });
  });
  const offsets = buildLineOffsets(clean);
  const findings: Finding[] = [];
  let next = 0;
  function add(severity: 'info' | 'warn', offset: number, message: string, evidence: string, endOffset?: number) {
    const line = lineAtOffset(offsets, offset);
    const span = { line, column: offset - offsets[line - 1]! + 1 };
    findings.push({
      ruleId: 'css/contrast', category: 'css', tier: 'structural', fixability: 'manual', confidence: 1,
      file: file.relPath, severity,
      span: endOffset === undefined ? span : { ...span, endLine: lineAtOffset(offsets, endOffset) },
      message, evidence,
    });
  }
  const unsupported = (annotation: Annotation, reason: string) => {
    add('info', annotation.offset, `Contrast not assessed: ${reason}.`, annotation.text);
  };
  walkCssScopes(clean, () => {}, (block, start, scopes) => {
    while (annotations[next] && annotations[next]!.offset < start) {
      unsupported(annotations[next++]!, 'annotation is not inside a flat CSS declaration block');
    }
    if (!annotations[next] || annotations[next]!.offset >= start + block.length) return;
    const flat = scopes.at(-1)?.startsWith('RULE:') && scopes.filter((item) => item.startsWith('RULE:')).length === 1;
    const declarations = flat ? collectDeclarations(block, file.content, start) : new Map<string, Declaration[]>();
    while (annotations[next] && annotations[next]!.offset < start + block.length) {
      const annotation = annotations[next++]!;
      if (!flat) {
        unsupported(annotation, 'annotation is not inside a flat CSS declaration block');
        continue;
      }
      const pair = PAIR.exec(annotation.text);
      if (!pair) {
        unsupported(annotation, 'expected text, large-text or ui followed by foreground and background custom properties');
        continue;
      }
      const role = pair[1]!;
      const fgName = pair[2]!;
      const bgName = pair[3]!;
      const fg = declarations.get(fgName);
      const bg = declarations.get(bgName);
      if (fg?.length !== 1 || bg?.length !== 1) {
        unsupported(annotation, 'foreground and background must each be defined exactly once in the same block');
        continue;
      }
      const foreground = fg[0]!;
      const background = bg[0]!;
      const a = luminance(foreground.value);
      const b = luminance(background.value);
      if (a === undefined || b === undefined) {
        unsupported(annotation, 'both values must be opaque sRGB hex colors');
        continue;
      }
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const threshold = role === 'text' ? 4.5 : 3;
      if (ratio >= threshold) continue;
      add('warn', annotation.offset,
        `${role} contrast ${ratio.toFixed(2)}:1 is below WCAG AA ${threshold}:1 (compared before rounding).`,
        `${fgName} ${foreground.value} on ${bgName} ${background.value}`,
        Math.max(annotation.offset, foreground.endOffset, background.endOffset));
    }
  });
  while (annotations[next]) unsupported(annotations[next++]!, 'annotation is not inside a flat CSS declaration block');
  return findings;
}

export const cssContrastDetector: Detector = {
  id: 'css/contrast',
  category: 'css',
  tier: 'structural',
  severity: 'warn',
  description: 'Checks explicitly annotated pairs of opaque CSS color tokens against WCAG AA contrast.',
  detect: ({ files }) => files.flatMap(assess),
};
