import type { Detector, DetectorContext, FileEntry, Finding } from '../contracts.js';
import {
  COMPONENT_STYLE_EXTS,
  CSS_EXTS,
  CUSTOM_PROPERTY_DEFINITION_RE,
  HARDCODED_COLOR_RES,
  buildLineOffsets,
  extractComponentStyles,
  findParenEnd,
  isExemptImportantContext,
  lineAtOffset,
  maskColorExemptFunctions,
  maskCustomPropertyValues,
  maskNestedBlocks,
  maskUrlFunctions,
  normalizeColor,
  stripCommentsAndStringsPreserveLines,
  walkCssScopes,
} from './css-parse.js';
import { maskColorlessColorCalls } from './css-color.js';
import { expandSelectorChain } from './css-nesting.js';

export const cssNoImportantDetector: Detector = {
  id: 'css/no-important',
  category: 'css',
  tier: 'structural',
  severity: 'warn',
  description: 'Flags `!important` overrides in stylesheets (exempting [hidden], .sr-only, print, reduced-motion).',
  detect(ctx: DetectorContext): Finding[] {
    const findings: Finding[] = [];
    for (const file of ctx.files) {
      if (!CSS_EXTS.has(file.ext)) continue;
      const clean = stripCommentsAndStringsPreserveLines(file.content, file.ext === '.scss');
      const offsets = buildLineOffsets(clean);
      const re = /!\s*important\b/gi;

      walkCssScopes(
        clean,
        () => {},
        (blockText, blockStart, scopeStack) => {
          if (isExemptImportantContext(scopeStack)) return;
          re.lastIndex = 0;
          let match: RegExpExecArray | null;
          while ((match = re.exec(blockText)) !== null) {
            const absOffset = blockStart + match.index;
            const lineNum = lineAtOffset(offsets, absOffset);
            const lineStart = offsets[lineNum - 1] ?? 0;
            findings.push({
              ruleId: this.id,
              category: this.category,
              tier: this.tier,
              severity: this.severity,
              fixability: 'ai',
              confidence: 0.99,
              file: file.relPath,
              span: { line: lineNum, column: absOffset - lineStart + 1 },
              message: 'Avoid `!important`; use CSS cascade order or `@layer` instead.',
              evidence: (file.lines[lineNum - 1] ?? '').trim().slice(0, 100),
            });
          }
        },
      );
    }
    return findings;
  },
};


/**
 * Components whose `<style>` blocks `css/design-drift` reads when
 * `scanComponentStyles` is on. `.vue` and `.svelte` arrive in `files` when
 * `include` scans them; `.astro` is not in the default `include`, so it arrives
 * through `usageSources`, which is where components outside `include` are read.
 */
function componentStyles(ctx: DetectorContext): Array<{ file: FileEntry; clean: string }> {
  const out: Array<{ file: FileEntry; clean: string }> = [];
  const seen = new Set<string>();
  for (const file of [...ctx.files, ...(ctx.usageSources ?? [])]) {
    if (!COMPONENT_STYLE_EXTS.has(file.ext) || seen.has(file.relPath)) continue;
    seen.add(file.relPath);
    const clean = extractComponentStyles(file.content);
    if (clean !== null) out.push({ file, clean });
  }
  return out;
}

