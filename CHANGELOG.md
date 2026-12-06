# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- `css/undefined-token`: reports `var(--token, fallback)` where `--token` is never defined in the project's stylesheets, so the fallback always renders and the token does nothing. Tokens set at runtime belong in the new `runtimeTokens` config list; with `scanComponentStyles` on it also reads component `<style>` blocks. ([#62](https://github.com/elbayoumi/unshit/issues/62))
- `css/design-drift` reads `<style>` and `<style scoped>` blocks in `.vue`, `.svelte` and `.astro` files when the new `scanComponentStyles` setting is on, reusing the tokens declared in `.css`/`.scss`. The setting is off by default, so existing findings, scores and exit codes do not change. ([#57](https://github.com/elbayoumi/unshit/issues/57))
- `unshit standards [path]`: opt-in, experimental report of each benchmarked rule per language family as measured, advisory or not-assessed, with standard references and their match level. It changes no other command.
- Rule cards (`src/standards/cards.ts`) with a test that checks rule names, fixtures and that no citation claims more than was verified.
- Default-output parity gate (`benchmark/parity/run.mjs`) over all frozen cases for `scan`, `score` and `pin`.

### Fixed
- Dart architecture graphs no longer count import-like text inside comments or strings as an import, and no longer lose a real `import` that follows a raw string ending in a backslash.
- The frozen benchmark runner scans each case without its `expected.json`; the label named the dependency under test and made `deps/unused-dependency` recall 0% on main.
- `deps/unused-dependency` no longer flags: `@svgr/cli` and `@typescript/native-preview` run as `svgr` / `tsgo` without installed `node_modules`; binaries run by CI workflow or composite action steps (including `bun <bin>`); shared configs named in tool keys such as `"prettier"` in package.json; imports from code files in a tool's dot directory (`.tool/config.ts`); and `workbox-window` when a `virtual:pwa-register` module is imported.
- `deps/unlisted-dependency` no longer flags `virtual:` modules, or Docusaurus virtual modules (`@theme/*`, `@docusaurus/Link` and others) inside a Docusaurus site.
- `ts/unused-export` no longer flags the default export of a swizzled Docusaurus theme file (`src/theme/**`), or the exports of a Next.js `proxy` / `middleware` / `instrumentation` file that a Dockerfile copies into place.
- Cached findings are no longer reused between files that have identical content but different paths, so cached and `--no-cache` scans agree. ([#40](https://github.com/elbayoumi/unshit/issues/40))
- Running `unshit hook` no longer makes a later `scan` lose findings from rules the hook does not run. ([#41](https://github.com/elbayoumi/unshit/issues/41))
- A failing plugin no longer produces a passing result. `scan`, `score`, `guard` and `pr` report it as incomplete and exit 3 (1 when findings already fail), no grade is given, and `pin` writes no baseline. ([#42](https://github.com/elbayoumi/unshit/issues/42))

## [0.12.0] - 2026-12-05

### Security
- Hardened the read-only git calls used by PR review, hotspots and unused-file deletion checks. Deletions are skipped when the working-tree status cannot be read.
- Read-only commands no longer run git filters, hooks or other commands configured by the scanned repository.
- MCP file tools reject paths that resolve outside the project root, including through symlinks, before reading them.
- `init --auto` validates generated plugins on temporary copies and no longer writes through symlinked paths.

### Changed
- `unshit hook` now runs `config.plugins[]` only when `--allow-plugins` is on the hook command itself, matching `scan`. To keep plugin checks in the hook, add the flag to the hook command in your own Claude Code settings, for repositories you trust.
- `unshit init` now writes the hook command `unshit hook --stdin` instead of an `npx` command, so it needs a global install (`npm install -g unshit`). Re-running `init` migrates an existing unshit hook, keeps its `--allow-plugins` / `--no-cache` flags and leaves a single hook entry.
- The bundled OpenCode integration calls `unshit hook --stdin` instead of `npx`, so it needs the same global install.
- `unshit fix --swarm` runs a configured `verifyCommand` only with the new `--allow-verify` flag (`allowVerify: true` in the API); without it the run stops before changing anything.
- AI agent worktrees now live in your cache directory (`$XDG_CACHE_HOME` or `~/.cache`, under `unshit/wt`) instead of `.unshit/wt` inside the project, so an agent cannot reach your files by walking up from its directory. This reduces the risk; it is not a sandbox. A verify command that relied on finding files above the project no longer sees them. Worktrees left in `.unshit/wt` by earlier releases are still removed.
- Changes that `fix --swarm --apply` lands are left unstaged, for you to review with `git diff`.
- Added the Round 4 performance report (`docs/DELIVERY_R4_REPORT_AR.md`) and `benchmark/perf-round4.mjs`, which alternates a baseline and a candidate build over 100 runs per case.
- Added the Round 1 report for v0.10.2 (`docs/DELIVERY_R1_REPORT_V0102_AR.md`) and its harness in `benchmark/fix-round1/`; the old report is marked as superseded.
- Added the Round 3 report for v0.10.2 (`docs/DELIVERY_R3_REPORT_AR.md`), its labels (`docs/research/r3-holdout-labels.json`) and the round 18 re-check script (`benchmark/r3-relabel/`). No detector changed.

### Added
- Scans report an Express child router (`express.Router()`) that reads a parent route parameter it does not receive because `mergeParams` is not set (see `docs/express-router-parent-param.md`).
- `unshit score --strict`: an opt-in absolute penalty on top of the density penalty, so a large codebase cannot dilute its findings into an A. The default score is byte-identical with or without the flag, and `--json` adds `strict` and `absolutePenalty` only when it is used.
- README language-support matrix: what is scanned, graphed and rule-checked per language, and what `structure` reports for a language it cannot graph.
- `unshit init --no-hook` skips installing the Claude Code hook.
- A Claude Code plugin (PreToolUse guardrail and MCP server) that bundles its own CLI and TypeScript. The release workflow attaches it to the GitHub Release as a ZIP, separate from the npm package; marketplace install becomes available once a maintainer promotes that release.
- The MCP server answers `ping`, resolves a missing or relative `root` against `CLAUDE_PROJECT_DIR`, and reports unknown methods, unknown tools and failed requests as errors while staying alive.

### Fixed
- `structure` counts Rust files as graphed, so a Rust project is assessed on its real import graph instead of being withheld at a misleading ratio (the 45/97 code files report). When a scanned language has no import parser, the `NOT ASSESSED` reason names it (for example `Not graphed: 12 .go files.`) and `--json` exposes `graph.ungraphed`.
- A file passed as `[path]` to `scan`, `score` and the other scan commands exits 2 with `path must be a directory, got a file: <path>` instead of crashing with `fatal: ENOTDIR ... unshit.config.json`.
- The `react/god-file` message for Rust, Dart and Python modules no longer mentions hooks (`Oversized module (803 lines; limit: 700 lines)`). The rule id is unchanged so baselines and `disabledRules` keep working.
- The `unshit_scan` and `unshit_score` MCP tools no longer write the project cache.
- `--abort` is now handled only by the `fix` command.
- The CLI starts on Node versions that do not provide the module compile cache.
- `fix --swarm --apply` never resets or cleans your tree. If a patch cannot be applied (you edited a target file during the run), nothing is written. The old failure path ran `git checkout -- .` and `git clean -fd`; earlier releases did not reach it, because nothing was ever landed.
- Two runs that find the same stale lock can no longer both take it.
- `fix --ai` and `fix --swarm` stop and name the files when your tree changes while the agent is running. The agent is auto-approved and not sandboxed, so it can edit outside its worktree through an absolute path; unshit does not revert those edits.
- `fix --ai` and `fix --swarm` with opencode start the agent in its worktree. opencode takes its project directory from `PWD`, which was inherited from your shell, so once it no longer hung (next entry) it would have edited your own files, even during a dry run. This does not confine the agent to the worktree.
- `fix --ai` and `fix --swarm` close the agent's stdin. `opencode run` reads a piped stdin to the end before working, so with opencode 1.19.6 every attempt hung until the 180 s timeout and was reverted.
- `fix --swarm --apply` now really lands the verified patches. It diffed the staging worktree against the index, which `git apply --3way` had already updated, so it saw an empty diff and reported files as applied while changing nothing.
- A `.unshit/lock` left behind by a killed run no longer blocks the next one when its process is gone; a lock held by a live process still refuses, and the error now points to `unshit fix --abort`. `fix --ai` and `fix --swarm` share one lock implementation.
- `fix` says so when it stops at its pass limit while the last pass still changed files (a note: run `unshit fix --apply` again). Before, a long chain of unused files stopped silently with files left over.
- `fix --apply` no longer edits or deletes a file a `Dockerfile` copies by exact name (`COPY docker/proxy.ts ./src`), since the build uses it elsewhere. Directories, globs and `COPY . .` do not protect anything.
- `fix --apply` no longer edits or deletes generated files: a `generated/` or `__generated__/` folder, `*.generated.*` and `*.gen.*` names, or a header in the first lines such as `GENERATED FILE. DO NOT EDIT` or `@generated`. Each skipped fix is listed with its reason.
- `guard --changed` (CLI and MCP) scans the whole project again and then filters to the changed files and lines, so a new unused file or export in the change is reported. It had skipped every cross-file rule and passed such changes. The cost is a slower run: on hono (589 files) a warm run went from 0.2 s to 2.4 s. Pass `--fast` (MCP: `fast: true`) to keep the old behaviour and skip the cross-file rules.
- `guard --changed` lists the files that differ between the merge base and the files on disk. An edit staged and then undone, or committed and then reverted, no longer puts an unchanged file in scope.
- The MCP server answers every request. A corrupt `unshit.baseline.json`, a missing git ref and any other failure come back as a tool result with `isError: true`, an unknown tool or method gets an error reply, and invalid JSON gets a parse error; the server keeps running. Before, a corrupt baseline stopped the process without a reply.
- MCP tools reject arguments they do not know or that have the wrong type, instead of ignoring them. `base` in place of `baseRef` used to return `passed: true`.
- `guard --lines` and `guard --fast` without `--changed` exit 2 instead of being ignored.

## [0.11.1] - 2026-12-03

### Fixed
- `structure` measures import coverage per monorepo package so unresolved imports in one package cannot hide a confirmed boundary finding in another. Strict `--fail-on` distinguishes incomplete analysis from success.
- `i18n/no-inline-ternary` recognizes paired RTL placement classes in JSX without suppressing user-facing localized text.
- `scan` and `structure` reject invalid or missing `--fail-on` values before scanning.
- `guard --changed` honors its comparison base, rejects invalid scopes, and correctly scopes changed lines even with Git's no-prefix diff configuration.

## [0.11.0] - 2026-12-03

### Added
- `unshit skills [path]`: deterministic AI skills & agent-role detox command. Audits `.agents/skills/`, `.claude/skills/`, `.claude/agents/`, `AGENTS.md`, `CLAUDE.md`, and `opencode.json` for invalid frontmatter, stub skills, bloated skills, broken repository path references, unsynced `.claude/skills` splits, and overlapping descriptions, with a 0–100 score and `--fix [--apply]` safe sync.
- `unshit structure [path]`: added 4-family structural pattern inference (`flat`, `layer-based`, `feature-based`, `directional-layered` with `fsd`, `clean-hexagonal`, `atomic-ui`, `mvc-layered`, `feature-modular` Rank-DAG presets) and non-blocking `ARCHITECTURE.md` advisor + fenced ```` ```unshit-arch ```` JSON contract compliance checking, including per-subpackage preset inference in monorepos.
- `unshit notes [path]`: added opt-in (off by default) automatic local tool-observation recording (`structure/graph` `NOT ASSESSED`, `fix/ai-revert`) into `.unshit/feedback.jsonl` (`--enable-auto` / `--disable-auto` or interactive prompt), threshold-based GitHub issue prompt suggestions, and `--report` / `--submit [--yes]` to preview and (with explicit user permission) open a GitHub issue on `elbayoumi/unshit`.

### Changed
- `ROADMAP.md` now states the measured v0.10.2 pack size (304.5 kB, over the `< 150 KB` target), the machine-dependent result of the warm `guard --changed` latency gate, and that `config.plugins[]` validators exist behind `--allow-plugins`.

## [0.10.2] - 2026-12-02

### Security
- The `fix` dry-run preview no longer copies credential files (`.env*` except templates, `.npmrc`, `.netrc`, SSH keys and `.ssh`/`.aws`/`.gnupg` directories, `*.pem`, `*.key`, `*.p12`, `*.pfx`) into the temporary directory. It stops with a clear error, changing nothing, when the copy would exceed 1 GB, not counting or copying paths in `exclude` (`UNSHIT_PREVIEW_MAX_BYTES` overrides the limit).

### Fixed
- `guard --changed` scopes working-tree status to the requested directory. A modified or untracked file outside it can no longer bring a same-named file into scope.
- `guard --changed --lines` and `pr` compare the merge base directly with the current files, so local edits that shift or undo committed lines are evaluated correctly. Staged files before the first commit are included, and failures reading the diff are reported.

## [0.10.1] - 2026-12-02

### Changed
- `ts/no-explicit-any` reports `any` inside pure type positions (type aliases, interfaces, generic constraints and defaults, function and constructor types) and any `any` in type-test files (`test-d/`, `*.test-d.*`, `type-tests/`) at `info` severity with confidence 0.6, so type-heavy libraries that use `any` for variance-safe generics are no longer scored like value-level `any`.

### Fixed
- Benchmark scripts (`bench/`, `benchmark(s)/` at any depth, `*.bench.*`) and type-test files (`*.test-d.*`, `*.spec-d.*`, `type-tests/`) are entry points, so they are no longer reported as unused files or unused exports.
- `db/query-in-loop` needs evidence of a database client for the Prisma-shaped `x.model.method()` pattern: calls on known `Map`/`Set`/array receivers (such as `cache.items.delete(k)`) are ignored, and a client-looking name in a file with no ORM import or client type is reported at confidence 0.55 instead of 0.95.
- `fix --apply` keeps files that look like intentional scripts even when they export something: a `require.main === module` or `import.meta.main`/`import.meta.url` guard, `process.exit` or `process.stdin`. Benchmark and type-test paths are protected from deletion.

## [0.10.0] - 2026-12-01

### Changed
- Less repeated work during a scan: duplicate-block detection groups token windows with an integer rolling hash instead of building a string per token, template-literal blanking in the tokenizer no longer splits whole files into characters, and the `tsconfig.json` lookup runs once per directory.
- The default `storage` exclude is now `/storage`: it skips only a root `storage/` directory (Laravel), not every directory named `storage` such as `src/lib/storage/`. A leading `/` in any `exclude` entry now anchors it to the project root; bare names in a user config still match at any depth, as before. The hook, single-file scans and manifest discovery apply the same matching, so path excludes (`a/b`) now work there too.

### Fixed
- `fix --apply` no longer overwrites or deletes a file you changed after the scan. Files edited, added or removed since then are left alone, and the remaining fixes are planned from a fresh scan. That includes files behind a symlink that was added, removed or retargeted since the scan.
- A `fix` dry run now previews every pass `--apply` would run, so it lists the follow-up patches and deletions it used to hide. Later passes run on a temporary copy of the project (installed dependencies are linked, not copied); `fix` writes nothing to your sources without `--apply`. `passes` can now be above 1 on a dry run.
- `fix --apply` keeps files named only by `import x = require()`, an `import('./x').Type` type (in TypeScript or in JSDoc in JavaScript files), or `/// <reference path>`.
- `fix --apply` keeps both files when one import could mean either (`Home.tsx` beside `Home/index.js`), as well as scripts that export nothing and Vitest workspace files.
- Imports of a linked workspace package are followed when the scanned path itself goes through a symlink, and `fix --apply` no longer deletes or un-exports a file that a symlink inside the project leads to.
- `fix --apply` keeps `export` on a name that another file re-exports by name, and on files that a `*` pattern in `package.json` `exports` publishes.
- `fix --apply` no longer removes `export` from a statement declaring several names (`export const a = 1, b = 2`), from only some declarations of a merged name or overload, or from a module that differs from another only by extension (`x.ts` beside `x.js`).
- Imports from `.vue`, `.svelte`, `.astro` and `.mdx` files, `require()`/`import` in compiled files that end with a `sourceMappingURL` comment, Docusaurus `@site/` paths and `import('./x').then((m) => m.name)` now count, so the files, exports and dependencies they use are no longer reported unused. `.astro`, `.mdx` and compiled files are read only for their imports; no rule reports on them.
- `ts/unused-file` no longer reports files loaded without an import: files matched by a runner's glob or a loader's directory path (when at least half of the match is otherwise unreferenced), `node` commands and loader flags inside strings and Dockerfiles, Dockerfile `COPY` sources, relative paths under bundler `entry` keys, esbuild `name=path` entry points in package scripts, `path.join(__dirname, ...)` targets with literal segments, `<tool>.config.*` at a package root, and Docusaurus `src/theme` overrides.
- `ts/unused-file`: Next.js `middleware`, `proxy`, `instrumentation` and `instrumentation-client` files and files a tool loads by name (`gatsby-*`, `ember-cli-build`, and test-runner configs such as `testem`, `karma`, `protractor`, `nightwatch` and `wdio`) are no longer reported, and Next.js conventions apply when `next` is listed in any dependency field.
- `fix --apply` no longer removes a dependency that the scan's own evidence shows in use. When it does remove one, a `NOTE` names the lockfile to refresh; the lockfile is never edited.
- `deps/unused-dependency`: a package is also in use when a script or `lint-staged` command runs its binary (including `webpack-cli` behind the `webpack` command), a `node_modules/<name>` path reaches it, an imported shared workspace config names it, a top-level `package.json` field or `/// <reference types>` names it, an ESLint config uses its short plugin name, a tool loads it implicitly (Vitest UI and coverage providers, `tslib`, Docusaurus packages and plugin/preset shorthands, a Prisma client generator, Next.js route files, `@size-limit/*`, `lint-staged`, `@react-email/ui`), or the package has style files that need it as compiler (`sass`, `sass-embedded`, `less`, `stylus`). A Next.js, Gatsby or Docusaurus project keeps `react` and `react-dom`.
- `deps/unused-dependency`: a dependency that a used dependency lists in `peerDependencies` is no longer reported unused. Peer data is read from installed `node_modules/<name>/package.json` files (nothing is run; without `node_modules` there is no credit). An optional peer counts only with evidence: the dependency's entry file imports or requires it, or it is a style compiler and the package has files in that language. A `@types/x` package is still reported when `x` is credited only as a peer, unless `@types/x` is itself a peer.
- `deps/unused-dependency`: an import now counts for the nearest `package.json` that declares the package. A copy declared elsewhere is reported unused, unless the importing package has no declaring ancestor (then every declaring package is credited) or only imports its own name. `node:` built-ins no longer count as the npm package of the same name.
- `deps/unused-dependency`: a mention in a comment, or inside a longer name (`pg` in `pg-boss` or `@types/pg`), no longer counts as use, so some previously hidden findings now appear.
- `ts/unused-export` / `ts/unused-type-export`: wildcard subpaths of a published package (`"./*"`) and explicit subpaths into nested build output now map back to their source files, so their exports count as public API. Private packages and test files are not treated as published.
- `ts/unused-type-export`: files that are entries only by framework or runner convention no longer hide their type exports, and `*Props` types are no longer all skipped, so some previously hidden findings now appear.


## [0.9.0] - 2026-11-30

### Added
- `db/query-in-loop` (performance/warn/structural, manual, warning-only): flags ORM query calls executed inside loops, including Prisma client/model methods and `$queryRaw`, TypeORM repository/manager/query-builder calls, and Drizzle select/insert/update/delete/execute/query patterns. Suggests batching outside the loop; early-return loops are reported at lower confidence.
- `unshit init --auto` and opt-in `config.plugins[]` support (`php-validator`, `shell-validator`, and custom external validators), validated with fixtures before registration.
- `hook --record-activity` optionally appends local verdicts and rule IDs to `.unshit/hook-activity.jsonl` in the working directory. Recording is off by default and a write failure preserves the hook verdict.
- Default scan coverage for `.vue` and `.svelte` single-file components (script extraction with preserved offsets and line numbers).

### Fixed
- `unshit scan` (and `runScan` / MCP scan tools) no longer executes external `config.plugins[]` subprocesses by default, preserving the read-only scan invariant; pass `--allow-plugins` (or `allowPlugins: true` in `ScanOptions`) to opt in.
- `ts/unused-file` no longer flags (and `fix` no longer plans to delete) files that run without an import: scripts that start with a shebang line, and files under the `public/` folder directly beside a `package.json`, which are served by URL (e.g. a service worker).
- `guard --changed` no longer reports a silent PASS when it cannot compute the changed set: a missing path, a directory outside a git work tree, an unresolvable merge base or a failing `git diff`/`git status` is now an error, and paths are resolved correctly when scanning a subdirectory of a repository.
- A `.d.ts` (`.d.mts`, `.d.cts`) beside a JavaScript file no longer takes over its imports: the `.js`/`.jsx` (`.mjs`, `.cjs`) implementation counts as used too, so `ts/unused-file` no longer flags it, `fix` no longer plans to delete it, and `ts/unused-export` treats its exports as consumed.
- `ts/unused-file` and its fixer no longer flag or plan to delete files loaded by a folder loader (a `readdir` whose result feeds a computed `require`/`import()` in the same file), such as Sequelize's `models/index.js`.

## [0.8.0] - 2026-11-28

### Added
- `tests/clones-template-literal-type.test.ts` proves tokens after a template literal type are produced and a duplicate block after one is detected.
- recall-extra: a seeded synthetic React/TSX corpus (`benchmark/recall-extra/synthetic-react.mjs`) so `react/god-file` is measured: 30/30 recall, 0/20 hard-negative FP (synthetic, labelled so).
- `benchmark/hook-latency`: measures p50/p95 of `unshit hook --stdin`; findings in `docs/research/hook-latency.md`.
- `benchmark/recall/`: mutation-injection recall benchmark (`run.mjs`, seeded PRNG, Wilson 95% intervals) for `ts/unused-export`, `ts/unused-file`, `deps/unused-dependency`, `ts/no-explicit-any`, `slop/magic-timer`, and `code/duplicate-block`, with `docs/research/recall.md` and `benchmark/recall/results.json`. On hono (seed 20261126, 20/rule) recall is 100% for five rules and 55% for `ts/unused-export` (all misses are entry-point-file `STAR`-consumed exports, a documented scope limit, not detector-tuned).
- `unshit fix --apply` now iterates the deterministic fix pipeline to a fixed point (bounded, max 10 rounds, each re-scanning with safety checks) so cascading fixes (e.g. removing an unused export making another export or file unused) converge in a single run; the second `fix --apply` is a no-op on hono, execa, zod and commander.js with 0 new tsc errors.
- `unshit fix` now offers a deterministic safe fix for `slop/magic-timer`: dry runs print a unified diff and never write, while `--apply` replaces plain decimal timer delays with module-level constants named from the enclosing function/variable and timer kind (e.g. `RETRY_DELAY_MS`, `POLL_INTERVAL_MS`), inserted after imports and directive prologues. Literals that are not plain decimal numbers, names that already exist in the file, and names claimed by another timer in the same file are skipped with a reason; fixes are idempotent. `css/no-important` remains unsafe (removing `!important` can change the cascade) and `ts/no-double-cast` remains AI-only.
- `benchmark/frozen/`: extended the frozen, hand-labelled suite from five unused-code rules to all eleven gated rules with 120 new cases (8 eval, 8 hard-negative and 4 holdout per rule for `code/high-complexity`, `arch/import-cycle`, `code/duplicate-block`, `react/god-file`, `slop/redundant-catch` and `ts/no-explicit-any`). `run.mjs` now gates per-rule holdout recall (>= 0.90) and per-rule hard-negative FPR (<= 0.02) in addition to the unchanged original gates, and excludes failures only through explicit entries in the new `known-gaps.json` (reasons in `KNOWN-GAPS.md`; stale entries are rejected). Current measurement: 180 cases, 100% gated recall, 0% hard-negative FPR, `RESULT: PASS`; one holdout dynamic-import-cycle miss and two eval-only cycle misses are documented as detector gaps without changing any detector or existing fixture.
- `benchmark/g4/run.mjs` and `docs/research/g4-head-to-head.md`: reproducible head-to-head comparison of unshit against knip, jscpd, dependency-cruiser, oxlint and biome on five real repositories (hono, execa, zod, commander.js, fastify), with median wall-clock times, exit codes, raw finding counts, overlapping-category side-by-side counts, raw outputs under `docs/research/g4-raw/`, and SHA-256 hashes.
- `unshit fix` now offers a deterministic safe fix for `deps/unused-dependency`: dry runs print a unified diff and never write, while `--apply` removes only the flagged key from its owning (root or workspace) `package.json`, preserving indentation and trailing newline. Every name is re-checked against current imports (`import`/`require`/dynamic/CSS), scripts, config fields/tool configs and CI workflows before removal; names still referenced anywhere, invalid manifests and edits that would change anything else are skipped with a reason. Fixes are idempotent.
- `unshit fix` now offers a deterministic safe fix for `ts/unused-file`: dry runs print a `DELETE` plan and diff without touching disk, while `--apply` deletes only files the detector flagged that are still unreferenced by any import form (static, re-export, `require`, dynamic `import()`), never entry points/config/test files and never files with a dirty git working tree or changed since the scan. A file edited by another deterministic fix in the same run is left for the next pass; re-running after a deletion is a no-op.
- Content-hash incremental cache for scan and hook: per-file results from per-file (non-cross-file) detectors are stored in `.unshit/cache/` (git-ignored), keyed by file content hash + unshit version + config hash. Cross-file detectors (import graph, dead code, duplicates, deps, design-drift) always run on full context so their results stay correct. `--no-cache` disables cache reads/writes. Cache never changes findings (covered by tests for identical cached/uncached results and per-file invalidation).
- `benchmark/frozen/`: a frozen, hand-labelled precision/recall suite for `ts/unused-export`, `ts/unused-type-export`, `ts/unused-file`, `deps/unused-dependency` and `deps/unlisted-dependency`. It contains eval/holdout/hard-negative fixture projects (60 cases) and `run.mjs`, which gates holdout recall at 0.90 per rule and hard-negative false-positive rate at 0.02. Current measurement: 100% holdout recall, 0% hard-negative FPR (the suite originally exposed a Next app-router false positive, now fixed). The directory is excluded from default scans.
- `unshit fix` now offers deterministic fixes for `ts/unused-export` and `ts/unused-type-export`: dry runs print a unified diff and never write, while `--apply` removes only the `export` modifier via TypeScript AST positions (the declaration is kept). Exports that could affect declaration emit (a type used in an exported signature of the same file), listed/default/ambient exports and declaration files are left untouched conservatively and reported with a reason. Fixes are idempotent; no files or dependencies are deleted.
- `ts/unused-file` no longer flags files wired in by nested `index.html` module scripts (including root-relative `src`) or vite/laravel-style `input:` config entries; `deps/unlisted-dependency` skips `docs/` and fixture directories. `benchmark/run.mjs` now also compares unused files, dependencies and unlisted imports against knip and reports `code/high-complexity` counts; results in `benchmark/README.md`.
- Framework entry-point awareness closed the remaining knip plugin gap (conservatively): Next.js `app/` router directories and `middleware` files are now entry points, Jest/Vitest `moduleNameMapper` patterns keep mapped files alive, and GitHub workflow `run:` script references (e.g. `node scripts/build.ts`) keep referenced files alive. `deps/unused-dependency` now spares packages referenced from CI workflow files, next to the existing script/config/tooling spares.
- `deps/unused-dependency` now analyses every workspace `package.json` separately (a dependency is used only if a file owned by that package, its scripts or its config references it); findings point at the workspace's own `package.json`. The root package still counts usage anywhere in the repo, since it may serve hoisted dependencies. `@types/x` is flagged when `x` is declared in the same package and unused (never `@types/node`). `benchmark/run.mjs` now compares unused dependencies per `package.json#name`.
- `deps/unused-dependency` (dead-code, warn): flags packages in root `package.json` `dependencies`/`devDependencies` that nothing imports/requires and no script or root config-file name references, sparing common tooling (`typescript`, `vitest`, `jest`, `tsx`, `ts-node`, `prettier`, `eslint*`, …). Finding is on the `package.json` line of the dep key.
- `deps/unlisted-dependency` (dead-code, warn): flags bare import specifiers (non-relative, non-`node:` builtin, non-tsconfig alias) whose package name is not declared in root `package.json` `dependencies`/`devDependencies`/`peerDependencies`/`optionalDependencies`; silent when no `package.json` exists at the scan root.
- `ts/unused-file`: new structural dead-code detector (severity `warn`, confidence ~0.8) flagging source files (`.ts/.tsx/.js/.jsx/.mjs/.cjs`) that no other scanned file imports (static, dynamic, `require`, export-from or side-effect imports) and that are not entry points (package.json targets, root/framework routing files, config files, test/spec/storybook files).
- `code/high-complexity`: new structural detector flagging functions, methods and arrows whose cognitive complexity exceeds `complexityMax` (SonarSource-style: +1 per control construct, +1 per nesting level, +1 per logical-operator sequence; recursion ignored; skips `.d.ts` and test files). The `complexityMax` config key (default 25) is added to `DEFAULT_CONFIG` and the `UnshitConfig` contract, and documented in README.
- `code/duplicate-block` now also reports a logic block repeated within a single file (confidence 0.7, only regions of at least 1.5x `cloneMinTokens` with at least 6 branch tokens, so repeated JSX markup is ignored; one finding per repeated region).
- `benchmark/run.mjs` and `benchmark/README.md`: reproducible comparison of unused-export and duplicate-block findings against knip and jscpd, with hand-checked disagreements.


- `fix --ai` now takes the same swarm lock as `fix --swarm`, so two concurrent single-file AI runs cannot land simultaneously; the HEAD compare-and-swap landing is covered by an automated race test.
- `unshit note <rule> "text" --kind false-positive|improvement|scope-gap` and `unshit notes`: record local feedback in `.unshit/feedback.jsonl` (git-ignored) and print it as a markdown backlog grouped by rule, so false positives and gaps found while using the tool feed the next fix.
- `unshit mcp`: new read-only MCP tool `unshit_check_patch` — input is a unified diff or `{ path, content }`; the server runs the real scanner/detectors on the in-memory proposed content and reports only the findings the patch would introduce (fingerprint diff against current file content) with severity and a pass/fail verdict; nothing is written to disk. MCP-protocol tests cover clean patches, introducing patches and malformed input.
- `fix --ai` now uses the same isolated git-worktree pipeline as `fix --swarm`: each AI edit runs in a temporary detached worktree, must pass the configured verify command there, and is only landed into the working tree through an allowlist-checked, compare-and-swap patch — a failed AI run, a diff outside the target file, or a failed verify leaves the tree untouched. Dry runs still invoke no AI; without a git repo the AI phase is skipped with a clear message.
- `unshit mcp`: two new read-only tools — `unshit_explain_architecture` returns the layer map (config layers/structure, project shape and structure verdict) and, for an optional file, its layer, allowed imports, importers and architecture findings; `unshit_fix_preview` returns the unified diffs of deterministic safe fixes for a file (optionally filtered by `ruleId`) using the existing dry-run fixer, without writing any file. MCP-protocol tests cover tools/list exposure, normal results, unknown paths and byte-identical files after a preview.
- `unshit context [path] [--write]`: new read-only command that prints a deterministic, dependency-free "project rules" markdown block for `AGENTS.md`/`CLAUDE.md`. The block lists the detected archetype, layout, source roots and packages (reusing the project-shape/project-archetype/project-manifests infra), the verify commands from `package.json` `scripts` (`typecheck`/`test`/`lint`/`build`), configured architecture layers and structure rules, and the active unshit rules with their numeric thresholds from config. `--write` inserts or replaces the block between `<!-- unshit:context:start -->` and `<!-- unshit:context:end -->` in `AGENTS.md` (creating the file when missing, leaving other content byte-identical); re-running is idempotent. README documents the command.
- `unshit pr [path] [--base <ref>] [--format human|markdown|json]`: new read-only PR review. It diffs the current branch against the base ref (default: `git merge-base origin/main HEAD`, falling back to `main`, `master`, `HEAD~1`) using the same changed-line ranges as `guard --changed --lines` and reports only findings introduced on changed lines, grouped by file with rule, severity, line and message. When the deterministic fixer (`runFix` dry run, `src/core/fixer.ts` + fixers) has a safe fix for a finding, a ready unified-diff suggestion is attached (```suggestion blocks for clean single-hunks, ```diff otherwise). Output ends with a summary verdict (pass/warn/fail) plus a score delta vs base when cheaply available. Exit code 1 when new error-severity findings exist, else 0; non-git directories print a clear message.
- `benchmark/hook-latency.mjs`: measures `unshit hook --stdin` cold-cache (cache dir deleted before each run) and `--no-cache` wall-clock latency over >=30 runs. On this repo (Node v26.7.0, darwin/arm64, 35 runs, `src/core/scanner.ts` Write payload): cold-cache p50 50.4ms / p95 54.3ms / min 49.3ms / max 60.2ms; `--no-cache` p50 55.2ms / p95 59.8ms / min 53.2ms / max 61.7ms (all exit 0).
- Regenerated `benchmark/g4` results on current code: `benchmark/g4/results.json`, `docs/research/g4-head-to-head.md` and gzipped raw outputs under `docs/research/g4-raw/` (with SHA-256 hashes), plus README Benchmarks numbers. Added `docs/research/g4-precision-sample-3.md`: seeded (seed 20261126) hand-verified precision sample of 50 `ts/unused-export`, 50 `ts/unused-file` and 19 `deps/unused-dependency` findings (precision 0.940/0.880/0.737 with Wilson 95% intervals) with knip verdict comparison. Corpus has no `node_modules` (knip degraded), as stated.

- `benchmark/fix-soundness/run.mjs`: corpus fix-soundness benchmark that copies each of hono/execa/zod/commander.js/fastify to `/tmp`, runs `unshit fix --apply`, compares TypeScript pre-emit diagnostics before/after using this repo's `typescript`, and checks idempotency plus re-scan. Results: 332 deterministic fixes, 0 new compile errors across the 5 projects (zod: 283 fixed/61 skipped, noUnusedLocals-conservative). Output: `benchmark/fix-soundness/results.json`, `docs/research/fix-soundness.md`.
- `benchmark/scan-speed.mjs` and `docs/research/scan-speed.md`: reproducible full-scan wall-time benchmark (median of 5, warm FS, `--no-cache` and cache-enabled) on copies of the corpus projects and this repo. The five TypeScript AST detectors now share a single memoized walk per source file instead of five (`ts-ast.ts`); findings are byte-identical on every corpus copy and on the repo itself.
- Scan-speed follow-up: module-specifier collection (`deps-shared.ts`), dynamic-import targets (`unused-file.ts`) and entry-point discovery (`dead-exports/entries.ts`) are now memoized per file/context, so repeated cross-file passes reuse one walk instead of re-parsing the same ASTs and re-walking directories. A new `tests/scan-walk-sharing.test.ts` guards call-pattern parity and memoization; all findings remain unchanged.
- `benchmark/scale-bench.mjs` + `benchmark/scale-project.mjs` and `docs/research/scan-scale.md`: seeded generator for byte-identical 200/1000-file TypeScript projects in a fresh temp dir, with median-of-5 no-cache and cache-enabled scan timings and an findings SHA-256. Measured on this machine (Node v26.7.0, Apple M5 Pro): 221.4 ms at 200 files and 629.8 ms at 1000 files, both under the 1.5 s / 3 s charter budgets; no detector changes were needed. `tests/scan-scale.test.ts` covers generator determinism and small-project scans.
- `benchmark/recall-extra/`: seeded mutation-injection recall benchmark for `ts/no-double-cast`, `slop/redundant-catch`, `code/high-complexity`, `react/god-file`, `arch/import-cycle`, `ts/unused-type-export`, and `deps/unlisted-dependency`. Includes per-rule positive injections, hard-negative near-misses (FP sanity), Wilson 95% intervals, per-project and pooled reporting, and committed `results.json`.
- `docs/research/recall-extra.md`: method, measured recall/FP tables, miss analysis, and limitations for the recall-extra benchmark.
- `tests/recall-extra.test.ts`: fast fixture tests covering each recall-extra injector shape and matcher.
- `unshit fix` reports how many passes `--apply` took to reach a fixed point (`passes: N` in the summary line, `passes` in `FixSummary`).
- `unshit fix` now has a deterministic fix for `slop/redundant-catch`. A `try`/`catch` that only rethrows the caught error, with no `finally`, is unwrapped into the try block's statements. The edit uses TypeScript AST positions, keeps comments inside the try block, and dedents by one level. A bare block is kept when the try block declares block-scoped bindings, or when the `try` is not directly in a statement list (for example the body of an `if`). Other shapes are skipped with a reason. The fix is idempotent under the fixed-point loop.
- Real-world precision audit for sampled findings across hono, zod, execa, fastify, and commander.js: deterministic stratified sampler, manual TP/FP/UNSURE labels, Wilson 95% precision report, and a documented `slop/magic-timer` test-path scope false positive reproducer.
- `benchmark/roadmap-gates.mjs`: measures the three v0.2 ROADMAP gates marked "no benchmark yet" on read-only temp copies of the public corpora (hono, zod, execa, fastify, commander.js; seed 20261129). Gate (a) compares full-scan findings restricted to changed files against `guard --changed` scope after 3 seeded edits per corpus (5/5 equal). Gate (b) times warm `guard --changed` on a generated 1000-file project (cache warmed, 1 edited file, 7 runs): median 2777.5ms, p95 6933.1ms — misses the `< 2s` target. Gate (c) audits every `arch/import-cycle` finding across the 5 corpora by reading source import statements: 6 cycles, 6 TP, 0 FP, 0 unknown. Writes `benchmark/roadmap-gates-results.json` and `docs/research/roadmap-gates.md`; `tests/roadmap-gates-r13.test.ts` covers normalization/comparison helpers.
- `docs/research/README.md`: index of all 13 reports in `docs/research/` with a one-line summary, the headline number taken from the doc itself and the command that produced it, plus a "Known limits" list collected from the reports (excludes `reviews/`, `studies/` and `PROTOCOL_LANDSCAPE_STUDY.md`, which belong to other work streams).
- `tests/benchmark-readme-r14.test.ts`: fails the build when a `benchmark/*.mjs` script or a `benchmark/` subfolder is missing from `benchmark/README.md`, when `docs/research/README.md` indexes a path that no longer exists, or when a top-level `docs/research/*.md` report is not indexed, so the two documents cannot silently rot.
- Independent oracle audit for dead-code findings: scans the five public corpora and cross-checks `ts/unused-export`, `ts/unused-type-export`, `ts/unused-file` and `deps/unused-dependency` with a text-only resolver that shares no code with the scanner. Results are written to `benchmark/oracle/results.json` and `docs/research/oracle-audit.md`, including per-rule/per-corpus counts, Wilson bounds with unsure counted both ways, and file:line evidence for every contradiction.
- The cross-check found three detector gaps; the dependency config-key and unused-file script/config gaps are fixed in this release, and the `.mts`/`.cts` walker gap, open at the time of that audit, is fixed too.
- `tests/oracle-r14.test.ts` covering the oracle's classification on temporary fixtures.
- `benchmark/polyglot`: deterministic seeded (dev/holdout) synthetic Rust, Python, Dart and CSS projects plus 15 positives and 10 hard negatives per polyglot/CSS rule, a scan-based recall/FP runner with Wilson 95% intervals, and committed `results.json`.
- `docs/research/polyglot-recall.md`: measured per-seed and pooled recall/FP tables, misses with reasons, clean-base findings, detector-bug reproducers and synthetic-corpus limitations for the polyglot/CSS rules.
- `tests/polyglot-recall-r14.test.ts`: generator determinism, injector shapes, matcher/evaluator and report-rendering coverage.
- `.mts` / `.cts` sources are scanned and analyzed by default, including NodeNext-style resolution of `./x.mjs` and `./x.cjs` to `x.mts` / `x.cts` (a real `.mjs` / `.cjs` file wins); `.d.mts` / `.d.cts` are treated like `.d.ts`.

### Fixed

- `code/duplicate-block`: the tokenizer now blanks template literal types (e.g. `type T = `${A}-${B}``), which previously made `ts.createScanner` mis-scan the closing brace and truncate the rest of the file.
- `benchmark/README.md` and this changelog no longer name private projects.
- `bin/unshit.js` now lets stdout drain before exiting, preventing large piped `--format json` output from being truncated at the pipe buffer.
- `ts/unused-export` / `ts/unused-type-export` no longer flag symbols reachable from `package.json` `exports`/`main`/`types`, files under `integrations/`, Next app-router convention exports (`metadata`, `dynamic`, `GET`, ...), `*Props` types, or types used only inside their own module.
- `react/god-file` skips Python `test_*.py`, `tests/`, `migrations/` and generated `.g.dart` / `_pb2.py` files, and applies a 2x line limit to Rust/Dart/Python.
- `arch/import-cycle`: Python `from . import sibling` no longer adds a package `__init__` edge that produced false cycles.
- `css/duplicate-selector` only compares within one file and ignores `:root`/`:host`/`html`/`body`/`*`.
- `deps/unlisted-dependency`: recognizes runtime builtins (`bun:`, `deno:`, `jsr:`, `@std/*`) and skips `examples/`; `deps/unused-dependency`: scoped package names in scripts are now matched, and dependencies referenced by owned config/manifest files (e.g. tsconfig `extends`) count as used. `code/duplicate-block`: skips `.test-d.ts` and `locales/` directories. `arch/import-cycle`: ignores `.d.ts` declaration files. Added hard-negative cases and unit tests.
- Default excludes add `.dart_tool`, and `static/lib` / `static/vendor` directories are skipped at any depth; generated `.g.dart`, `.freezed.dart` and `_pb2.py` files are skipped. `cloneMinTokens` default raised from 45 to 80 to cut `code/duplicate-block` noise.
- Default excludes now also skip `benchmark/frozen`, `docs/`, `research/`, `fixtures/` and `__fixtures__/` at any depth, so docs/research benchmark fixtures produce no findings.
- `arch/import-cycle` now closes cycles through string-literal dynamic `import()` edges and reports a module importing its own runtime export as a one-node, lower-confidence cycle; self edges stay out of the reachability graph used by `ts/unused-file`. All three documented frozen cycle gaps are fixed (eval recall 100%, no known gaps), verified against the five-project corpus in `docs/research/import-cycle-dynamic.md`.
- `ts/no-explicit-any` deterministic fix now skips catch bindings that are read in the catch body (changing `any` to `unknown` would break property access); unused catch bindings are still auto-fixed.
- `ts/unused-export` / `ts/unused-type-export` deterministic fix skips removing `export` when the symbol has no local read and the effective tsconfig enables `noUnusedLocals` (including extends), preventing TS6133/TS6196 regressions.
- `ts/unused-file` entry-point detection now discovers package.json manifests from disk (including gitignored manifests) so package `exports`/`main`/`types` targets are not deleted as unused.
- Recall `code/duplicate-block` matching required only that the evidence name the finding's own file, so any pre-existing clone counted as a hit. A hit now needs the injected copy to be one side of the clone pair.
- Test-file scoping now recognises a `test/` or `tests/` directory at the start of the path (e.g. `test/io/max-buffer.js`), so `slop/magic-timer`, `ts/no-explicit-any`, `ts/no-double-cast`, `i18n/no-inline-ternary`, `slop/redundant-catch` and `code/high-complexity` no longer report root-level test directories. This was the one false positive in the round-13 precision audit.
- `deps/unused-dependency` no longer flags a dependency that is configured by a matching top-level key of the `package.json` that declares it (or of the root `package.json` in a monorepo): an exact package-name key counts, and for known tools the documented key counts (`eslintConfig` for `eslint`, `babel` for `@babel/core`, `remarkConfig` for `remark-cli`, plus same-name keys such as `prettier`, `jest`, `lint-staged`, `nyc`, `ava`, `c8`, `xo`, `browserslist`). Standard fields such as `module`, `main` or `types` never count as configuration.
- `ts/unused-file` no longer reports tooling entry points that are wired up through `package.json` scripts or through string literals in scanned config files: any `scripts` value token that resolves exactly (relative to that package's directory, with an optional leading `./`) to a scanned file keeps it alive, as does a string literal in a scanned config file (basename like `*.config.*`) resolved relative to the config's directory. String literals in ordinary source files are deliberately not treated as file references, so a test or helper that passes a loader path as a string is still flagged by `ts/unused-file`.
- `css/duplicate-selector` now expands nested CSS/SCSS rules (e.g. `&:hover`, `&.foo`, or a nested selector without `&` treated as a descendant of the parent) through every ancestor rule before matching, so nested duplicates are reported like their expanded top-level forms (polyglot `css/duplicate-selector` recall 28/30 -> 30/30). Expansion is skipped for SCSS interpolation, placeholders and BEM-style `&__title`/`&-x` suffixes; those rules keep their full ancestor scope, so the same nested selector under different parents is never reported as a duplicate.
- `css/design-drift` no longer reports `rgb()`/`rgba()`/`hsl()`/`hsla()` as a hardcoded color when no color channel is a literal: calls whose channels come only from `var()`, `env()`, or `calc(...)` referencing `var()`/`env()` are skipped, and a literal alpha component alone (`/ 0.5` or a 4th comma argument) does not make a color hardcoded. Mixed calls like `rgb(var(--r) 0 0)` or `rgb(255 var(--g) 0)` with a literal channel stay flagged; plain `rgb(47 111 237)`, `rgb(47 111 237 / 0.5)` and hex colors are unchanged; `:root` token definitions stay exempt. (polyglot `css/design-drift` FP 2/20 -> 0/20, recall 30/30.)
- `rust/no-unwrap` now reports `.unwrap()` calls whose dot, method name, or parentheses are separated by whitespace (for example `. unwrap()`, `.unwrap ()`, `.unwrap( )`), while still ignoring `unwrap_or*`, `unwrap_err`, `unwrapped`, allowed lock/regex receivers, and `#[cfg(test)]` code. Each occurrence is reported once at the line and column of its dot.
- `ts/unused-file` no longer reports a file when a scanned JS/TS source passes an explicit relative code path (e.g. `unstable_dev('./worker.ts')`) as a call argument that resolves exactly to that file, either from the source file's directory or from its nearest package root. Bare specifiers, extensionless strings and substitution template literals are still ignored.
- `benchmark/recall-extra`: every injector now chooses candidate files only from the files the default scan actually scans (derived from a real clean scan via `scannedSourceFiles`, removing the injector's private regex); in-scope pooled recall is now 100.0% for `code/high-complexity` (90/90), `slop/redundant-catch` (90/90), and `ts/unused-type-export` (64/64), with 0 hard-negative FPs.
- `benchmark/fix-soundness`: projects without a `tsconfig.json` (fastify) now fall back to a synthesized TypeScript program over `.js`/`.cjs`/`.mjs` files (`allowJs`, `checkJs: false`, `noEmit`) comparing syntactic diagnostics only (`getSyntacticDiagnostics`) before and after the fix (`tests/fix-soundness-r16.test.ts`).
- `benchmark/oracle`: maps `package.json` `exports`/`main`/`bin` targets back to source files, and skips doc/lock mentions in symbol occurrence matching (`tests/oracle-r16.test.ts`).
- `benchmark/oracle`: removed the false assumption that `adapters/<name>/src/*` and `src/adapter/<name>/*` are the same module. Imports are attributed only to the file their specifier resolves to, so same-named but distinct files no longer produce false `CONTRADICTED` verdicts.
- `benchmark/oracle`: the report says `UNSURE ->` instead of `UNSAFE ->` and labels verdict movement as a comparison with the previous run, including its `generatedAt`.
- `ts/unused-export` / `ts/unused-type-export` no longer claim dead exports for a file passed to a call as an explicit relative code-path string literal (e.g. `unstable_dev('./test/worker.ts')`), because that consumer is invisible to static analysis. `import()` and bare `require()` keep their precise per-symbol tracking. Limits: any call counts as a possible load; computed or unscanned paths stay invisible. `ts/unused-file` findings are unchanged.
- `deps/unlisted-dependency` ignores Deno `npm:` specifiers.
- Next.js app-router framework exports (e.g. `dynamic`, `revalidate`) are exempt from dead-export findings in `.mts` and `.cts` route files too.

### Changed
- `benchmark/recall/results.json` and `docs/research/recall.md` regenerated: dev and holdout now 447/447 (100.0%); tokenizer-blind injections dropped to 0. zod `code/duplicate-block` findings rose from 45 to 61 because previously truncated files are now fully tokenized.
- recall-extra: `ts/unused-type-export` injections skip STAR-consumed entry/public-API files, using the dead-export analysis that benchmark/recall uses; entry-point injections get their own out-of-scope row. In-scope recall goes from 45.6% to 63/64; the remaining misses are in zod `fixtures/` files, which the default config does not scan.
- The hook is about 40% faster (p95 ~59 ms to ~36 ms on the reference machine): the complexity detector no longer loads `typescript` at import time.
- `unshit hook --stdin`: CLI dispatch is now lazy (hook loads only hook-path modules), hook-eligible detectors load without the full detector registry, `typescript` is loaded on demand via `createRequire` only when a TS/JS parse is needed, and `bin/unshit.js` enables Node's V8 compile cache. Warm-hook p95 for a `src/core/scanner.ts` Write payload dropped from ~125ms to ~50ms (p50 ~44ms, 35 runs, warm cache); bare `node -e 0` floor measured ~12ms on this machine.
- `code/duplicate-block`: duplicate-window signatures now start at every token position (was every third), so identical regions at different offsets in two files are no longer missed. On two private frontends this goes from 0 to 3 cross-file clones, against 2 from jscpd. The logic-density floor stays at 3 to avoid JSX boilerplate noise.
- `ts/unused-type-export` now also reports types that are exported but only used inside their own file (suggesting to drop `export`), matching knip. `*Props` types stay skipped.
- `ts/unused-export` and `ts/unused-type-export` now use import-binding analysis instead of identifier-name counting: specifiers are resolved with the tsconfig-aware resolver, default and named imports are distinguished, `export *`/`export {…} from` chains, namespace member access, `import()`/`require` and `import.meta.glob` are followed, and side-effect imports consume nothing. Unused default exports are reported. Unresolvable internal specifiers fall back to name matching.
- `ts/unused-export` / `ts/unused-type-export` now also treat more files as entry points, matching knip: HTML files with `<script type="module" src>` (their targets, read from disk), `package.json` `scripts` that run files (`node x.js`, `tsx x.ts`, `ts-node`, `vite-node`) and `bin` maps in root and workspace manifests, `*.stories.*`/`__mocks__`/`e2e`/`cypress`/`playwright` files, and framework routing dirs (Next `pages/`, Nuxt `pages/`/`layouts/`/`middleware/`/`plugins/`/`server/`, SvelteKit `src/routes/+*`, Remix `app/routes/`, Astro `pages/`).

- README, ROADMAP and ARCHITECTURE corrected to match the code: unproven benchmarks are labelled targets, unimplemented items are marked planned, and the rule/layout/command lists are current.
- Dropped the `export` keyword from 32 locally-used or zero-reference symbols in `src/` reported by `ts/unused-export` and `ts/unused-type-export`. Every symbol was checked for outside importers (including default exports) first; runtime behaviour is unchanged.
- `src/cli.ts` is now a thin entry point with explicit dispatch tables; command handlers live in small `src/cli/*.ts` modules loaded by the same lazy `import()` paths as before, so CLI output and hook latency are unchanged and adding a command is a one-line table entry.
- `src/core/import-graph.ts` is now a thin re-export facade over a new `src/core/import-graph/` module directory (constants, types, util, ts, dart, python, rust, graph); behaviour and scan output are unchanged.
- `src/detectors/dead-exports.ts` split into cohesive modules under `src/detectors/dead-exports/` (entries, usage analysis, handlers, reporting) with the two high-complexity functions refactored into helpers; public exports unchanged and behaviour identical.
- `benchmark/fix-soundness/run.mjs` now checks idempotence, remaining fixable findings, the syntax of changed files, and a 1000-file generated project; per-rule skips come from the fix result.
- Recall benchmark now runs on four corpora (hono, zod, execa, fastify) with a `--projects` option, dev/holdout seeds, and per-project plus pooled Wilson 95% intervals.
- Recall injector skips entry-point/public-API files for `ts/unused-export`, using the CLI's compiled dead-export analysis, and reports those injections in a separate out-of-scope row.
- Recall injector restricts injections to files unshit scans and, for duplicate blocks, to files the clone tokenizer accepts. Injections outside the clone-token stream are still scored and only annotated.
- `ROADMAP.md`: replaced the three v0.2 "Target (no benchmark yet)" exit criteria (changed-findings parity, warm --changed <2s, import-cycle 0 FP on 3 real repos) with measured results and links to `docs/research/roadmap-gates.md`.
- Rewrote `benchmark/README.md`: one section per benchmark with purpose, exact command, prerequisites (build first, hand-cloned hono/zod/execa/fastify/commander.js corpora, competitor tools dir), outputs, measured runtime and the research doc it feeds; every documented command was executed in this pass (g4/recall default-output variants run with their own `--out`/`--md`/`--raw` flags instead of overwriting tracked results), and the old head-to-head result tables measured on non-public corpora were retired.
- Speed up warm scans by loading per-file cache entries from a single `_index.json` index file instead of one JSON file per cached hash; cross-file detectors still run on every scan.
- `benchmark/oracle/results.json` and `docs/research/oracle-audit.md` regenerated: pooled 205 confirmed, 0 contradicted, 57 undecided of 262; precision bounds 78.2%–100%. The detectors were fixed in response to earlier contradictions on these same corpora, so this is a regression result, not precision on unseen code.

## [0.7.0] - 2026-11-25

### Added

- `NOTICE` file documenting `Mohamed Ashraf / Crewloom` copyright attribution and trademark notice under the MIT license.
- Import graph parses Vue/Svelte `<script>` blocks (static imports, re-exports, `require()`) and Rust `mod` / `use crate::` / `super::` / `self::` edges, including grouped uses and `.vue`/`.svelte` target resolution.
- `.gitignore` support during file discovery: root and nested scopes with comments, blank lines, anchoring, directory-only rules, `*` / `**` globs, and negation.

### Fixed

- `ts/unused-file` no longer reports files referenced only by type-only static imports/exports, `*.test-d.*` type-test files, `__tests__/` directories, or files matched by `node --test` glob arguments in package scripts. Package export targets resolving through `dist/`/`build/`/`lib/`/`out/` now also map to `src/` source files, so public package entry points are not reported as unused files or unused exports.
- Release workflow strips empty `_authToken` placeholders and requires npm >= 11.5.1 so `npm publish --provenance` works with OIDC Trusted Publishing.

## [0.6.0] - 2026-11-25

### Added

- v0.6.0 Project Structure Health: `unshit structure [path]` reports archetype, layout, import resolution, cycles, boundary leaks, and an explainable verdict.
- Five `structure/*` rules, including error-level `structure/cross-package-import`, plus deep imports, shared-to-feature leaks, feature cycles, and junk drawers.
- TypeScript `paths`/`baseUrl` alias resolution and a Dart `package:` import graph for structure analysis.
- `structure` config (`featureContainers`, `allow`, `tangleMinFiles`) with validation and `structure --fail-on error|warn|info` for CI gating.

### Fixed

- Exclude `vendor`, `storage`, `__pycache__`, `venv`, `.venv`, path-based excludes, `.min.{css,js,mjs,cjs}` / `.bundle.js`, and compiled/sourcemap bundles from scanning.
- Support `jsconfig.json`, Vite root-absolute `/...`, Laravel `@/ -> resources/js` aliases, static `require()`, and exclude non-graphable `.vue`/asset specs from `resolvedRatio`.
- Fix `structure/shared-imports-feature` false positives on Flutter `lib/` and nested folders like `resources/js/Layouts/Components/`, and cache `tsconfig` parsing (`readDirectory: () => []`) + `WeakMap` graph cache.

## [0.5.1] - 2026-11-25

### Added

- CI workflow, tag-driven release workflow, and the `pnpm release` script.
- Changed-line filtering for `guard --changed --lines` via `getChangedLineRanges()`.
- `unshit hotspots [path]` ranking files by git churn and finding density (`--since`, `--top`, `--json`).
- `css/design-drift` rule: flags hardcoded colors when design tokens exist and suggests the matching `var(--token)`.

### Fixed

- SARIF output and the MCP server now report the real package version instead of `0.1.0`.
- Package `repository`, `homepage`, and `bugs` links point to the actual GitHub repository.

## [0.4.1] - 2026-11-25

### Added

- CSS waivers and exemptions.
- Separate reporting for unused type exports.
- Clone detection based on the TypeScript scanner.
- Opt-in `unshit scan --deep` mode that uses `ts.createProgram` and the TypeChecker for more precise `ts/unused-export` detection, with soft fallback when tsconfig/program creation fails.

### Fixed

- Hardened i18n `en` / `!==` ternary detection and CSS `!important` / string parsing.

## [0.4.0] - 2026-11-25

### Added

- Architecture import graph with cycle and layer rules.
- `unshit init`, the OpenCode plugin, and the `fix --swarm` worktree fixer.
- Polyglot scanners, `guard --changed`, and the live AI hook (developed as 0.2.x, first published here).

### Fixed

- Hardened hook Edit diffing, polyglot masking, and the multiset guard.

## [0.1.3] - 2026-11-25

### Fixed

- Fewer i18n layout false positives; overlapping clone windows are merged.

## [0.1.2] - 2026-11-25

### Fixed

- npm package metadata.

[Unreleased]: https://github.com/elbayoumi/unshit/compare/v0.12.0...HEAD
[0.12.0]: https://github.com/elbayoumi/unshit/compare/v0.11.1...v0.12.0
[0.11.1]: https://github.com/elbayoumi/unshit/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/elbayoumi/unshit/compare/v0.10.2...v0.11.0
[0.10.2]: https://github.com/elbayoumi/unshit/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/elbayoumi/unshit/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/elbayoumi/unshit/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/elbayoumi/unshit/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/elbayoumi/unshit/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/elbayoumi/unshit/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/elbayoumi/unshit/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/elbayoumi/unshit/compare/v0.4.1...v0.5.1
[0.4.1]: https://github.com/elbayoumi/unshit/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/elbayoumi/unshit/releases/tag/v0.4.0
