# Changed-file and changed-line review rounds

On 2026-11-30 we compared release commit `9897671` with the working-tree patch to `src/core/changed-files.ts`. The acceptance criterion was exact membership in the selected package and exact line positions in the file the scanner reads. Expected results came from the fixture edits. Node v26.7.0, TypeScript 5.9.3 and Git 2.50.1 ran locally on macOS.

| Scenario | Expected | Release | Candidate |
|---|---|---|---|
| Untracked root `index.ts` beside an unchanged `pkg/index.ts`, scan `pkg` | Empty changed set | Included `index.ts` | Empty, CLI guard passes |
| Committed finding at line 3, local comment inserted at line 1 | Changed lines 1 and 4 | 1 and 3 | 1 and 4, guard and PR report the finding at 4 |
| New repository with a staged explicit `any` | Guard blocks | Exit 0 | Exit 1 |

The regression suite also checks that undoing the committed edit produces zero changed ranges and that a Git patch read error produces guard exit 3. Run `pnpm run build && node --test dist/tests/guard-changed-failures.test.js` to replay.

## Independent source-file replays

For each file below, copy the source into a fresh repository, trim trailing whitespace at EOF, append one newline and commit as the comparison base. Append and commit `setTimeout(() => {}, 3487);`. Prepend two local comment lines, then run `unshit pr . --base comparison --format json --no-cache`. Repeat after restoring the base contents. Count only the injected `slop/magic-timer` finding.

| Source | Expected line after shift | Release | Candidate | After restore (both builds) |
|---|---:|---|---|---|
| Hono `9c2f294`, `src/router.ts` | 106 | Missed | 106 | No timer finding |
| Execa `6f856d5`, `lib/ipc/forward.js` | 61 | Missed | 61 | No timer finding |

**Decision — IMPROVED.** Both known shifted findings were recovered. These were seeded edits on isolated real files. They measure change scoping, not the prevalence of bugs on real pull requests. No other reviewer or competing review tool participated.

The typecheck and 481 tests passed. The frozen suite (`node benchmark/frozen/run.mjs`) covered 188 cases across 11 rules. All 52 expected holdout findings were matched, all 78 hard negatives were quiet, and the evaluation split matched 77/77 findings with zero extras.

## Warm guard latency

`node benchmark/changed-latency.mjs --runs 9 --seed 20261129 --out /tmp/changed-latency.json` generated 1,000 TypeScript files and timed the file-scoped guard. After a warm-up scan and one edit, the median was 178.8 ms and p95 was 195.0 ms (9 runs). A second batch with no further edit measured 178.0 ms and 187.7 ms respectively (9 runs). Both batches met the benchmark targets. This is a point-in-time measurement of the candidate. No baseline timing or line-scoped latency comparison was performed.