export const cssDesignDriftDetector: Detector = {
  id: 'css/design-drift',
  category: 'css',
  tier: 'structural',
  severity: 'info',
  description: 'Flags hardcoded colors in declarations when design tokens exist (skipping :root, token definitions, url(), and var() fallbacks). With `scanComponentStyles`, it also reads `<style>` blocks in .vue/.svelte/.astro files.',
  detect(ctx: DetectorContext): Finding[] {
    const stylesheets = ctx.files
      .filter((file) => CSS_EXTS.has(file.ext))
      .map((file) => ({ file, clean: stripCommentsAndStringsPreserveLines(file.content, file.ext === '.scss') }));
    const tokenByColor = new Map<string, string>();
    let definitionCount = 0;

    for (const { clean } of stylesheets) {
      const re = new RegExp(CUSTOM_PROPERTY_DEFINITION_RE);
      let match: RegExpExecArray | null;
      while ((match = re.exec(clean)) !== null) {
        definitionCount++;
        const normalized = normalizeColor(match[2] ?? '');
        if (normalized && !tokenByColor.has(normalized)) {
          tokenByColor.set(normalized, `--${match[1]}`);
        }
      }
    }
    if (definitionCount === 0) return [];

    // Component `<style>` blocks are read, never used as token definitions: the
    // token map stays the stylesheets' `--x: value` declarations, so opting in
    // adds findings in components and changes none in `.css`/`.scss` files.
    const targets = ctx.config.scanComponentStyles ? [...stylesheets, ...componentStyles(ctx)] : stylesheets;

    const findings: Finding[] = [];
    const seen = new Set<string>();
    for (const { file, clean } of targets) {
      const offsets = buildLineOffsets(clean);

      walkCssScopes(
        clean,
        () => {},
        (blockText, blockStart, scopeStack) => {
          if (scopeStack.some((entry) => entry.startsWith('RULE:') && /:root\b/i.test(entry.slice(5)))) return;

          const base = maskCustomPropertyValues(maskNestedBlocks(blockText));
          // `keepVars` retains var() contents so rgb()/rgba()/hsl()/hsla() calls
          // built only from var()/env()/calc-with-var channels are not hardcoded.
          const keepVars = maskUrlFunctions(base);
          const scannable = maskColorlessColorCalls(maskColorExemptFunctions(base), keepVars);
          for (const re of HARDCODED_COLOR_RES) {
            re.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = re.exec(scannable)) !== null) {
              const absOffset = blockStart + match.index;
              const key = `${file.relPath}:${absOffset}`;
              if (seen.has(key)) continue;
              seen.add(key);

              const color = match[0];
              const token = tokenByColor.get(normalizeColor(color));
              const hint = token ? ` (use var(${token}))` : '';
              const lineNum = lineAtOffset(offsets, absOffset);
              const lineStart = offsets[lineNum - 1] ?? 0;
              findings.push({
                ruleId: this.id,
                category: this.category,
                tier: this.tier,
                severity: this.severity,
                fixability: 'ai',
                confidence: 0.9,
                file: file.relPath,
                span: { line: lineNum, column: absOffset - lineStart + 1 },
                message: `Hardcoded color \`${color}\`${hint}.`,
                evidence: (file.lines[lineNum - 1] ?? '').trim().slice(0, 100),
              });
            }
          }
        },
      );
    }
    return findings;
  },
};

export const cssDuplicateSelectorDetector: Detector = {
  id: 'css/duplicate-selector',
  category: 'css',
  tier: 'structural',
  severity: 'info',
  description: 'Flags CSS selectors defined multiple times in the same file and at-rule scope (skipping @keyframes).',
  detect(ctx: DetectorContext): Finding[] {
    const seen = new Map<string, { file: string; line: number; selector: string }[]>();

    for (const file of ctx.files) {
      if (!CSS_EXTS.has(file.ext)) continue;
      const clean = stripCommentsAndStringsPreserveLines(file.content, file.ext === '.scss');
      const offsets = buildLineOffsets(clean);

      walkCssScopes(clean, (header, scopeStack, selectorStart) => {
        const insideKeyframes = scopeStack.some((s) => /^@(-webkit-|-moz-)?keyframes\b/i.test(s));
        if (insideKeyframes) return;
        const atRuleScopeKey = scopeStack
          .filter((s) => !s.startsWith('RULE:'))
          .join(' > ');
        if (/^(:root|:host(\(.*\))?|html|body|\*)$/i.test(header.trim())) return;
        const ancestors = scopeStack.filter((s) => s.startsWith('RULE:')).map((s) => s.slice(5));
        // Expand `&` through the whole ancestor chain; when that is not safe, keep the
        // raw header keyed by the full scope stack so unrelated nested rules never collide.
        const expanded = ancestors.length > 0 ? expandSelectorChain(ancestors, header) : [header];
        const headersToRecord = expanded ?? [`${scopeStack.join(' > ')} > ${header}`];
        const lineNum = lineAtOffset(offsets, selectorStart);
        for (const h of headersToRecord) {
          const mapKey = `${file.relPath}::${atRuleScopeKey}::${h}`;
          const list = seen.get(mapKey) ?? [];
          list.push({ file: file.relPath, line: lineNum, selector: header });
          seen.set(mapKey, list);
        }
      });
    }

    const findings: Finding[] = [];
    for (const occurrences of seen.values()) {
      if (occurrences.length < 2) continue;
      const first = occurrences[0]!;
      for (let i = 1; i < occurrences.length; i++) {
        const dup = occurrences[i]!;
        findings.push({
          ruleId: this.id,
          category: this.category,
          tier: this.tier,
          severity: this.severity,
          fixability: 'ai',
          confidence: 0.88,
          file: dup.file,
          span: { line: dup.line, column: 1 },
          message: `Duplicate CSS selector \`${dup.selector}\` (also defined at ${first.file}:${first.line}).`,
          evidence: dup.selector,
        });
      }
    }
    return findings;
  },
};

