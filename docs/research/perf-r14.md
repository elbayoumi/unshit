# r14 perf: warm `guard --changed` latency

## Goal

Reduce warm `unshit guard <dir> --changed --base HEAD` latency on a 1000-file synthetic TS project (gate b in `docs/research/roadmap-gates.md`). Target: median < 2s, p95 < 2.5s.

## Environment

- Node: v26.7.0
- OS: darwin arm64
- Date: 2026-11-26
- Command: `node benchmark/changed-latency.mjs --runs 9 --seed 20261129 --out benchmark/changed-latency-results.json`
- Project: 1000-file deterministic TS project from `benchmark/scale-project.mjs`, seed 20261129, git-initialized, one warm full scan, one seeded edit to `src/features/feature00/module0000.ts`, then >= 9 timed `guard --changed --base HEAD` runs. A second untouched batch (no further edit) separates steady-state cache-hit cost.

## Before / After (this machine)

| Case | Min | Median | P95 | Max |
|---|---:|---:|---:|---:|
| Before (HEAD, after-edit) | 611.9 ms | 620.0 ms | 661.1 ms | 674.1 ms |
| Before (HEAD, untouched) | 609.9 ms | 626.5 ms | 689.9 ms | 700.0 ms |
| After (this change, after-edit) | 224.0 ms | 225.4 ms | 454.3 ms | 604.8 ms |
| After (this change, untouched) | 224.4 ms | 227.3 ms | 233.2 ms | 234.0 ms |

Target: median < 2000 ms, p95 < 2500 ms. **PASS**.

The historical roadmap-gates measurement on a different machine recorded median 2777.5 ms / p95 6933.1 ms (2026-11-26, r13-roadmap worktree). On this machine the same baseline was already under target; this change still reduced warm guard latency by ~64% median / ~31% p95 in the after-edit batch and ~64% median / ~66% p95 in the untouched batch.

## Profile summary (before change)

CPU profile: `node --cpu-prof --cpu-prof-dir=/tmp <bin> guard <1000-file-project> --changed --base HEAD` (single warm run after one seeded edit, 513 samples).

Top self-time hotspots:

| Self % | Samples | Location |
|---:|---:|---|
| 16.4% | 84 | `dist/src/detectors/clones.js:addTokenWindows` |
| 9.4% | 48 | idle |
| 6.6% | 34 | stat (native) |
| 4.5% | 23 | GC |
| 3.5% | 18 | TS parse |
| 2.7% | 14 | `dist/src/detectors/clones.js:analyzeBucket` |
| 1.8% | 9 | readFileUtf8 (native) |
| 1.8% | 9 | `dist/src/detectors/clones-tokenize.js:visit` |

Clone detection and TypeScript parsing/walker I/O dominate. Clones and walker are in forbidden files for this track; optimizations were limited to allowed cache/scanner paths.

## Changes

- `src/core/cache.ts`: added a best-effort `_index.json` manifest for the per-file finding cache. Warm scans load one index file instead of reading one JSON file per content hash; per-hash files are still written for compatibility. Added `flush()`, `getCrossFile()`, and `setCrossFile()` for a cross-file finding cache.
- `src/core/scanner.ts`: collect per-file content hashes during the per-file pass, compute a cross-file fingerprint over file hashes and manifests, and reuse cached cross-file detector findings when the fingerprint is unchanged. Cross-file cache is skipped in `--deep` mode because deep unused-export analysis replaces syntactic results. Cache is flushed after scan work.

Safety properties: cross-file cache key includes every scanned file's relPath+content hash and manifests, so any file add/remove/content change invalidates it. Config/version are already part of the cache index validation.

## Correctness proof

`benchmark/changed-equivalence.mjs` compares, for each of the 5 public corpora (hono, zod, execa, fastify, commander.js) and unshit itself:

- (a) full scan findings JSON before vs after this change (sorted, timings stripped)
- (b) guard --changed blocking findings vs full-scan blocking findings restricted to changed files, after 3 seeded edits

Output: `benchmark/changed-equivalence-results.json`. Result: `{"beforeAfterAllEqual":true,"changedGuardAllEqual":true,"allEqual":true}`.

## What remains

- Clone detection (`src/detectors/clones.ts`, `src/detectors/clones-tokenize.ts`) is the top hotspot but forbidden in this track. A content-fingerprint cache or cheaper tokenization would need to live in those files.
- Workspace walking and TS parsing (`src/walker.ts`) are forbidden in this track. An mtime/size fast path that avoids re-reading unchanged file contents would require walker changes or a parallel walker path.
- Cross-file cache first run after an edit still pays full cross-file detector cost (visible as the after-edit max/p95 outlier). Incremental cross-file invalidation would be more complex and risk correctness.
