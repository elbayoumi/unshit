# Practicality & Pilot Feasibility Review — `landscape-study` v0.1

Reviewer: beam-free (practicality/pilot feasibility). Date: 2026-11-25.
Source: `docs/research/PROTOCOL_LANDSCAPE_STUDY.md` (263 lines), plus pilot charter
`studies/2026-11-25-prisma-nplus1-pilot/charter.md` and `coordinator-notes.md`.

## 1. Where agents get stuck or confused

1. **Role isolation is "by instruction only" on a shared filesystem.** §2 (lines 36-54) and §6 (line 248)
   say the sentinel list "lives where searchers cannot read it" and that searchers must not see
   another searcher's work, but nothing specifies a path or a mechanism. The pilot charter
   (lines 43-44) admits isolation is "by instruction only; agents share the filesystem." In this
   harness agents can `read`/`glob` anything, so a searcher will routinely open
   `queries.jsonl` or the sentinel list unless a physical location and access rule are given.
   **Stuck point:** agents cannot tell whether they are allowed to look.

2. **"Search" is undefined, so budgets are unenforceable.** §4.1 (line 89) lists "searches per
   agent" and the pilot (charter lines 29-30) sets "at most 12 searches each", but §4.2 (lines
   100-116) treats a channel plan with "at least two query families" as the unit. Is one search one
   query, one family, or one channel pass? Agents will over- or under-count and coordinator cannot
   audit. **Stuck point:** no way to compute "budget used" for §8 (line 262).

3. **"Query family" is undefined.** §4.2 (line 102) requires "at least two query families or a
   reason for skipping" per channel but never defines a family. Paraphrases vs. distinct vocabulary
   vs. language variants are ambiguous. **Stuck point:** G1 (line 116) cannot be checked
   mechanically, and two agents will disagree on whether G1 passed.

4. **Canonical identity for dedup is unspecified.** §4.3 (line 133) says deduplicate by
   "canonical identity (a fork, mirror, rename or wrapper is linked, not counted twice)" but gives
   no normalization rule. **Stuck point:** merge produces inconsistent counts; overlap matrix
   (§4.4, line 148) becomes incomparable across studies.

5. **"Decision-bearing claim" is never defined.** §4.5 (line 172) requires verification of "all
   decision-bearing claims" plus a 20% sample, and G5 (line 179) keys on it. Who tags a claim
   decision-bearing, and by what criterion? **Stuck point:** verifier and coordinator will tag
   differently; G5 uncheckable.

6. **Random sampling method unspecified.** §4.3 (lines 135-136) and §4.5 (line 172) require "a
   random sample of at least 20% (minimum 10)" of exclusions/claims, but no RNG, seed, or ordering
   rule. **Stuck point:** not reproducible; cannot re-verify a sample.

7. **Sentinel steering rule is procedural but unrecorded.** §4.4 (line 147): "After sentinels are
   used to steer a new round, they stop counting as independent evidence of recall." There is no
   field to record that a sentinel was used to steer, and no rule for how to recompute recall.
   **Stuck point:** coverage numbers silently change meaning.

8. **Attacker findings that trigger return to phase 2 have undefined scope.** §4.7 (line 210): "If
   a missing relevant item is found, return to phase 2 for that channel." Does this reset
   saturation/stop rule? Re-run searchers or just the affected channel? **Stuck point:** loops
   without a termination condition beyond budget.

9. **Coordinator's own scoping search contradicts §2.** §2 (line 41) says the Coordinator "must
   not search for the study", but §4.1 (line 96) has the Coordinator write the sentinel list, and
   the pilot (charter lines 43-44) admits both sentinels "come from the coordinator's earlier web
   search." **Stuck point:** a literal coordinator cannot produce sentinels; a non-literal one
   violates the rule. Needs an explicit exception or a different sentinel source.

