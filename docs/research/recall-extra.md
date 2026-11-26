# Recall-extra benchmark (mutation injection)

Generated: 2026-11-26T13:54:18.784Z

## Method

- Projects: `hono`, `zod`, `execa`, `synthetic-tsx` (offline generated). Public corpora were copied to temp dirs and never modified; the generated React project was also written to a temp dir.
- Seeds: 20261126 (dev), 20261127 (holdout). 15 positive injections per rule per project per seed; 10 hard-negative near-misses per rule per project per seed; 5 additional out-of-scope type-export injections per project per seed.
- For each project+seed, two fresh copies were scanned: one with positive injections (recall) and one with hard negatives (FP sanity). Scans used `node bin/unshit.js scan <dir> --format json --no-cache`.
- Recall = matched injected defects / injected defects. FP rate = matched hard negatives / hard negatives. Wilson 95% confidence intervals are recomputed from each row's own counts; dev, holdout and pooled are reported separately.
- STAR-consumed/entry-point files are excluded from in-scope `ts/unused-type-export` injection targeting; scope comes from unshit's compiled dead-exports analysis via `benchmark/recall/entries.mjs`. The deliberate entry/public-API set is reported only as `"ts/unused-type-export [entry-point, out of scope]"` and is excluded from in-scope recall.
- `react/god-file` positives/negatives use the detector's strict `>` limits with config defaults (350 lines / 15 hooks): positives are 360 lines or 16 hooks, near-miss negatives are exactly 350 lines or 15 hooks.
- Matchers are rule-specific and location/marker-based; see `benchmark/recall-extra/lib.mjs`.
- No detectors were tuned to this benchmark. Misses and FPs are reported as measured.

## Notes on measurability

