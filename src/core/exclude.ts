/**
 * Matches one directory entry against `config.exclude`. An exclude with a `/`
 * is a root-relative path prefix; a leading `/` only anchors it to the root
 * (`/storage` excludes `storage/` but not `src/lib/storage/`). Any other
 * exclude matches an entry name at any depth.
 */
export function matchesExclude(rel: string, name: string, excludes: string[]): boolean {
  return excludes.some((raw) => {
    if (!raw.includes('/')) return name === raw;
    const exclude = raw.replace(/^\/+/, '').replace(/\/+$/, '');
    return exclude.length > 0 && (rel === exclude || rel.startsWith(`${exclude}/`));
  });
}

/** True when a root-relative file path, or any directory above it, is excluded. */
export function isPathExcluded(relPath: string, excludes: string[]): boolean {
  const segments = relPath.split(/[\\/]/);
  return segments.some((name, i) => matchesExclude(segments.slice(0, i + 1).join('/'), name, excludes));
}