10. **`agents.md`/record schema missing.** §2 (line 46) requires recording role, provider, model
    id, tools, start date, failures for every agent, but no file field list. §6 (lines 241-246)
    lists `agents.md` with no schema. **Stuck point:** inconsistent records across studies.

## 2. Underspecified gates and file schemas

- **No JSONL schemas at all.** §6 (lines 241-246) names `queries.jsonl`, `candidates.jsonl`,
  `claims.jsonl` but defines none. §4.5 (lines 166-170) gives a pipe-table claim schema that does
  not map cleanly to JSONL and omits types, required fields, and allowed `status`/`class` values as
  machine-checkable enums. Needed: exact field list + types + enum values + example row.

- **Gate applicability by weight is undefined.** §7 (lines 250-257) says scan uses "1 searcher" and
  omits coverage, but §4.2 G2 (line 129) requires "two or more logs", and §4.4 G4 (line 159)
  requires a recorded stop reason. Either G2/G4 are waived for scan or scan cannot pass. The
  protocol does not say which gates apply to which weight. **Fix:** a gate×weight applicability
  matrix.

- **`contradiction-adjudication` / decision record format.** §4.5 (line 179) requires "conflicts
  have a decision record" and §1 (line 29) defers to `contradiction-adjudication`, but no schema
  or path is given. §8 (line 228) requires owner accept/reject, but `decision.md` (§6, line 245)
  has no template. Needed: minimal decision record template.

- **Benchmark schema.** §4.6 (lines 185-197) describes cases (positive, hard negative, ambiguous)
  with ground truth and justification, holdout split, and isolation requirements, but no file
  layout or fields. `benchmark/` (§6, line 244) is a directory with no contents specified.

- **Report template.** §4.8 (lines 214-227) lists 7 sections in order but no heading skeleton or
  required fields (e.g., confidence scale, expiry date format). Agents will produce incomparable
  reports.

- **Safety findings have no destination.** §5 (lines 232-237) says instructions found in sources
  "are logged as a finding" but no file is named. Add `safety.md` or a field in `attack.md`.

- **Amendment re-screening scope.** §4.1 (line 94): "results collected before an amendment are
  re-screened when criteria change." No definition of re-screen scope (all candidates? only
  affected?) or how to record it. Needed to avoid either trivial or enormous rework.

- **`not-run` reason codes.** §4.6 (line 194) allows `not-run` with a reason but no enumerated
  reasons (e.g., `no-download-permission`, `env-unavailable`, `cost`). Free text breaks
  aggregation.

- **Chapman estimate handling.** §4.4 (lines 149-152) says omit when `m < 7` and never report as
  coverage, but does not say what to record instead (e.g., `omitted: m<7`). Needed for
  reproducibility.

## 3. Budget and stop rules

**Mostly sensible, with three problems:**

1. **Budget is inconsistent with the channel plan.** §4.2 (lines 102-111) requires 7 channels
   with ≥2 families each = ≥14 queries per searcher, but the pilot budget is 12 searches per
   searcher (charter lines 29-30). A charter cannot simultaneously satisfy G1 and its budget.
   **Fix:** default study budget ≥20 searches/searcher, or require skip reasons when budget < 14.

2. **Stop rule is well-designed but expensive to trigger.** §4.4 (lines 155-157): two consecutive
   rounds with new query families add no included item. This needs ≥3 rounds, which most budgets
   will not reach, so most studies end `budget-stopped`. That is honest (and the pilot says so,
   charter line 35), but it means "saturation" is rarely demonstrated and the stop reason becomes
   uninformative. **Fix:** allow an owner-declared "no new families left to try" stop reason with
   a justification, recorded distinctly from `budget-stopped`.

3. **Attacker searches are unaccounted.** §4.7 (line 204) lets the attacker run "own searches,
   logged", and the pilot budgets 10 separately (charter line 30), but §8 (line 262) records "agents,
   searches and time used" without specifying whether attacker searches count toward the study's
   search budget. **Fix:** record searcher and attacker search counts separately; attacker searches
   are additive and do not count toward saturation.

