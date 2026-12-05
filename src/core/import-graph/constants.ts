export const TS_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
export const COMPONENT_EXTS = new Set(['.vue', '.svelte', '.astro']);
export const MDX_EXTS = new Set(['.mdx', '.md']);
export const DOCUSAURUS_CONFIG_NAMES = [
  'docusaurus.config.js',
  'docusaurus.config.ts',
  'docusaurus.config.mjs',
  'docusaurus.config.cjs',
  'docusaurus.config.mts',
  'docusaurus.config.cts',
];
export const TS_SUFFIXES = [
  '', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro',
  '/index.ts', '/index.tsx', '/index.mts', '/index.cts', '/index.js', '/index.jsx', '/index.mjs', '/index.cjs',
  '/index.vue', '/index.svelte', '/index.astro',
];
export const JS_EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs']);
export const NON_GRAPHABLE_RE = /\.(?:svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|eot|json|html|md|txt|css|scss|less)$/i;
export const VITE_SOURCE_ROOTS = ['src', 'resources/js', 'resources/ts', 'app/javascript'];
export const RUST_SUFFIXES = ['', '.rs', '/mod.rs'];
export const RUST_USE_PREFIXES = new Set(['crate', 'super', 'self']);
export const RUST_MOD_RE = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*;/;
export const RUST_USE_RE = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?use\s+(.+)$/;


/**
 * Extensions whose imports the import graph parses. `structure` reports
 * coverage against this set, so a language is "graphed" only when a parser
 * for it exists here.
 */
export const GRAPHED_EXTS = new Set<string>([
  ...TS_EXTS, ...COMPONENT_EXTS, '.mdx', '.py', '.rs', '.dart',
]);
