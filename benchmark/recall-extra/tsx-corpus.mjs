// Deterministic, offline React/TSX mini-corpus for recall-extra.
//
// The public corpora (hono, zod, execa, ...) contain no TSX/JSX, so
// react/god-file was previously unmeasurable. This generator writes a small
// but realistic React project into a caller-owned temp directory. It uses only
// node: builtins and one of the benchmark's existing seeded PRNGs; it never
// downloads anything and never touches the public corpora.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mulberry32 } from '../recall/lib.mjs';

export const TSX_PROJECT_NAME = 'synthetic-tsx';
export const DEFAULT_COMPONENT_COUNT = 40;

const COMPONENT_NAMES = [
  'UserAvatar', 'DataTable', 'SearchBar', 'NavMenu', 'ProfileCard', 'ToastStack', 'ModalDialog', 'FileUploader',
  'DatePicker', 'TagInput', 'ChartPanel', 'FilterGroup', 'Pagination', 'Breadcrumbs', 'StatusBadge', 'CommentThread',
  'NotificationList', 'FormField', 'ToggleSwitch', 'ProgressTracker', 'SidebarNav', 'MetricTile', 'TimelineView',
  'CalendarGrid', 'CommandPalette', 'KanbanBoard', 'RatingStars', 'ColorSwatch', 'LanguageSelect', 'ThemeSwitcher',
  'CodeViewer', 'MarkdownPreview', 'ActivityFeed', 'InvoiceTable', 'CheckoutSummary', 'LoginForm', 'TeamRoster',
  'ProjectCard', 'ResourceList', 'HelpDrawer',
];

const LABELS = [
  'Users', 'Reports', 'Search', 'Navigation', 'Profiles', 'Alerts', 'Dialogs', 'Uploads',
  'Dates', 'Tags', 'Metrics', 'Filters', 'Pages', 'Paths', 'States', 'Comments',
  'Inbox', 'Forms', 'Settings', 'Progress', 'Sidebar', 'Totals', 'History', 'Schedule',
  'Commands', 'Boards', 'Ratings', 'Colors', 'Languages', 'Themes', 'Code', 'Documents',
  'Activity', 'Invoices', 'Checkout', 'Access', 'Teams', 'Projects', 'Assets', 'Support',
];

const THEMES = ['surface', 'panel-dark', 'card-accent', 'list-view', 'compact'];

function componentSource(name, label, theme, pageSize, emptyAt) {
  return [
    `import { useCallback, useEffect, useMemo, useState } from 'react';`,
    `import { formatLabel } from '../format.js';`,
    ``,
    `export interface ${name}Props {`,
    `  title: string;`,
    `  items?: string[];`,
    `  onSelect?: (value: string) => void;`,
    `}`,
    ``,
    `export function ${name}({ title, items = [], onSelect }: ${name}Props) {`,
    `  const [selected, setSelected] = useState<string | null>(null);`,
    `  const [query, setQuery] = useState('');`,
    `  const [open, setOpen] = useState(true);`,
    `  const visible = useMemo(() => items.filter((item) => item.toLowerCase().includes(query.toLowerCase())), [items, query]);`,
    `  const handleSelect = useCallback((value: string) => { setSelected(value); onSelect?.(value); }, [onSelect]);`,
    `  useEffect(() => { setOpen(items.length > ${emptyAt}); }, [items.length]);`,
    ``,
    `  return (`,
    `    <section className="${theme} component" data-open={open}>`,
    `      <header>`,
    `        <h2>{formatLabel(title)}</h2>`,
    `        <span className="badge">${label} · {items.length}</span>`,
    `      </header>`,
    `      <input aria-label="Filter ${label}" value={query} onChange={(event) => setQuery(event.target.value)} />`,
    `      <ul>`,
    `        {visible.slice(0, ${pageSize}).map((item) => (`,
    `          <li key={item}>`,
    `            <button type="button" onClick={() => handleSelect(item)}>{formatLabel(item)}</button>`,
    `          </li>`,
    `        ))}`,
    `      </ul>`,
    `      {selected ? <p role="status">Selected: {selected}</p> : null}`,
    `    </section>`,
    `  );`,
    `}`,
    ``,
  ].join('\n');
}

/**
 * Write a deterministic React/TSX project into `destDir` (which must exist or
 * be creatable). Returns the generated file manifest so callers can assert on
 * it without re-walking the directory.
 */
export function generateTsxCorpus(destDir, seed = 20261126, options = {}) {
  const componentCount = options.componentCount ?? DEFAULT_COMPONENT_COUNT;
  if (!Number.isInteger(componentCount) || componentCount < 1) {
    throw new Error(`componentCount must be a positive integer, got ${componentCount}`);
  }
  const rand = mulberry32(seed >>> 0);
  mkdirSync(join(destDir, 'src', 'components'), { recursive: true });

  writeFileSync(join(destDir, 'package.json'), JSON.stringify({
    name: TSX_PROJECT_NAME,
    version: '1.0.0',
    private: true,
    dependencies: { react: '19.0.0', 'react-dom': '19.0.0' },
  }, null, 2) + '\n', 'utf8');
  writeFileSync(join(destDir, 'src', 'format.ts'), [
    `export function formatLabel(value: string): string {`,
    `  return value.trim().replace(/\\s+/g, ' ');`,
    `}`,
    ``,
  ].join('\n'), 'utf8');

  const components = [];
  for (let i = 0; i < componentCount; i++) {
    const base = COMPONENT_NAMES[i % COMPONENT_NAMES.length];
    const name = i < COMPONENT_NAMES.length ? base : `${base}${Math.floor(i / COMPONENT_NAMES.length) + 1}`;
    const label = LABELS[i % LABELS.length];
    const theme = THEMES[Math.floor(rand() * THEMES.length)];
    const pageSize = 5 + Math.floor(rand() * 10);
    const emptyAt = Math.floor(rand() * 3);
    const rel = `src/components/${name}.tsx`;
    writeFileSync(join(destDir, rel), componentSource(name, label, theme, pageSize, emptyAt), 'utf8');
    components.push({ name, file: rel });
  }

  // Named (non-STAR) re-exports keep the components in scope for the
  // unused-type-export detector while still looking like a real barrel.
  const barrel = components.map((c) => `export { ${c.name} } from './components/${c.name}.js';`).join('\n') + '\n';
  writeFileSync(join(destDir, 'src', 'index.ts'), barrel, 'utf8');

  return {
    name: TSX_PROJECT_NAME,
    seed,
    componentCount,
    components,
    files: ['src/format.ts', 'src/index.ts', ...components.map((c) => c.file)],
  };
}
