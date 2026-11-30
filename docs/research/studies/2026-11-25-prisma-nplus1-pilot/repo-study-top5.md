# Repo study — top 5 static JS/TS ORM/DB linters (2026-11-25)

**Purpose.** Source-level study of the detector architecture and AST logic of the tools that
matter for a possible `db/query-in-loop` rule in `unshit`. This is a **code-inspection** study:
no tool was installed, built or executed by this study, and no new benchmark was run. The TP/FP
numbers quoted below come from the frozen Phase 6 benchmark in [`REPORT.md`](REPORT.md); every
statement about *how* a tool detects something comes from source that was actually read.

**Sources read.**

| # | Tool | Source inspected | Evidence level |
|---|---|---|---|
| C | `cardinal-core@0.1.4` + `cardinal-cli@0.1.4` | `/tmp/nplus1-bench-env/node_modules/cardinal-core/dist/index.js` (1,597 lines), `dist/index.d.ts`, `cardinal-cli/dist/bin.js`, both READMEs | `inspected` + `measured` in `REPORT.md` |
| O | `optiquery-linter@1.0.1` | `/tmp/nplus1-bench-env/node_modules/optiquery-linter/dist/index.js` (bundled rules), `dist/cli/index.js`, `dist/index.d.ts`, README (288 lines) | `inspected` + `measured` in `REPORT.md` |
| S | `gajus/eslint-plugin-sql` | `src/utilities/isSqlQuery.ts`, `src/rules/noUnsafeQuery.ts`, `src/factories/createRule.ts` | `inspected`, not run |
| P | `lucas-gregoire/eslint-plugin-prisma` | `src/rules/no-unsafe.ts`, `src/rules/require-select.ts`, `src/utils/create-rule.ts`, `src/utils/find-namespace-name-of-type.ts` | `inspected`, not run |
| T | `alokraj68/eslint-plugin-typeorm-enterprise` | `src/utils/ast.ts`, `src/utils/types.ts`, `src/rules/{no-raw-query,no-interpolated-where,no-entity-manager-query,prefer-transaction-for-multiple-writes}.ts` | `inspected`, not run |

**Discovery with `gh search repos` (documented, not saturated).**

- `gh search repos "eslint-plugin-prisma" --limit 15` → 8 repos; highest-starred
  `sumancbd/eslint-plugin-prisma-soft-delete` (14★, schema/soft-delete, no query-in-loop rule),
  then `lucas-gregoire/eslint-plugin-prisma` (2★) → chosen as **P**.
- `gh search repos "eslint-plugin-sql" --limit 20 --sort stars` → 11 repos; top
  `gajus/eslint-plugin-sql` (113★) → chosen as **S**; same query also surfaced the TypeORM plugin
  `alokraj68/eslint-plugin-typeorm-enterprise` → chosen as **T** for a second ORM with real
  query-call AST logic.
- The other examples in the request were explicitly checked and **not resolvable via
  `gh search repos`**: `gh search repos "noctcore"` returned only the org profile and its site
  (no `eslint-plugin-prisma` repo); `gh search repos "scale-audit linter"` and
  `gh search repos "pradeeppilot"` returned no matching plugin repo (the pilot already records
  `@pradeeppilot/scale-audit@0.4.1` as `not-run`, `env-unavailable`). `gh search repos "prisma
  n+1"` returned only `dickfickling/prisma-n1` (1★).
- Repo metadata read with `gh api repos/<repo>`: C `AnujChhikara/cardinal` 0★ pushed
  2026-07-19; O `rubenmuqui/optiquery-linter` 0★ pushed 2026-11-14; S 113★ pushed 2026-01-12;
  P 2★ pushed 2026-08-10; T 0★ pushed 2026-10-22. GitHub reports no detected SPDX license for
  the three GitHub-only repos; the three npm packages declare MIT (C/O via `package.json`, O via
  README link).

---

## 1. The five tools at a glance