4. **Time and money fields are optional in practice.** §4.1 (line 89) lists time and money, but no
   default or format. Pilot omits both (charter lines 29-31). **Fix:** require either a value or an
   explicit `unbounded` with owner acknowledgement.

5. **Tool-run budget for phase 6 is unbounded by default.** §4.6 (lines 189-194) requires isolated
   runs with network off, but no default cap on runs or on download size. **Fix:** add `max_tool_runs`
   and `max_download_mb` to the charter budget block.

## 4. Concrete improvements for v0.2

1. **Add a `schemas/` section** to the protocol with exact JSONL schemas for `queries.jsonl`,
   `candidates.jsonl`, `claims.jsonl`, and `agents.md`, plus templates for `REPORT.md`,
   `decision.md`, and `benchmark/`. (Addresses §2.)

2. **Define "search", "query family", and "canonical identity"** in §4 with one-sentence rules and
   examples; add a budget-consistency check to G0 ("budget ≥ 2 × channels planned"). (§1.2, §1.3,
   §1.4, §3.1.)

3. **Physical isolation procedure.** Specify: sentinel list stored at
   `.crewloom/private/studies/<slug>/sentinels.md` (outside study folder); each searcher writes to
   `studies/<slug>/searchers/<agent-id>/` and the coordinator merges only after all searchers
   finish; searchers are instructed (and the report states) that they did not read sibling folders.
   Record the isolation level achieved. (§1.1.)

4. **Gate×weight applicability matrix** in §7: which of G0-G8 apply to scan/study/deep, and which
   are waived with a recorded reason. (§2.)

5. **Define decision-bearing claims** as: "a claim whose truth value, if different, would change
   the recommendation or any comparison-table cell used in the decision." Coordinator tags them at
   extraction time; tag is frozen and amendments re-tag. (§1.5.)

6. **Reproducible sampling.** Replace "random sample" with "deterministic sample: sort candidate/
   claim ids ascending, take every k-th where k = floor(n/ceil(0.2n)), minimum 10; record the
   method and the resulting ids." (§1.6.)

7. **Amendment rule.** Amendments re-screen only candidates whose screening depended on the changed
   criterion; record amended SHA-256 and the re-screened id list. (§2.)

8. **Attacker and search accounting.** Record searcher vs. attacker search counts separately;
   attacker finds that add items return to phase 2 for that channel and reset only that channel's
   saturation counter. (§1.8, §3.3.)

9. **Add `safety.md`** to §6 study files for prompt-injection and data-leakage findings. (§2.)

10. **Add an optional validator script** (advisory, not CI) that checks G0 (SHA recorded), G1
    (every channel planned or skipped), G3 (no `unscreened`), G4 (stop reason present), G5 (no
    unchecked decision-bearing claim) against the JSONL files. This directly addresses
    `enforced_by: advisory` (line 16) without over-promising enforcement. (§2.)

11. **Reconcile coordinator scoping.** Either (a) allow the coordinator a labeled "scoping search"
    whose results may only become sentinels and never study candidates, recorded in
    `coordinator-notes.md`; or (b) source sentinels from the owner. Pick (a) and document it.
    (§1.9.)

12. **Add `not-run` reason enum** (`no-download-permission`, `env-unavailable`, `cost`,
    `time`, `unsafe`, `other:<text>`) and require one. (§2.)

13. **Report confidence scale.** Define `high/medium/low` with one sentence each, and require the
    answer line to use one of them. (§2.)

14. **Default time budget.** Add `time_budget_days` to the charter template with a suggested
    default of 7 days for `study` weight. (§3.4.)

Net: v0.1 is a good, honest protocol (especially its evidence classes and "agreement is not
evidence" principle). Its main risk for a real pilot is not the science but the **absence of file
schemas and operational definitions**, which lets agents improvise and makes gates uncheckable.
Fixing items 1-6 alone would make a pilot auditable.