// `var(--token, fallback)` where `--token` is never defined anywhere in the
// project's stylesheets: the fallback always renders, so the token silently
// does nothing. A fallback on a defined token is fine and stays quiet.
function firstTopLevelComma(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) return i;
  }
  return -1;
}

function collectDefinedTokens(targets: Array<{ clean: string }>, runtimeTokens: string[] | undefined): Set<string> {
  const defined = new Set<string>();
  for (const { clean } of targets) {
    const re = new RegExp(CUSTOM_PROPERTY_DEFINITION_RE);
    let match: RegExpExecArray | null;
    while ((match = re.exec(clean)) !== null) defined.add(`--${match[1]}`);
  }
  for (const token of runtimeTokens ?? []) defined.add(token.startsWith('--') ? token : `--${token}`);
  return defined;
}

interface UndefinedTokenUse {
  offset: number;
  name: string;
}

function findUndefinedTokenUses(clean: string, defined: Set<string>): UndefinedTokenUse[] {
  const uses: UndefinedTokenUse[] = [];
  const re = /\bvar\(/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(clean)) !== null) {
    const open = match.index + match[0].length - 1;
    const close = findParenEnd(clean, open);
    const inner = clean.slice(open + 1, close < 0 ? clean.length : close);
    const comma = firstTopLevelComma(inner);
    if (comma < 0) continue;
    const name = inner.slice(0, comma).trim();
    if (!name.startsWith('--') || defined.has(name)) continue;
    // A fallback is what makes the mistake silent; `var(--x)` alone fails visibly.
    if (inner.slice(comma + 1).trim() === '') continue;
    uses.push({ offset: match.index, name });
  }
  return uses;
}

export const cssUndefinedTokenDetector: Detector = {
  id: 'css/undefined-token',
  category: 'css',
  tier: 'structural',
  // Needs every stylesheet to know which custom properties exist.
  scope: 'project',
  severity: 'warn',
  description: 'Flags `var(--token, fallback)` whose custom property is never defined, so the fallback always renders (skips `runtimeTokens`). With `scanComponentStyles`, it also reads `<style>` blocks in .vue/.svelte/.astro files.',
  detect(ctx: DetectorContext): Finding[] {
    const stylesheets = ctx.files
      .filter((file) => CSS_EXTS.has(file.ext))
      .map((file) => ({ file, clean: stripCommentsAndStringsPreserveLines(file.content, file.ext === '.scss') }));
    if (stylesheets.length === 0) return [];

    // Component `<style>` blocks are read only when asked for, the same way
    // `css/design-drift` treats them: with `scanComponentStyles` off, findings
    // in `.css`/`.scss` do not change. A token declared only inside a component
    // therefore needs the setting on to count as defined.
    const targets = ctx.config.scanComponentStyles ? [...stylesheets, ...componentStyles(ctx)] : stylesheets;
    const defined = collectDefinedTokens(targets, ctx.config.runtimeTokens);
    // With nothing defined anywhere there is no missing definition to report.
    if (defined.size === 0) return [];

    const findings: Finding[] = [];
    for (const { file, clean } of targets) {
      const offsets = buildLineOffsets(clean);
      for (const use of findUndefinedTokenUses(clean, defined)) {
        const lineNum = lineAtOffset(offsets, use.offset);
        const lineStart = offsets[lineNum - 1] ?? 0;
        findings.push({
          ruleId: this.id,
          category: this.category,
          tier: this.tier,
          severity: this.severity,
          fixability: 'manual',
          confidence: 0.95,
          file: file.relPath,
          span: { line: lineNum, column: use.offset - lineStart + 1 },
          message: `\`var(${use.name}, …)\` always uses its fallback because \`${use.name}\` is never defined.`,
          evidence: (file.lines[lineNum - 1] ?? '').trim().slice(0, 100),
        });
      }
    }
    return findings;
  },
};