| Tool | Architecture | Runtime deps | N+1 / query-in-loop rule? | Measured on pilot benchmark |
|---|---|---|---|---|
| **C** Cardinal | `parse → collectQueries → adapters → rules → suppression → config`; CLI = `fast-glob` + `analyzeSource()` | `ts-morph@23`, `node-sql-parser@5`, `yaml` (+ `fast-glob` in CLI) | **Yes** (`n-plus-one`) | **7/10 TP, 0/8 FP** (`REPORT.md`) |
| **O** OptiQuery | `OptiQueryEngine` holds one `ts-morph` Project; each rule independently walks descendants; engine post-filters suppression comments; `--fix` mutates AST | `ts-morph@22`, `node-sql-parser@5`, `cac`, `chalk` | **Yes** (`prisma/no-n-plus-one`) | **3/10 TP, 0/8 FP** (`REPORT.md`) |
| **S** eslint-plugin-sql | ESLint visitor on `TemplateLiteral`; SQL identified by parsing the text with `sql-parse` | `sql-parse`, `sql-formatter`, `@typescript-eslint/utils`, `lodash`, `multiline-ts`, `debug`; ESLint peer | No | Not run |
| **P** eslint-plugin-prisma | ESLint `RuleCreator` visitors on `CallExpression`, method-name allowlist | `@typescript-eslint/utils`, `@typescript-eslint/types`; ESLint peer | No | Not run |
| **T** typeorm-enterprise | ESLint visitors + shared `utils/ast.ts` callee parsing + optional type-aware receiver gate via parser services | ESLint peer only; `dependencies` field absent, so no runtime `typescript` import | No (closest: multiple writes per function) | Not run |

Only **C** and **O** answer the charter question. S/P/T are included as the nearest static
ORM/DB-lint architectures that can teach unshit how to recognise query calls and avoid FPs;
none of them contains a loop rule, so no loop behaviour should be attributed to them.

---

## 2. How each identifies Prisma / ORM client calls

### C — Cardinal (`dist/index.js:69–171, 526–700, 1236–1259`)
- `findQueryCandidates()` returns every `CallExpression` **and** `TaggedTemplateExpression`; each
  candidate is offered to an ordered adapter chain `[drizzle, prisma, typeorm, mongoose,
  rawSql, heuristic]`; **first match wins**, producing a `QueryDescriptor`
  (`orm`, `operation`, `target`, `filters`, `hasLimit`, `inLoop`, `awaited`, `confidence`).
- Prisma is matched **by AST shape + method-name sets, not by the literal text `prisma.`**:
  callee must be a `PropertyAccessExpression`, `expr.getName()` must be in
  `READ_METHODS` (`findMany`, `findFirst`, `findUnique`, `findUniqueOrThrow`,
  `findFirstOrThrow`, `count`, `aggregate`, `groupBy`), `WRITE_METHODS` (`create`,
  `createMany`, `update`, `updateMany`, `upsert`) or `DELETE_METHODS` (`delete`, `deleteMany`);
  receiver must be a property access `client.model`, whose base may be an `Identifier`
  **or another property access** — so `this.db.user.findUnique(...)` and
  `db.clients.tenant.user.findMany(...)` both match. There is **no import check and no
  type-checker**.
- Other adapters: Drizzle requires `db.query.table.{findMany,findFirst}`; Mongoose requires a
  model-shaped receiver (`/^[A-Z]/` or `*Model`) and method sets incl. `find`/`findOne`;
  TypeORM uses `getRepository/getTreeRepository/...`, name suffixes `*Repository|*Repo`,
  manager names (`manager`, `em`, `dataSource`, ...) and uppercase entity first args; raw SQL
  accepts a tag named exactly `sql` or methods `query|execute|raw` with a string/template arg,
  then regex-keyword classifies. The fallback `heuristicAdapter` only accepts **awaited** calls
  with strong/weak verbs and a data-source-looking receiver leaf (`db`, `prisma`, `repo`, ...).
- `operationFor()` maps methods to `read|write|delete`; the **`n-plus-one` rule filters to
  `read|unknown` only** (`:809`). That is why P6 (`prisma.user.update`) and H2 (`upsert`) were
  missed in Phase 6 even though the adapter recognises them: they become descriptors with
  `operation: "write"` and are deliberately excluded by the rule.

### O — OptiQuery (`dist/index.js`, bundled rules)
- Every rule calls `sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)` (or
  `TaggedTemplateExpression`) itself; there is no shared descriptor layer.
- `prisma/no-n-plus-one`, `no-over-fetching`, `no-deprecated-find-one`,
  `no-unbounded-mutation`, `no-offset-pagination-without-order` all use a **literal text prefix
  test on the callee**: `call.getExpression().getText().startsWith("prisma.")` (plus a method
  suffix such as `.findMany`). Aliased clients (`db`, `this.db`) are invisible — the README
  calls this out as a known limitation.
- `prisma/no-unbounded-query` is the exception: it matches **any** property access named
  `findMany`, with no receiver check at all.
- Raw SQL: call expression whose callee text `endsWith("query")` with a string-literal first
  arg, or tagged template whose tag text `endsWith("$queryRaw")`/`"$executeRaw"`. Dynamic SQL
  resolution follows an `Identifier` to `getSourceFile().getVariableDeclaration(name)` and
  tests the initializer for `TemplateExpression`/`BinaryExpression`.
