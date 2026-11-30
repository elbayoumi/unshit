# Study Report: N+1 Detection Tools for TypeScript / Prisma (with Phase 6 Benchmark)

**Status:** `incomplete` (`budget-stopped` searchers after 1 round; Phase 6 hands-on benchmark **completed** on the 3 shortlisted Tier A tools).
**Protocol:** `landscape-study` v0.2.
**Charter SHA-256:** `8f66e191f536838ca09e9cdca0d6175d6c8f61e9220e10cb796127f7e7ec48a5`.
**Benchmark SHA-256 (frozen before any tool run):** `70893633b9a3038babee5781fd5c50dedf787945baf4d64ca5e3fa88eeae8c34`.

## 1. Answer to the Charter Question
**Question:** Which existing tools can tell a TypeScript developer, from source code, that a Prisma (or other TS ORM) query runs once per loop iteration?
**Answer:** Three open-source static TypeScript tools exist on npm (`cardinal-cli`, `optiquery-linter`, `@pradeeppilot/scale-audit`), alongside 3 generic `no-await-in-loop` Tier B rules (ESLint, Biome, Oxlint) and 11 Tier C runtime tools. In our Phase 6 hands-on benchmark (`10` positive cases + `8` hard-negative cases + `3` ambiguous cases):
- `cardinal-cli@0.1.4` detected **7 / 10** positives (`7 / 8` eval, `0 / 2` holdout) with **0 / 8** false positives — catching all read loop forms (`for`, `for...of`, `for...in`, `while`, `.map`, `.forEach`, `this.db.*`) but missing all write/raw-SQL loops (`update`, `upsert`, `$queryRaw`).
- `optiquery-linter@1.0.1` (`prisma/no-n-plus-one`) detected **3 / 10** positives (`2 / 8` eval, `1 / 2` holdout) with **0 / 8** false positives — catching `for...of` reads/writes (`findUnique`, `update`, `upsert`) but missing `for`, `for...in`, `while`, `.map`, `.forEach`, `this.db.*`, and `$queryRaw`.
- `@pradeeppilot/scale-audit@0.4.1` was `not-run` (`env-unavailable`: refuses Node `v26.7.0`, requires `^22.23.4 || ^24.22.1 || >=26.12.1`).

**Confidence:** **High** for the measured behaviour of `cardinal-cli@0.1.4` and `optiquery-linter@1.0.1` on the benchmark; **Medium** for overall market completeness (`budget-stopped` 1-round search).

## 2. Comparison Table (Phase 6 Measured + Inspected)
| Tool | Version | License | Eval TP | Eval FP | Holdout TP | Holdout FP | Total TP / FP | Status |
|---|---|---|---:|---:|---:|---:|---|---|
| `cardinal-cli` | `0.1.4` | MIT | 7 / 8 | 0 / 6 | 0 / 2 | 0 / 2 | **7 / 10** TP, **0 / 8** FP | `measured` ([eval](runs/cardinal-eval.json), [holdout](runs/cardinal-holdout.json)) |
| `optiquery-linter` | `1.0.1` | — | 2 / 8 | 0 / 6 | 1 / 2 | 0 / 2 | **3 / 10** TP, **0 / 8** FP | `measured` ([eval](runs/optiquery-eval.txt), [holdout](runs/optiquery-holdout.txt)) |
| `@pradeeppilot/scale-audit` | `0.4.1` | MIT | — | — | — | — | — | `not-run` (`env-unavailable`, [log](runs/scale-audit-eval.txt)) |

*(Ambiguous eval cases `a1..a3`: both `cardinal-cli` and `optiquery-linter` flagged `a1_earlyReturn` and abstained on `a2_cursorPagination` and `a3_helperInLoop`.)*

## 3. Gaps
- **Not found in the searched scope as of 2026-11-25** ([`queries.jsonl`](queries.jsonl)): Commercial SAST tools (SonarQube, Snyk Code, Codacy, DeepSource) and academic JS/TS N+1 tools.

## 4. Options (for `unshit`)
1. **Adopt an existing tool:** Recommend `cardinal-cli` to users (low effort; risk: misses write/raw-SQL loops `update`/`upsert`/`$queryRaw`, and pulls `ts-morph`).
2. **Contribute upstream:** Add write/raw-SQL loop detection to `cardinal-cli` (medium effort; still external to `unshit`).
3. **Build `db/query-in-loop` in `unshit` (or do nothing):** Implement a zero-dependency TypeScript AST rule in `unshit` covering both read and write/raw-SQL Prisma calls across all loop forms (`for`, `for...of`, `for...in`, `while`, `.map`, `.forEach`, `Promise.all`) using this frozen benchmark as the baseline.

## 5. Recommendation & Dissent
- **Recommendation:** **Build `db/query-in-loop` in `unshit`** (Option 3) as a warning-only rule with fix suggestions (no auto-fix) and zero new dependencies, targeting **10 / 10 TP** and **0 / 8 FP** on this benchmark.
- **Dissent / Caveat:** `@pradeeppilot/scale-audit@0.4.1` was `not-run` due to Node version gating; if tested on Node `>=26.12.1` or `24.22.1+`, it could change the adopt-vs-build trade-off if it already achieves `10/10` with `0` FP.
- **Falsification condition:** If `@pradeeppilot/scale-audit` is run on a supported Node version and scores `>=9/10` TP with `0/8` FP and zero heavy dependencies, reconsider recommending it instead of building.

## 6. Limits & Protocol Measurement (§8)
- **Independence level:** `I2` across Searcher-1 (`beam-free`), Searcher-2 (`nemotron-3.5-super-vl-free`), Verifier (`big-pickle`), and Attacker (`deepseek-v4.1-flash-free`); Phase 6 executed by Coordinator (`Gemini 4 Hydrogen Medium`) in isolated `/tmp/nplus1-bench-env` with `--ignore-scripts`.
- **Coverage:** Overlap `m = 0` (`n1 = 14, n2 = 3`). Sentinel recall invalidated by Attacker Finding 5 (`semgrep-rules` had 0 public JS/TS Prisma/N+1 rules).
- **Not-run tools:** `@pradeeppilot/scale-audit@0.4.1` (`env-unavailable`).

## 7. Expiry Date
`2027-02-23` (90 days from 2026-11-25).
