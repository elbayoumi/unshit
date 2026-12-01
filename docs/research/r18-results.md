# Round 18 results: unshit vs knip on unused code

Criteria are in [r18-protocol.md](./r18-protocol.md). Its dated notes list every
departure from them; read the 2026-11-30 note before relying on these numbers.

- Verdict set: zustand, uptime-kuma, excalidraw, rallly. umami and trpc are excluded
  (knip could not load their config files).
- unshit at the `oc/r18-integration` branch, knip 6.48.0.
- 1104 matched claims, 356 sampled and judged, 72 judged a second time. The two
  judges disagreed on 3.
- No fix was made from a holdout finding before these numbers were recorded.

## Verdict per rule

| Rule | unshit precision / relative recall | knip precision / relative recall | Precision diff (95%) | Recall diff (95%) | Pooled true (est.) | Verdict |
|---|---|---|---|---|---|---|
| `ts/unused-export` | 83.9% / 75.9% | 78.0% / 63.0% | +6.0 [-5.5, +17.1] | +12.8 [+3.0, +22.4] | 398.2 | **Ahead** |
| `ts/unused-type-export` | 65.2% / 83.8% | 100% / 45.3% | -34.8 [-46.4, -23.2] | +38.5 [+27.8, +46.5] | 123.7 | **Trade-off** |
| `deps/unused-dependency` | 40.3% / 61.5% | 60.0% / 92.5% | -19.7 [-28.5, -10.9] | -31.0 [-44.3, -17.5] | 58.4 | **Behind** |
| `ts/unused-file` | 8.5% / 94.0% | 4.5% / 56.9% | +4.0 [+1.7, +6.4] | +37.1 [+11.2, +100] | 19.8 | **Inconclusive** |

Differences are unshit minus knip, in percentage points. Every rule has sampled true
items in at least 3 projects. This is a per-rule result; it supports no overall
"better than knip" claim. Relative recall cannot see what both tools missed.

`ts/unused-file` has very low precision for **both** tools on these projects.

### Sample

| Rule | Claims: unshit only / knip only / both | unshit only T/F/U | knip only T/F/U | both T/F/U |
|---|---|---|---|---|
| `ts/unused-file` | 16 / 46 / 202 | 8/7/1 | 1/38/1 | 1/19/0 |
| `ts/unused-export` | 205 / 167 / 155 | 28/11/1 | 23/17/0 | 20/0/0 |
| `ts/unused-type-export` | 123 / 20 / 36 | 22/18/0 | 20/0/0 | 20/0/0 |
| `deps/unused-dependency` | 44 / 45 / 45 | 4/36/0 | 20/20/0 | 14/6/0 |

## The three disagreements

| Claim | First | Second | Third |
|---|---|---|---|
| r18-303: uptime-kuma, devDependency `test` (knip only) | undecidable | true | true |
| r18-201: excalidraw, file `components/Paragraph.tsx` (unshit only) | true | false | unresolved |
| r18-210: excalidraw, export `actionChangeArrowType` (unshit only) | true | false | unresolved |

For r18-201 and r18-210 neither judge found an importer. The second judge answered
`false` because `packages/excalidraw/package.json` publishes a `"./*"` types subpath.
The first judge used that same reason to answer `false` on other claims (for example
r18-214, r18-266, r18-336, all types) but not on these two. Both are entered as
`undecidable`.

## Sensitivity

All 27 combinations of true / false / undecidable for r18-201, r18-210 and r18-303:

| Rule | Verdict across the 27 | Range |
|---|---|---|
| `ts/unused-export` | always Ahead | precision diff +5.0 to +6.4, recall diff +12.0 to +13.2 |
| `ts/unused-type-export` | always Trade-off | unchanged by these claims |
| `deps/unused-dependency` | always Behind | precision diff -19.7 to -18.4, recall diff -31.0 to -29.6 |
| `ts/unused-file` | Ahead or Inconclusive | precision diff +3.8 to +4.2, recall diff +35.4 to +38.6 |

The `ts/unused-file` verdict depends only on r18-201:

| r18-201 | Pooled true (est.) | Verdict |
|---|---|---|
| true | 20.3 (meets the minimum of 20; no bound flips) | Ahead |
| false | 19.3 | Inconclusive |
| undecidable (as recorded) | 19.8 (below 20; the bounds can also flip it) | Inconclusive |

No further judge was asked. By then it was known that one vote on one claim decides
this verdict, so choosing another judge would have meant choosing with the outcome in view.

## Split by "ships knip config"

Required by the protocol. Only rallly ships a knip config. That side is one project,
and on the other side only 2 of the 3 projects have sampled true items for each rule,
below the minimum of 3: **every subset verdict is Inconclusive**. The numbers are descriptive. Each cell is precision / relative recall.

| Rule | rallly: unshit | rallly: knip | rallly pooled true | Other three: unshit | Other three: knip | Others pooled true |
|---|---|---|---|---|---|---|
| `ts/unused-file` | 83.3% / 100% | 34.8% / 53.3% | 15.0 | 0.6% / 49.2% | 0.6% / 50.8% | 2.4 |
| `ts/unused-export` | 93.2% / 79.0% | 93.8% / 63.8% | 238.4 | 68.7% / 73.6% | 57.4% / 62.3% | 147.5 |
| `ts/unused-type-export` | 100% / 84.2% | 100% / 49.5% | 101.0 | 12.4% / 69.7% | 100% / 45.5% | 13.2 |
| `deps/unused-dependency` | 60.8% / 60.6% | 96.6% / 93.5% | 35.1 | 23.2% / 58.5% | 34.4% / 90.0% | 21.4 |

Much of unshit's pooled precision comes from rallly. Outside it,
`ts/unused-type-export` precision is 12.4% against knip's 100%. A project's knip
config and the project itself cannot be separated with one such project.

## Speed

**Not yet measured under valid conditions.** Speed never enters a verdict.

Median wall time in ms, first run (2026-11-29, 1-minute load 13 to 16 on 15 cores,
so provisional):

| Project | unshit | knip |
|---|---|---|
| zustand | 190 | 331 |
| uptime-kuma | 741 | 471 |
| excalidraw | 2143 | 778 |
| rallly | 1746 | 947 |

A re-run on 2026-11-30 is rejected: see the protocol note.

## What to look at next

These four projects are development data from now on.

1. `deps/unused-dependency` false positives (36 of 40 sampled unshit-only claims).
2. `ts/unused-type-export` false positives outside rallly (18 of 40 unshit-only
   claims judged false overall).
3. `ts/unused-file` false positives from both tools.

A later claim of improvement needs new projects that were not used for these fixes.

## Reproduce

`benchmark/r18/run.mjs`, `sample.mjs`, `metrics.mjs`. Project checkouts, raw tool
output, the sample key, judge verdicts (accepted and rejected) and session logs are
kept outside the repository in the local benchmark directory, so the verdicts cannot
be re-checked from the repository alone.
