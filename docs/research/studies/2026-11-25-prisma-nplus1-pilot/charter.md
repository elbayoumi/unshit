# Charter: pilot, N+1 detection tools for TypeScript / Prisma

Protocol: landscape-study v0.1 (SHA-256 `3c0604f1a8163a2ed958c9dcad7f47362a1dcfc8541ee8f23abd226d07323b2d`).
Date: 2026-11-25. Purpose: test the **protocol**. It is not the full market study.

**G0: MET.** Owner approved continuing and running the pilot on 2026-11-25.

## Question
Which existing tools can tell a TypeScript developer, from source code, that a Prisma (or other
TS ORM) query runs once per loop iteration?

## Decision it informs
Whether unshit should build its own `db/query-in-loop` rule, adopt or contribute to an existing
tool, or skip.

## Unit and criteria
Unit: one tool or one rule.
- **A (included):** analyses source without running the application, and its documentation or code
  targets database queries executed in loops / N+1, for JavaScript or TypeScript.
- **B (listed apart):** static, generic "async work in a loop" rules that do not identify database calls.
- **C (listed apart):** detects N+1 for a JS/TS ORM only by running code (tests, tracing, APM).
- **Excluded:** other languages only; blog posts or snippets with no installable or runnable tool;
  schema or migration linters with no query-in-loop rule.

## Extraction fields
name, URL, tier, how it identifies a database call, supported ORMs, license, last release or
commit, runtime dependencies. Unknown stays unknown.

## Budget
2 searchers, at most 12 searches each. 1 attacker, at most 10 searches. No downloads, installs,
sign-ups or spending. Phase 6 (hands-on test) is **not run**, so behaviour claims cannot exceed
`inspected`.

## Stop rule
One search round (pilot). The study is therefore `budget-stopped` and claims no saturation.

## Must not leave the machine
Private code, secrets, personal data, names of the owner's private projects.

## Sentinels
Two items. List not written to any study file. SHA-256 of the list text:
see `coordinator-notes.md`, written before the searchers start.
Weakness: both come from the coordinator's earlier web search, so they are not independent of the
search channels. Isolation is by instruction only; agents share the filesystem.