- No import resolution, no type info, no knowledge of Prisma schema.

### S — eslint-plugin-sql
- Does **not** recognise ORM clients. It visits every `TemplateLiteral`, concatenates
  `node.quasis[].value.raw` with the literal `'foo'` in place of `${...}`, optionally replaces a
  configured `ignorePattern` with `'foo'`, and asks `sql-parse.parse()` whether the result is
  SQL. If it parses, the plugin checks the parent tag name (`tag.name`, `tag.object.name`,
  `tag.callee.object.name`, or legacy `parent.name`) against the configurable `sqlTag`
  (default `sql`) and reports an untagged query. `allowLiteral: true` skips templates with a
  single quasi (no interpolation).

### P — eslint-plugin-prisma
- Both rules use the same minimal call matcher: `CallExpression` whose `callee.type ===
  MemberExpression`, whose `property.type === Identifier`, and whose `property.name` is in a
  configurable list. `no-unsafe` defaults to `['$queryRawUnsafe', '$executeRawUnsafe']`;
  `require-select` defaults to `['findFirst', 'findFirstOrThrow', 'findMany', 'findUnique',
  'findUniqueOrThrow']`.
- **No receiver check, no import check, no client-name check** — any object exposing those
  method names is treated as Prisma. The repo does contain
  `src/utils/find-namespace-name-of-type.ts` (walks `ts.Symbol.parent` for a `Namespace` flag),
  but a GitHub code search shows only the helper file itself; it is **not wired into either
  rule**. `getParserServices` in `require-select` is used only to read the first argument's
  original TS text to infer indentation for a suggestion fix, not for type resolution.

### T — eslint-plugin-typeorm-enterprise
- Shared `getCalleeInfo(callee)` returns `methodName` + `objectName` for `Identifier`,
  non-computed `MemberExpression` and computed member with a string literal.
- Syntactic gates: method-name sets per rule (`query|execute|raw`; `where|andWhere|orWhere|
  having`; `save|remove|insert|update|delete|upsert|...`), configurable allowlists
  (`allowedObjectNames`, `allowedOperations`, `ignorePatterns`), leading-SQL-keyword regex,
  and receiver names (`manager`, `entityManager`) or factory calls (`getManager`,
  `getEntityManager`).
- Optional **type-aware refinement**: `receiverMatchesTypes()` uses
  `context.sourceCode.parserServices`, maps the ESTree node to a TS node, gets the type at that
  location from the checker, walks base types/union members, and accepts a symbol only if its
  name is in a TypeORM set (`Repository`, `EntityManager`, `SelectQueryBuilder`, ...) **and**
  one declaration's source-file path includes `typeorm`. It returns `null` when no type info is
  available; `receiverPassesTypeGate()` then returns `true` (AST-only fallback). Under oxlint
  the type gate is always inactive.

---

## 3. How each detects loops

| Loop form | C (Cardinal) | O (OptiQuery) | S / P / T |
|---|---|---|---|
| `for...of` | yes, unconditional ancestor (`getFirstAncestor(isCollectionLoop)`) | **only form supported** | none |
| `for...in` | yes, unconditional | no | none |
| classic `for` | only if condition text matches `/\.(length\|size)\b/` | no | none |
| `while` / `do...while` | only if expression text matches `/\.(length\|size)\b/` (`while (true)` is **not** a loop) | no | none |
| `.map` / `.forEach` / `.flatMap` | yes: ancestor `CallExpression` whose callee is a `PropertyAccessExpression` named one of those three | no | none |
| `Promise.all` | no direct rule, but `Promise.all(xs.map(...))` is caught **via the `.map` ancestor** | no | none |
| nested/helper function called from loop | no: ancestor-only, so A3 (`fetchOne(id)` inside a loop) abstains | no | none |

- Cardinal's loop logic is one small module (`// src/loop.ts`, `dist/index.js:41–65`)
  reused by all adapters via `inLoop: isInsideLoop(node)`; the driving-set analysis
  (`resolveDrivingSet`, `:1061–1111`) separately connects `for (const x of xs)` / `xs.map(...)`
  back to the variable declaration and to a producer query descriptor.
- OptiQuery's entire N+1 rule is
  `getDescendantsOfKind(ForOfStatement)` → nested `CallExpression` filtered by the `prisma.`
  prefix (two `filter` calls, ~12 lines). Measured consequence: P1, P3 and P6 in eval and H2 in
  holdout were caught; P2, P4, P5, P7, P8, H1 were not (`REPORT.md`, `runs/optiquery-eval.txt`).
