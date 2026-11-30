# Attack — N+1 landscape-study pilot (2026-11-25)

Attacker: independent. Took no part in searching, screening or verifying.
Inputs read: `charter.md`, `screening.md`, `claims.jsonl`, `coverage.md` only.
`queries.jsonl` and `searchers/` were **not** read.

Budget used: **10 / 10 searches** (gh / npm registry / curl). No package downloaded, installed,
built or executed; no tarball fetched; no sign-up, no spend. All statements below are from registry
metadata, public repo file contents and GitHub API responses.

Verdict in one line: **the study's single-most decision-bearing conclusion — "Tier B = 0" and
"only one static DB-query-in-loop rule exists" — does not survive.** Two installable, published,
100%-static Tier A tools were missed, and the most widely installed Tier B rule shape in the
ecosystem (ESLint core / Biome / Oxlint `no-await-in-loop`) was never in the candidate universe.

---

## 1. Logged searches

| # | Query / endpoint | Channel | What I looked at |
|---|---|---|---|
| S1 | `repos/semgrep/semgrep-rules/git/trees/develop?recursive=1` (4933 paths), filtered for `prisma\|n.?plus.?one\|n+1\|loop`, and for `sequelize\|typeorm\|knex\|mongoose\|drizzle` | `gh api` | Full public Semgrep rule corpus. **Zero** Prisma / N+1 / await-in-loop JS-TS rules. Only ORM rules are `javascript/aws-lambda/security/{knex,sequelize}-sqli`. |
| S2 | npm search `prisma n+1` | `registry.npmjs.org/-/v1/search` | 25 results — all `@prisma/*` first-party packages, adapters, schema fixers. No N+1 linter (npm's fuzzy ranking buried them). |
| S3 | npm search `no-await-in-loop` | npm search | 15 results, none relevant — confirms npm search cannot surface core-ESLint rule names. |
| S4 | npm search `n-plus-one` | npm search | 15 results, none relevant. |
| S5 | npm search `query-in-loop` | npm search | 15 results, none relevant. |
| S6 | npm search `no-n-plus-one` | npm search | 15 results; only `eslint-plugin-n` (Node.js rules, unrelated). |
| S7 | `semgrep.dev/api/v1/registry/rules?q=n+1` and `semgrep.dev/c/r/javascript` | `curl` | API 404; public JS registry page (437 KB) contains **no** `prisma` or `n+1` token. Corroborates S1. |
| S8 | `search/code?q=noAwaitInLoop+repo:biomejs/biome` | `gh api` | 7 hits incl. `crates/biome_js_analyze/src/lint/performance/no_await_in_loops.rs` + rule-options + tests. |
| S9 | `search/code?q=no_await_in_loop+repo:oxc-project/oxc` | `gh api` | 4 hits incl. `crates/oxc_linter/src/rules/eslint/no_await_in_loop.rs` + snapshot tests. |
| S10 | `search/repositories?q=prisma n+1 linter` **and** `search/repositories?q=eslint-plugin query-in-loop` | `gh api` | 3 repos (all static, N+1-targeting); 0 repos respectively. Produced Findings 1–2. |

Verified by direct read afterwards (**not** searches): `registry.npmjs.org/cardinal-cli`,
`registry.npmjs.org/@pradeeppilot%2Fscale-audit`, repo contents/trees/files for cardinal and
Scale-audit, `eslint/eslint` `docs/src/rules/no-await-in-loop.md`.

---

## 2. Findings

### Finding 1 — Tier A miss: `cardinal` / `cardinal-cli` (open)

A published, MIT, 100%-static, AST-based TS/JS N+1 linter that is absent from all 17 candidates.

- Repro: `gh api "search/repositories?q=prisma%20n%2B1%20linter"` → 3 items, first is
  `AnujChhikara/cardinal`, description *"A database-aware static linter for TypeScript/JavaScript —
  catches N+1 loops, unbounded reads, and over-fetching. 100% static."*
- npm: `cardinal-cli@0.1.4`, published **2026-07-19**, MIT, 5 versions
  (`https://registry.npmjs.org/cardinal-cli`). README badge + `packages/cli/package.json`
  `"bin": {"cardinal": "./dist/bin.js"}` → installable CLI, `npm i -D cardinal-cli && npx cardinal`.
  Also shipped as a VS Code / Open VSX extension.
- Mechanism (read, not inferred):
  `packages/core/src/rules/n-plus-one.ts` filters `QueryDescriptor`s on `d.inLoop` and
  `operation === "read" | "unknown"`, suppresses provably-small bounds, escalates large bounds.
  `packages/core/src/adapters/prisma.ts` classifies calls by **method-name sets**
  (`findMany/findFirst/findUnique/count/aggregate/groupBy`, `create*`, `update*`, `delete*`) —
  i.e. not by a literal `prisma.` text prefix. `packages/core/src/loop.ts` defines `isInsideLoop`
  over `for-of`, `for-in`, C-style `for` and `while`/`do-while` **only when the condition references
  `.length`/`.size`**, plus `map`/`forEach`/`flatMap` callbacks.
- Consequence: this is *strictly broader* than the study's only Tier A item (C1), which the study
  itself records as `for...of` only with a literal `prisma.` prefix (OQ-04, screening line 57).
  The pilot's build/adopt branch is therefore built on a false premise that C1 is the ceiling.
- Status: **open** (not screened by the study; not in `claims.jsonl`; not in `screening.md`).

### Finding 2 — Tier A miss: `@pradeeppilot/scale-audit` (open)

Second published, MIT, static, Prisma-aware N+1 tool absent from the candidate set.

- Repro: same `gh` repo search as Finding 1.
- npm: `@pradeeppilot/scale-audit@0.4.1`, published **2026-11-19**, MIT, 15 versions
  (`https://registry.npmjs.org/%40pradeeppilot%2Fscale-audit`) — a real release cadence, not a stub.
- README: *"Static, read-only audit … flags N+1 queries … No code execution, no runtime agent."*
  Sample output shows ORM `Prisma` and a finding *"ORM/database call awaited inside a loop; this is
  an N+1 pattern"* with `file:line`.
- Mechanism (read): `src/detectors/n1.ts` is a `typescript`-compiler-API detector over
  `forEach/map/flatMap/filter` callbacks using `isOrmCall` from `src/detectors/common.ts`;
  separate `src/detectors/sequentialAwait.ts` handles sequential awaits.
- Status: **open**.

### Finding 3 — `EX-05` / screening line 17 / line 58 are broken as written (open)

Claim EX-05: *"No candidate is a static generic async-work-in-loop rule that avoids DB-call
identification; Tier B count is zero,"* status `verified`, decision-bearing. This is false at the
level of the charter's question ("which existing tools can tell a TypeScript developer, from
source code…"). The canonical Tier B rule is **ESLint core `no-await-in-loop`**:

- `eslint/eslint` → `docs/src/rules/no-await-in-loop.md` exists (blob sha `54aa81cd0567…`, 7091 bytes,
  front-matter `rule_type: problem`); doc rationale is exactly *"performing an `await` as part of
  each operation may indicate …"* — static, generic, no database identification, no execution.
  `https://github.com/eslint/eslint/blob/main/docs/src/rules/no-await-in-loop.md`
- It is not in `screening.md`, not in `claims.jsonl`, and Tier B is reported as `0` in both the
  table (line 47) and the overlap matrix in `coverage.md` (line 14).

Precise scope of the break: EX-06's arithmetic (1+0+11+5 = 17) **holds** and the statement is true
*of those 17 rows*. The defect is that a `verified`, decision-bearing claim about the market was
derived from a set that never contained the default rule of that exact shape — and `coverage.md`
line 14 then reports `Tier B | 0` as a recall result rather than a selection artefact.
- Status: **open**. Minimum fix: re-scope EX-05 to "within the 17 candidates", and add the three
  Tier B rows below.

### Finding 4 — Tier B is at least 3 rules, in 3 independent ecosystems (open)

| Tool | Rule | Evidence (read) | Static? | Identifies DB call? |
|---|---|---|---|---|
| ESLint (core) | `no-await-in-loop` | `docs/src/rules/no-await-in-loop.md` | yes | no |
| Biome | `noAwaitInLoops` | `crates/biome_js_analyze/src/lint/performance/no_await_in_loops.rs`, `crates/biome_rule_options/src/no_await_in_loops.rs`, config/category registration, `tests/specs/performance/noAwaitInLoops/` | yes | no |
| Oxlint (oxc) | `no-await-in-loop` | `crates/oxc_linter/src/rules/eslint/no_await_in_loop.rs`, registered in `rules.rs` + `generated/rule_runner_impls.rs`, snapshot `eslint_no_await_in_loop.snap` | yes | no |

All three match charter criterion B verbatim: *static, generic "async work in a loop" rules that do
not identify database calls.* Biome's placement in the **performance** group is notable: the
maintainers treat await-in-loop as a performance concern, which is the framing a `db/query-in-loop`
rule would extend. Any "adopt or contribute" decision should evaluate extending one of these
(they already own loop scoping, autofix plumbing and 3 linter front-ends) rather than assuming no
B rule exists to extend (screening line 58).
- Status: **open**.

### Finding 5 — Sentinel #2 has no public artefact; the 1/2 recall figure is unsound (open)

`coverage.md` §1 records Sentinel 2 as *"semgrep (JS/TS ORM query-in-loop rules)"* and marks it
**Missed**, yielding recall 1/2 (50%) and feeding §3.

- S1 traversed the complete public `semgrep/semgrep-rules` tree (4933 paths, default branch
  `develop`, pushed 2026-11-19): no path matches `prisma`, `n-plus-one`, `n+1`, `n1`, or
  await-in-loop for JS/TS. ORM-related JS rules are security-only
  (`javascript/aws-lambda/security/knex-sqli.yaml`, `…/sequelize-sqli.yaml`).
- S7 independently found no `prisma`/`n+1` token on the public `semgrep.dev/c/r/javascript` registry
  page.
- The only DB-in-loop static rules in the corpus are **Apex**: `apex/lang/performance/ncino/
  operationsInLoops/{AvoidSoqlInLoops,AvoidSoslInLoops,AvoidNativeDmlInLoops}` — excluded by
  language, but they prove the rule *shape* is well established outside JS.

Therefore either (a) the sentinel names a rule that does not publicly exist, in which case "Missed"
is the wrong verdict and 50% recall understates the run, or (b) it refers to a private/commercial
Semgrep registry rule that no searcher could have reached by instruction — in which case it is not a
valid recall probe. Either way the number should not be quoted as a quality signal.
- Status: **open**; resolvable only by the coordinator publishing the sentinel text
  (its hash is `448463fb…`, stored outside the study dir — I did not read it, per instruction).

### Finding 6 — `coverage.md` §3 skips a Chapman estimate that its own table makes computable (open)

`omitted: m < 7` is stated but no estimate is given, and "Chapman estimate" is mislabelled: with
`m = 0` overlap, `n₁ = 14`, `n₂ = 3` (overlap matrix, lines 11–17):

```
N̂ = (n₁+1)(n₂+1)/(m+1) − 1 = (15 × 4)/1 − 1 = 59
unseen ≈ 59 − 17 = 42
```

So the study's own table implies roughly **2.5× more unseen items than seen ones**, not a small
residual. That is not a refutation of "we claim no saturation" (the study correctly abstains), but
it is a direct quantitative contradiction of any downstream reading of 17 items as "the market".
My own yield corroborates it: 2 Tier A + 3 Tier B items from 10 searches, all outside the 17.
- Status: **open**.

### Finding 7 — Internal consistency checks that PASSED (recorded for honesty)

- EX-06 counts: `A=1, B=0, C=11, Excluded=5` sums to 17 and matches the table's ID lists. **Holds.**
- Overlap matrix totals (14 + 3 + 0 = 17) match the counts table. **Holds.**
- Screening line 57's caveat is correctly hedged: *"Only **one** static DB-query-in-loop rule exists
  in this pilot set"* — true as written. The failure is downstream: the charter's
  "adopt / contribute / skip" decision reads it as a market statement.
- OQ-01…OQ-07 and EP/V2/NC/NP/QG/QP/EX/AD claims: **not re-tested** — out of attack budget, and
  nothing in the files I did read contradicts them. Absence of a break here is not a clean bill.

### Boundary note (not a finding)

`abhi12337/pg-launch-check` (Python, MIT, pushed 2026-11-13) statically flags N+1 against Prisma /
Drizzle SQL. It is excluded correctly: the tool is Python and its target is SQL, not JS/TS source.
Recording it so a later round does not re-litigate it.

---

## 3. Claim-by-claim attack result

| Claim | Attack | Status |
|---|---|---|
| EX-05 (Tier B = 0, "no candidate is a generic async-in-loop rule") | Broken as a market claim — ESLint core, Biome, Oxlint all qualify | open |
| EX-06 (counts A=1/B=0/C=11/Ex=5) | Holds arithmetically; only the caption "Tier B" is misleading | holds |
| screening line 17 / line 58 ("Tier B is empty") | Same break as EX-05 | open |
| coverage §1 (sentinel recall 1/2 = 50%) | Sentinel #2 has no public artefact in semgrep-rules or the JS registry | open |
| coverage §3 (`omitted: m < 7`) | Estimator not computed; own numbers give N̂=59, unseen≈42 | open |
| screening line 57 (C1 is the only static DB-loop rule *in this set*) | Holds as written; 2 more exist outside the set (Findings 1–2) | holds, set-scoped |
| OQ-01…OQ-07, EP/V2/NC/NP/QG/QP/EX/AD | Not re-tested (budget) | untested |

## 4. Minimum repair for the next round

1. Re-scope EX-05/EX-06 to "within the 17 screened candidates" and add a **Tier B** section with
   ESLint core / Biome / Oxlint `no-await-in-loop`.
2. Add cardinal (`cardinal-cli@0.1.4`) and `@pradeeppilot/scale-audit@0.4.1` to Tier A, then
   re-run the build/adopt comparison — C1 is no longer the strongest static prior art.
3. Either publish Sentinel 2's text or drop the 50% recall figure; state sentinels must be
   demonstrably reachable through the permitted channels.
4. Compute the Chapman estimate instead of omitting it, and report unseen ≈ 42 next to the 17 rows.
5. Note for the protocol itself: npm keyword search is the wrong instrument for rule names
   (`no-await-in-loop` returned 0 relevant hits in 4 of 6 npm queries), while the `gh` code/repo
   search API found all 5 of my items. The pilot's channel mix should be recorded as a protocol
   defect, not a searcher defect.

## 5. Limits of this attack

- 10 searches, one round, no hands-on execution. Findings 1–2 are `inspected` only: I read rule and
  adapter source and registry metadata, and did **not** run either tool, so I cannot and do not
  claim their rules fire correctly on real Prisma code.
- Behaviour claims about cardinal/Scale-audit precision or false-positive rate are **untested**.
- Star counts (0★ on both repos) are not a screening criterion in the charter; I flag them only so
  the screener does not mistake recency/low adoption for irrelevance.
- Finding 5 cannot be closed without the sentinel text, which is outside the study directory and
  outside my read permission.
