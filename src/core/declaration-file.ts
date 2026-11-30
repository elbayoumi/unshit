/** True for TypeScript declaration files in any module flavour. */
export function isDeclarationFile(relPath: string): boolean {
  return /\.d\.[cm]?ts$/.test(relPath);
}

const RUNTIME_EXTS: Record<string, string[]> = {
  '.d.ts': ['.js', '.jsx'],
  '.d.mts': ['.mjs'],
  '.d.cts': ['.cjs'],
};

/**
 * The scanned JavaScript files a declaration file describes. TypeScript resolves
 * `./x` to `x.d.ts` even though `x.js` is what actually loads, so whatever uses
 * the declaration file uses these too.
 */
export function runtimeSiblingsOf(relPath: string, fileSet: Set<string>): string[] {
  const match = /\.d\.[cm]?ts$/.exec(relPath);
  if (!match) return [];
  const stem = relPath.slice(0, match.index);
  return (RUNTIME_EXTS[match[0]] ?? []).map((ext) => stem + ext).filter((file) => fileSet.has(file));
}