- S/P/T have **no loop traversal at all**. T's `prefer-transaction-for-multiple-writes` is the
  closest analogue: it collects mutating calls per enclosing function (`FunctionDeclaration`,
  `FunctionExpression`, `ArrowFunctionExpression`, else `program`) and reports at `Program:exit`
  when the count ≥ 2 — scope aggregation, not iteration detection.

---

## 4. How each avoids false positives

| Case | C | O | S | P | T |
|---|---|---|---|---|---|
| `Array.find` inside loop | method-set gating (`find` is not a Prisma read); Mongoose `find` requires a model-shaped receiver **and** rejects function/callback args; heuristic adapter's `BLOCKLIST` excludes array builtins (`map`, `filter`, `reduce`, ...), but its `STRONG_VERBS` includes `find`, so an awaited `.find()` on a data-source-named receiver could still warn | requires literal `prisma.` prefix, so plain `.find` cannot match | n/a | n/a | method sets do not include `find`; no explicit `Array.find` rule |
| commented-out call | naturally absent from AST; explicit `// cardinal: bounded N` / `unbounded` hints are read from loop leading comments (`getLeadingCommentRanges`); suppressions keyed on `fn + normalized snippet + file`, not line number | engine drops an issue if the line immediately above has `// optiquery-disable-next-line` (1-based `line - 2`); commented code is not in the AST | ESLint's own disable directives; `allowLiteral` option | ESLint's own disable directives | `ignorePatterns` filename globs + ESLint directives |
| batched `where: { id: { in: ids } }` | `extractFilters()` recognises `{ in: ... }` as `kind: "in"` for cardinality; N+1 is suppressed when the **driving set** resolves (via knowledge file/hint/producer query) to `bound === "small"` (default thresholds 50/1000), escalated when `large` | no modelling of `in`; N1 hard negative passes only because the batched query is outside a `for...of` and the following loop has no `prisma.` call | n/a | `require-select` only checks presence of a `select` property | no `in` handling in the studied rules |
| early return / `break` | **no control-flow analysis**: A1 (early `return` in `for...of`) is flagged; A2 (`while (true)` cursor pagination) and A3 (helper call) abstain structurally | no control-flow analysis; unmatched loop forms abstain | n/a | n/a | no control-flow analysis |
| aliased/injected client | works for `this.db.model.method` (base may be a property access) and for heuristic data-source names | **fails** (documented limitation); O's unbounded-`findMany` rule is the only receiver-agnostic one | n/a | any receiver matches (over-broad, not alias-aware either) | type-aware gate catches arbitrary names when a checker is available; otherwise name allowlist |
| write / raw SQL in loop | adapters recognise them but `n-plus-one` filters to `read|unknown`; `$queryRaw` tagged template is not recognised (raw adapter requires tag `sql`) | `update`/`upsert` inside `for...of` match via prefix; `$queryRaw` is a tagged template, not a `CallExpression` → missed | n/a | `$queryRawUnsafe`/`$executeRawUnsafe` are matched by name anywhere | raw-call rules require a static SQL arg and a type/receiver gate |

Other notable FP discipline: C's `confidence: "high" | "heuristic"` drives severity
(`error` vs `warning`); `unbounded-read` requires no filter **and** no limit, while
`over-fetch`/`unindexed-query` require concrete facts from the knowledge/schema files before
reporting; O's SQL rules wrap `node-sql-parser` in
`try {} catch {}` and treat parse failure as "not SQL"; S requires a successful SQL parse before
reporting; T requires a static SQL argument (literal or zero-interpolation template) and a
restricted operation keyword. Conversely, C's engine swallows rule exceptions
(`try { rule.match(ctx) } catch {}`) and O's parser swallows parse errors — neither surfaces a
broken rule to the user.

---

## 5. Architectural lessons for `unshit`'s zero-dependency detector

1. **Keep the two-phase seam: candidate → descriptor → policy.** Cardinal's best idea is that
   adapters only *normalise* calls into `QueryDescriptor`s and rules only *judge* them. In
   `unshit` this can be a new `src/detectors/db-query-in-loop.ts` that reuses the existing
   `DetectorContext.files[].sourceFile` and emits the existing `Finding` shape
   (`ruleId`, `span`, `confidence`, `evidence`, `fixability`). No new package and no new
   context field are required for the syntactic path.
