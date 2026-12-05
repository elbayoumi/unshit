import type ts from 'typescript';
import type { FileEntry } from '../contracts.js';
import { createSourceFileForEntry } from '../walker.js';
import { COMPONENT_EXTS, MDX_EXTS } from './import-graph/constants.js';
import { extractScriptBlocks } from './import-graph/ts.js';

/**
 * Every parsed source in a file. Components and MDX are read block by block,
 * which also covers `<script src>` references and Astro frontmatter.
 */
export function sourceFilesOf(file: FileEntry): ts.SourceFile[] {
  if (COMPONENT_EXTS.has(file.ext) || MDX_EXTS.has(file.ext)) {
    return extractScriptBlocks(file).map((block) => block.sourceFile);
  }
  const sourceFile = file.sourceFile ?? createSourceFileForEntry(file);
  return sourceFile ? [sourceFile] : [];
}
