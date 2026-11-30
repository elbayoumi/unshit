import type { DetectorContext, FileEntry } from '../contracts.js';
import { packageRootDirs } from './path-literals.js';

const PUBLIC_DIR_RE = /(?:^|\/)public\//g;

/** True when the file sits under the `public/` folder directly beside a package.json. */
function isPublicAsset(relPath: string, packageRoots: Set<string>): boolean {
  for (const match of relPath.matchAll(PUBLIC_DIR_RE)) {
    // The text before `public/` is the owning folder; drop the slash the match starts with.
    if (packageRoots.has(relPath.slice(0, match.index))) return true;
  }
  return false;
}

/**
 * Files that run without anything importing them: a script with a shebang line
 * is executed directly, and a package's `public/` folder is served by URL
 * (e.g. a service worker).
 */
export function standaloneFiles(ctx: DetectorContext): Set<string> {
  const packageRoots = packageRootDirs(ctx);
  const standalone = (file: FileEntry): boolean =>
    file.content.startsWith('#!') || isPublicAsset(file.relPath, packageRoots);
  return new Set(ctx.files.filter(standalone).map((file) => file.relPath));
}