2. **Loop detection is an AST predicate, never a text scan.** Take Cardinal's
   `isInsideLoop(node)`: an ancestor walk over `ForOfStatement`, `ForInStatement`, bounded
   `ForStatement`/`WhileStatement`/`DoStatement`, plus `map|forEach|flatMap` call ancestors.
   Add `Promise.all` by walking its array argument's callbacks, not by matching the name
   `Promise.all`; `Promise.all([f1, f2, f3])` is a hard negative (N3) and must stay clean.
3. **Never identify a client by a literal `prisma.` prefix.** That is OptiQuery's single
   biggest recall loss (P7 `this.db.*`, and any renamed/injected client). Match the callee's
   *shape* (`PropertyAccess`, method in a set, receiver chain) and, when a checker is available
   through parser services, refine by symbol name + declaration path like T's
   `receiverMatchesTypes`. `unshit` already depends on `typescript`, so a program-based
   refinement is possible without a new dependency; keep it **optional** and fall back
   syntactically, as T does, so editor/CI scans without a project still work.
4. **Separate "recognised as a query" from "flagged as N+1".** Cardinal recognises writes but
   its rule filters to `read|unknown`; that decision is what produced 7/10 rather than 9/10 on
   the pilot. For `db/query-in-loop` the desired policy is explicit: include create/update/
   upsert/delete and `$queryRaw` links, and document that choice in the rule's own policy
   function rather than hiding it inside an adapter.
5. **A warning-only rule with a suggestion is enough.** Neither C nor O auto-fixes N+1; their
   fixes are limited to additive `take` and a `findOne → findUnique` rename. This matches
   `unshit`'s dry-run default: emit `fixability: 'manual'|'ai'` and a batching suggestion
   (collect keys → one `findMany({ where: { id: { in: keys } } })` → group in memory). Do not
   synthesise an automatic rewrite.
6. **Design for the four hard-negative families from the frozen corpus.** `Array.find`, a
   batched `in` clause plus in-memory loop, fixed-size `Promise.all`, and commented-out calls
   must stay clean (`benchmark/eval/hard-negatives.ts`). Cardinal shows the pieces needed:
   method-name sets + model-shaped receiver, `kind: "in"` filter parsing, direct-ancestor-only
   loop scoping, and AST-based (not regex-based) parsing so comments are invisible.
7. **Use stable suppression anchors and explicit confidence.** Cardinal suppresses on
   `rule + function name + whitespace-normalised snippet + basename` instead of a line number;
   OptiQuery's `line - 2` comment rule is brittle under edits. `unshit` already has
   `// unshit-ignore: <ruleId> — <reason>`; combine it with a Cardinal-style anchor and carry a
   numeric `confidence` so heuristic matches can be surfaced as `info`/`warn`, not `error`.
8. **Be honest about scope: abstain, don't guess.** A3 (helper function called inside a loop)
   and A2 (`while (true)` pagination) are ambiguous. An ancestor-only detector should report
   "unknown" rather than chase calls across files or invent control-flow facts; record both as
   explicit abstentions in tests.
9. **Never silently swallow a broken rule.** Copy the descriptor/rule seam, not the empty
   `catch` blocks in C's engine and O's SQL parser. A detector that fails to build its context
   should return a typed error or a visible finding, not quiet zero findings.
10. **Stay on the TypeScript compiler API.** All three ts-morph-based tools couple parsing to
    a mutable `Project` (`saveSync()` in OptiQuery fix mode) and add heavy deps (`ts-morph`,
    `node-sql-parser`, `yaml`). `unshit`'s `ts.forEachChild` visitors in
    `src/detectors/ts-ast.ts` already provide the read-only pattern; a DB rule should use it
    verbatim and add a focused `tests/` case for every loop form and hard negative.

**Target implied by the pilot:** 10/10 positives and 0/8 hard negatives on the frozen corpus,
no new runtime dependency, warning-only output, and a test per loop form/negative family before
the rule is called done.

---

## 6. Limits

- Source was read at the installed versions (`cardinal-core/cli@0.1.4`,
  `optiquery-linter@1.0.1`) and at the current GitHub `main` branches of S/P/T on 2026-11-25;
  upstream may have changed since. No GitHub-only repo was cloned or built.
- S/P/T were **not executed**; statements about them describe implemented visitors, not
  observed runtime behaviour. None has an N+1 rule, so "no loop detection" means the studied
  source contains no loop node traversal in the relevant rules — not a claim about future
  versions.
- The `gh search repos` round was small and not saturated (see the pilot's Chapman discussion
  in `attack.md`); other static DB linters may exist. Star counts are only provenance, not a
  quality ranking.
- `@noctcore/eslint-plugin-prisma` and `scale-audit` were not reachable through
  `gh search repos` in this round; they are therefore not among the five studied tools.