- synthetic-tsx: offline synthetic React corpus, seed 20261126, 40 seeded components; used to measure react/god-file.
- ts/unused-type-export: in-scope injections skip STAR-consumed/entry-point files (scope from unshit's compiled dead-exports analysis via benchmark/recall/entries.mjs). A separate 5-per-project/seed set is placed in entry/public-API files and reported as "ts/unused-type-export [entry-point, out of scope]", excluded from in-scope recall.
- hono: react/god-file not measured on this corpus (no .tsx/.jsx files); measured on the synthetic-tsx corpus.
- zod: react/god-file not measured on this corpus (no .tsx/.jsx files); measured on the synthetic-tsx corpus.
- execa: react/god-file not measured on this corpus (no .tsx/.jsx files); measured on the synthetic-tsx corpus.

## Recall — seed 20261126 (dev)

| Rule | Scope | Injected | Found | Recall | Wilson 95% | Misses |
|---|---|---:|---:|---:|---:|---:|
| arch/import-cycle | in scope | 60 | 60 | 100.0% | [94.0%, 100.0%] | 0 |
| code/high-complexity | in scope | 60 | 59 | 98.3% | [91.1%, 99.7%] | 1 |
| deps/unlisted-dependency | in scope | 60 | 60 | 100.0% | [94.0%, 100.0%] | 0 |
| react/god-file | in scope | 15 | 15 | 100.0% | [79.6%, 100.0%] | 0 |
| slop/redundant-catch | in scope | 60 | 58 | 96.7% | [88.6%, 99.1%] | 2 |
| ts/no-double-cast | in scope | 60 | 60 | 100.0% | [94.0%, 100.0%] | 0 |
| ts/unused-type-export | in scope | 47 | 46 | 97.9% | [88.9%, 99.6%] | 1 |
| ts/unused-type-export [entry-point, out of scope] | out of scope | 16 | 0 | 0.0% | [0.0%, 19.4%] | 16 |

## False-positive sanity — seed 20261126 (dev)

| Rule | Negatives | False Positives | FP rate | Wilson 95% |
|---|---:|---:|---:|---:|
| arch/import-cycle | 40 | 0 | 0.0% | [0.0%, 8.8%] |
| code/high-complexity | 40 | 0 | 0.0% | [0.0%, 8.8%] |
| deps/unlisted-dependency | 40 | 0 | 0.0% | [0.0%, 8.8%] |
| react/god-file | 10 | 0 | 0.0% | [0.0%, 27.8%] |
| slop/redundant-catch | 40 | 0 | 0.0% | [0.0%, 8.8%] |
| ts/no-double-cast | 40 | 0 | 0.0% | [0.0%, 8.8%] |
| ts/unused-type-export | 40 | 0 | 0.0% | [0.0%, 8.8%] |

## Recall — seed 20261127 (holdout)

| Rule | Scope | Injected | Found | Recall | Wilson 95% | Misses |
|---|---|---:|---:|---:|---:|---:|
| arch/import-cycle | in scope | 60 | 60 | 100.0% | [94.0%, 100.0%] | 0 |
| code/high-complexity | in scope | 60 | 60 | 100.0% | [94.0%, 100.0%] | 0 |
| deps/unlisted-dependency | in scope | 60 | 60 | 100.0% | [94.0%, 100.0%] | 0 |
| react/god-file | in scope | 15 | 15 | 100.0% | [79.6%, 100.0%] | 0 |
| slop/redundant-catch | in scope | 60 | 60 | 100.0% | [94.0%, 100.0%] | 0 |
| ts/no-double-cast | in scope | 60 | 60 | 100.0% | [94.0%, 100.0%] | 0 |
| ts/unused-type-export | in scope | 47 | 47 | 100.0% | [92.4%, 100.0%] | 0 |
| ts/unused-type-export [entry-point, out of scope] | out of scope | 16 | 0 | 0.0% | [0.0%, 19.4%] | 16 |

## False-positive sanity — seed 20261127 (holdout)

| Rule | Negatives | False Positives | FP rate | Wilson 95% |
|---|---:|---:|---:|---:|
| arch/import-cycle | 40 | 0 | 0.0% | [0.0%, 8.8%] |
| code/high-complexity | 40 | 0 | 0.0% | [0.0%, 8.8%] |
| deps/unlisted-dependency | 40 | 0 | 0.0% | [0.0%, 8.8%] |
| react/god-file | 10 | 0 | 0.0% | [0.0%, 27.8%] |
| slop/redundant-catch | 40 | 0 | 0.0% | [0.0%, 8.8%] |
| ts/no-double-cast | 40 | 0 | 0.0% | [0.0%, 8.8%] |
| ts/unused-type-export | 40 | 0 | 0.0% | [0.0%, 8.8%] |

## Pooled recall

| Rule | Scope | Injected | Found | Recall | Wilson 95% | Misses |
|---|---|---:|---:|---:|---:|---:|
| arch/import-cycle | in scope | 120 | 120 | 100.0% | [96.9%, 100.0%] | 0 |
| code/high-complexity | in scope | 120 | 119 | 99.2% | [95.4%, 99.9%] | 1 |
| deps/unlisted-dependency | in scope | 120 | 120 | 100.0% | [96.9%, 100.0%] | 0 |
| react/god-file | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| slop/redundant-catch | in scope | 120 | 118 | 98.3% | [94.1%, 99.5%] | 2 |
| ts/no-double-cast | in scope | 120 | 120 | 100.0% | [96.9%, 100.0%] | 0 |
| ts/unused-type-export | in scope | 94 | 93 | 98.9% | [94.2%, 99.8%] | 1 |
| ts/unused-type-export [entry-point, out of scope] | out of scope | 32 | 0 | 0.0% | [0.0%, 10.7%] | 32 |

## Pooled false-positive sanity

| Rule | Negatives | False Positives | FP rate | Wilson 95% |
|---|---:|---:|---:|---:|
| arch/import-cycle | 80 | 0 | 0.0% | [0.0%, 4.6%] |
| code/high-complexity | 80 | 0 | 0.0% | [0.0%, 4.6%] |
| deps/unlisted-dependency | 80 | 0 | 0.0% | [0.0%, 4.6%] |
| react/god-file | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| slop/redundant-catch | 80 | 0 | 0.0% | [0.0%, 4.6%] |
| ts/no-double-cast | 80 | 0 | 0.0% | [0.0%, 4.6%] |
| ts/unused-type-export | 80 | 0 | 0.0% | [0.0%, 4.6%] |

## Recall — hono

| Rule | Scope | Injected | Found | Recall | Wilson 95% | Misses |
|---|---|---:|---:|---:|---:|---:|
| arch/import-cycle | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| code/high-complexity | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| deps/unlisted-dependency | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| slop/redundant-catch | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| ts/no-double-cast | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| ts/unused-type-export | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| ts/unused-type-export [entry-point, out of scope] | out of scope | 10 | 0 | 0.0% | [0.0%, 27.8%] | 10 |

## False-positive sanity — hono

| Rule | Negatives | False Positives | FP rate | Wilson 95% |
|---|---:|---:|---:|---:|
| arch/import-cycle | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| code/high-complexity | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| deps/unlisted-dependency | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| slop/redundant-catch | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| ts/no-double-cast | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| ts/unused-type-export | 20 | 0 | 0.0% | [0.0%, 16.1%] |

## Recall — zod

| Rule | Scope | Injected | Found | Recall | Wilson 95% | Misses |
|---|---|---:|---:|---:|---:|---:|
| arch/import-cycle | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| code/high-complexity | in scope | 30 | 29 | 96.7% | [83.3%, 99.4%] | 1 |
| deps/unlisted-dependency | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| slop/redundant-catch | in scope | 30 | 28 | 93.3% | [78.7%, 98.2%] | 2 |
| ts/no-double-cast | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| ts/unused-type-export | in scope | 30 | 29 | 96.7% | [83.3%, 99.4%] | 1 |
| ts/unused-type-export [entry-point, out of scope] | out of scope | 10 | 0 | 0.0% | [0.0%, 27.8%] | 10 |

## False-positive sanity — zod

| Rule | Negatives | False Positives | FP rate | Wilson 95% |
|---|---:|---:|---:|---:|
| arch/import-cycle | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| code/high-complexity | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| deps/unlisted-dependency | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| slop/redundant-catch | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| ts/no-double-cast | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| ts/unused-type-export | 20 | 0 | 0.0% | [0.0%, 16.1%] |

## Recall — execa

| Rule | Scope | Injected | Found | Recall | Wilson 95% | Misses |
|---|---|---:|---:|---:|---:|---:|
| arch/import-cycle | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| code/high-complexity | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| deps/unlisted-dependency | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| slop/redundant-catch | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| ts/no-double-cast | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| ts/unused-type-export | in scope | 4 | 4 | 100.0% | [51.0%, 100.0%] | 0 |
| ts/unused-type-export [entry-point, out of scope] | out of scope | 10 | 0 | 0.0% | [0.0%, 27.8%] | 10 |

## False-positive sanity — execa

| Rule | Negatives | False Positives | FP rate | Wilson 95% |
|---|---:|---:|---:|---:|
| arch/import-cycle | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| code/high-complexity | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| deps/unlisted-dependency | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| slop/redundant-catch | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| ts/no-double-cast | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| ts/unused-type-export | 20 | 0 | 0.0% | [0.0%, 16.1%] |

## Recall — synthetic-tsx

| Rule | Scope | Injected | Found | Recall | Wilson 95% | Misses |
|---|---|---:|---:|---:|---:|---:|
| arch/import-cycle | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| code/high-complexity | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| deps/unlisted-dependency | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| react/god-file | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| slop/redundant-catch | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| ts/no-double-cast | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| ts/unused-type-export | in scope | 30 | 30 | 100.0% | [88.6%, 100.0%] | 0 |
| ts/unused-type-export [entry-point, out of scope] | out of scope | 2 | 0 | 0.0% | [0.0%, 65.8%] | 2 |

## False-positive sanity — synthetic-tsx

| Rule | Negatives | False Positives | FP rate | Wilson 95% |
|---|---:|---:|---:|---:|
| arch/import-cycle | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| code/high-complexity | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| deps/unlisted-dependency | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| react/god-file | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| slop/redundant-catch | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| ts/no-double-cast | 20 | 0 | 0.0% | [0.0%, 16.1%] |
| ts/unused-type-export | 20 | 0 | 0.0% | [0.0%, 16.1%] |

## Misses (pooled)

| Rule | Project/seed context | File | Line | Marker | Reason |
|---|---|---|---:|---|---|
| code/high-complexity | pooled | `packages/integration/fixtures/internal-types/index.ts` | 59 | `__unshitRecallComplex_2_290814` | no matching finding after injection |
| slop/redundant-catch | pooled | `packages/integration/fixtures/internal-types/mini.ts` | 35 | `__unshitRecallRedundantCatch_5_458085` | no matching finding after injection |
| slop/redundant-catch | pooled | `packages/integration/fixtures/ai-sdk/index.ts` | 19 | `__unshitRecallRedundantCatch_10_926275` | no matching finding after injection |
| ts/unused-type-export | pooled | `packages/integration/fixtures/drizzle-zod/index.ts` | 20 | `__unshitRecallUnusedType_12_384540` | no matching finding after injection |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/helper/dev/index.ts` | 80 | `__unshitRecallUnusedTypeEntry_0_410390` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/middleware/etag/digest.ts` | 96 | `__unshitRecallUnusedTypeEntry_1_763624` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/middleware/cors/index.ts` | 165 | `__unshitRecallUnusedTypeEntry_2_46008` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/router.ts` | 105 | `__unshitRecallUnusedTypeEntry_3_640644` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/router/reg-exp-router/index.ts` | 8 | `__unshitRecallUnusedTypeEntry_4_240263` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/middleware/method-override/index.ts` | 172 | `__unshitRecallUnusedTypeEntry_0_104254` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/index.ts` | 54 | `__unshitRecallUnusedTypeEntry_1_403958` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/adapter/netlify/index.ts` | 12 | `__unshitRecallUnusedTypeEntry_2_733463` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/middleware/compress/index.ts` | 176 | `__unshitRecallUnusedTypeEntry_3_330459` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `adapters/cloudflare-workers/src/index.ts` | 10 | `__unshitRecallUnusedTypeEntry_4_448893` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `packages/zod/src/v4/classic/schemas.ts` | 2948 | `__unshitRecallUnusedTypeEntry_0_74990` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `scripts/check-semver.ts` | 32 | `__unshitRecallUnusedTypeEntry_1_958891` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `scripts/fail-on-console.ts` | 21 | `__unshitRecallUnusedTypeEntry_2_149573` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `packages/zod/src/v4/core/doc.ts` | 54 | `__unshitRecallUnusedTypeEntry_3_734550` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `packages/zod/src/v3/index.ts` | 5 | `__unshitRecallUnusedTypeEntry_4_329697` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `packages/zod/src/v3/helpers/typeAliases.ts` | 3 | `__unshitRecallUnusedTypeEntry_0_856363` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `scripts/update-iso-4217.ts` | 68 | `__unshitRecallUnusedTypeEntry_1_480669` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `scripts/check-semver.ts` | 32 | `__unshitRecallUnusedTypeEntry_2_320192` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `packages/zod/src/compile.ts` | 57 | `__unshitRecallUnusedTypeEntry_3_756910` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `packages/zod/src/v4/core/compile.ts` | 2379 | `__unshitRecallUnusedTypeEntry_4_261973` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `test-d/stdio/option/fd-integer-1.test-d.ts` | 43 | `__unshitRecallUnusedTypeEntry_0_98699` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `test-d/stdio/option/generator-boolean.test-d.ts` | 55 | `__unshitRecallUnusedTypeEntry_1_655095` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `test-d/stdio/option/pipe-inherit.test-d.ts` | 30 | `__unshitRecallUnusedTypeEntry_2_597186` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `test-d/stdio/option/array-object.test-d.ts` | 32 | `__unshitRecallUnusedTypeEntry_3_246525` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `test-d/stdio/option/web-transform-invalid.test-d.ts` | 49 | `__unshitRecallUnusedTypeEntry_4_898611` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `test-d/stdio/option/generator-unknown.test-d.ts` | 47 | `__unshitRecallUnusedTypeEntry_0_215509` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `test-d/stdio/option/generator-binary-uint-array.test-d.ts` | 204 | `__unshitRecallUnusedTypeEntry_1_905408` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `test-d/convert/transform-stream.test-d.ts` | 34 | `__unshitRecallUnusedTypeEntry_2_317613` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `test-d/arguments/env.test-d.ts` | 62 | `__unshitRecallUnusedTypeEntry_3_472719` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `test-d/methods/node.test-d.ts` | 66 | `__unshitRecallUnusedTypeEntry_4_760476` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/index.ts` | 42 | `__unshitRecallUnusedTypeEntry_0_18368` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |
| ts/unused-type-export [entry-point, out of scope] | pooled | `src/index.ts` | 41 | `__unshitRecallUnusedTypeEntry_0_722119` | out of scope: entry-point/public-API file (STAR-consumed); unshit intentionally does not report unused exports here |

## False positives (pooled)

No false positives on hard negatives.

## Detector bugs found

None confirmed by this run. Any misses/FPs above are reported as measured; if a pattern indicates a detector bug, it should be reproduced minimally before changing src.

## Limitations

- Synthetic injections only; they model specific defect shapes, not full real-world variety.
- Recall is measured on injected locations; a detector may report a related but differently-located finding that the matcher does not count.
- `react/god-file` is measured here on an offline generated TSX corpus, not on real production React code; the generated components follow one template shape.
- The out-of-scope row is intentionally placed in files unshit treats as public API; its misses are expected by design and must not be read as in-scope recall failures.
- Hard negatives target near-miss shapes and do not prove global FP <= 2%; they are a sanity check.
- Scans run with `--no-cache` on default config. Project-specific config can change thresholds/counts.
- Import-cycle injections create new files and add a reachability import; this is slightly invasive but necessary to keep the shape realistic.

## Scope interpretation (measured in this run)

- `ts/unused-type-export` in scope: 93/94 pooled (98.9%, Wilson 95% [94.2%, 99.8%]); dev 46/47 (97.9%, [88.9%, 99.6%]), holdout 47/47 (100.0%, [92.4%, 100.0%]). The pre-scoping run documented previously in this file reported misses concentrated in files unshit treats as STAR-consumed entry/public API.
- Entry/public-API set (out of scope by design): 0/32 found pooled (0.0%, [0.0%, 10.7%]), dev 0/16 and holdout 0/16. These rows are excluded from in-scope recall and explain the earlier 45.6% figure; they are not detector regressions.
- STAR-consumed file counts before injection: hono 102, zod 59, execa 127, synthetic-tsx 1; remaining in-scope type-export target files: 122, 187, 2 and 41 respectively. execa's in-scope universe is tiny because its `test-d/*.test-d.ts` files are entry points by convention.
- `react/god-file` on the generated TSX corpus: 30/30 positives pooled (100.0%, [88.6%, 100.0%]), dev 15/15 and holdout 15/15; 0/20 near-miss negatives reported as false positives (0.0%, [0.0%, 16.1%]). Thresholds came from `src/detectors/god-file.ts` and `DEFAULT_CONFIG` (350 lines / 15 hooks, strict `>`); positives were 360 lines or 16 hooks, negatives exactly 350 lines or 15 hooks.
- The only in-scope misses are 1 `code/high-complexity` (119/120 pooled) and 2 `slop/redundant-catch` (118/120 pooled) injections plus 1 `ts/unused-type-export` injection. All four landed under `packages/integration/fixtures/`, a path segment excluded by default config, so those injected files are not part of the scan. They are reported as misses, not hidden or reclassified.
- `arch/import-cycle`, `deps/unlisted-dependency` and `ts/no-double-cast` were 120/120 pooled with 0/80 hard-negative false positives each. Results JSON: `benchmark/recall-extra/results.json`.
