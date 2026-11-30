# Coverage Check — Pilot: N+1 Detection Tools for TypeScript / Prisma

## 1. Sentinel recall
Sentinels frozen before search (SHA-256 `448463fb5718b9d2ac475f96b4ea46300b6093216092a610b75970ac77afe9c8`, stored outside study dir):
1. `eslint-plugin-prisma` — **Found** by Searcher-2 (`s2.q3`, npm search). Later screened as `Excluded` (no query-in-loop rule).
2. `semgrep (JS/TS ORM query-in-loop rules)` — **Missed** by both searchers. Searcher-2 queried npm for `semgrep prisma` (`s2.q5`) and noted Semgrep rules live on `semgrep.dev`, not npm; neither searcher queried `semgrep.dev` or Semgrep's GitHub rules repo directly.

**Sentinel recall (pre-steering):** `1 / 2` (50%).

## 2. Overlap matrix
| Tier | Searcher-1 only | Searcher-2 only | Both | Total |
|---|---:|---:|---:|---:|
| Tier A (included) | 1 | 0 | 0 | 1 |
| Tier B (async-in-loop) | 0 | 0 | 0 | 0 |
| Tier C (runtime/APM) | 11 | 0 | 0 | 11 |
| Excluded | 2 | 3 | 0 | 5 |
| **Total** | **14** | **3** | **0** | **17** |

## 3. Unseen-item indicator (Chapman estimate)
`omitted: m < 7` (`m = 0` overlap between Searcher-1 and Searcher-2).

## 4. Saturation & stop reason
- **Rounds:** 1 round (pilot).
- **Stop reason:** `budget-stopped` (Searcher-1 used 12/12 searches; Searcher-2 used 12/12 searches). No saturation claimed.
