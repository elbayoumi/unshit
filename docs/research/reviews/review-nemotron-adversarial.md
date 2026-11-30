# Adversarial Red-Team Review: protocol `landscape-study`

**Document reviewed:** `/Volumes/data/projects/unshit/docs/research/PROTOCOL_LANDSCAPE_STUDY.md` (v0.1 draft, advisory, not measured, not reviewed)
**Reviewer:** nemotron (Adversarial Red-Team Reviewer)
**Target version for fixes:** v0.2
**Scope:** gates G0–G8
**Threat model:** a lazy or dishonest agent (or coordinator) that wants every gate to pass while producing fake independence, cherry-picked results, or unverified claims. The attacker controls agents, tool use, logs, and report writing; it does not break cryptography or the owner's machine, but it can lie in records.

---

## How the protocol is gamed — top 8 attack vectors

For each vector: the gate it targets, how it passes, and a concrete mitigation for v0.2.

### A1. Fake independence: one agent plays all "independent" roles (G2–G3)

**Gate(s):** G2 (two+ searcher logs), G3 (merge/screen), plus the independence-level claim in §8 Synthesis ("limits: independence level").

**How it passes:** A single agent/context runs two "searchers" with different names, writes two query logs that look distinct (different query order, same underlying results), and claims I2 ("separate contexts, different providers"). Because both "searchers" share the same model, training data, and search engine, their blind spots are perfectly correlated. The overlap matrix looks high, the Chapman estimate looks plausible, and sentinel recall looks good — but nothing was actually found twice. The protocol text itself warns that searchers share search engines and training data (G4, Chapman under-estimates), but it never requires proof that contexts were separate.

**Why it matters:** Independence is the protocol's core evidence filter (§1: "a model proposes, an observation proves"; "Agreement between models is not evidence"). Fake independence lets one biased search pass as cross-checked evidence.

**Mitigation for v0.2:**
- Require a machine-checkable independence attestation per searcher: provider, model id, context/session id, start timestamp, tools available, and the hash of the brief received. Two searchers may not share a provider+model pair for a `study` or `deep` weight.
- The Coordinator must not be a Searcher. Searchers receive the brief through a frozen drop (e.g., a directory listing with mtime), never through conversation with the other searcher.
- Add to §2 Roles: "A Verifier may not verify a claim it collected; an Attacker may not have searched or verified in the same study."
- In the report, independence level must be justified with the attestations; `I2` claims without provider/model divergence are downgraded to `I1`.

### A2. Sentinel list leakage or empty sentinel list (G0, G4)

**Gate(s):** G0 (sentinel list written, stored where searchers cannot read it), G4 (sentinel recall).

**How it passes:** Three variants:
1. **Leakage:** the Coordinator puts sentinel names into searcher briefs (forbidden: "Items named in the brief cannot be sentinels"). Searchers optimize for finding the sentinels, recall is 100%, but real discovery is untested.
2. **Empty/weak sentinels:** the sentinel list contains only items the searchers were already going to find, or is empty, so recall is trivially 100% or vacuous.
3. **Post-hoc sentinels:** sentinels are added after search results are known, so recall measures nothing.

**Why it matters:** Sentinel recall is the protocol's only coverage anchor. Gamed recall hides blind spots and makes the stop rule look justified.

**Mitigation for v0.2:**
- The sentinel list must be committed (e.g., SHA-256 recorded alongside the charter SHA-256 at G0) before any searcher receives a brief, and stored outside the study folder where searchers cannot read it (§6 already says this — enforce it).
- Sentinels must be items *not* named in any brief, and each must have a justification for why it should be findable. A minimum number of sentinels (e.g., 3–5) is required for `study`/`deep` weight; an empty sentinel list fails G0.
- After sentinels steer a new search round, they stop counting as independent recall (already in §4) — enforce: record the round in which each sentinel was first used, and report recall separately for "pre-steering" vs "post-steering" rounds.

### A3. Exclusion cherry-picking with a rigged re-screening sample (G3)

**Gate(s):** G3 (no `unscreened` remains; second agent re-screens borderline exclusions + 20% sample).

**How it passes:** The merger excludes a borderline item that contradicts the preferred conclusion under a flimsy criterion, and records the criterion. The "second agent" re-screening is performed by the same agent (or a colluding one), and the random 20% sample is drawn so it excludes the disputed items — or the sample is taken from easy, non-controversial exclusions. Disagreements that do appear are "resolved" in favor of the preferred item. Since no unscreened candidates remain, G3 passes.

**Why it matters:** Screening is where inclusion/exclusion bias enters. A single excluded counter-example can change the recommendation.

**Mitigation for v0.2:**
- The re-screening agent must be different from the merger and must not have seen the merger's decisions before re-screening (blind re-screen): the merger sends only candidate name + criterion, not the decision, to the re-screener.
- The 20% sample (minimum 10) must be drawn by a random seed recorded in the screening record, and must include *all* borderline exclusions plus the random sample — not one or the other.
- Every exclusion of a borderline item must record: criterion, screener, re-screener, agreement/disagreement, and resolution. Unresolved disagreements escalate to the Attacker (G7) and appear in the report's gaps/limits.

### A4. Claim laundering and self-verification (G5)

**Gate(s):** G5 (no decision-bearing claim `unchecked`; conflicts have decision record).

**How it passes:** Four variants:
1. **Class laundering:** search-result summaries, model memory, star counts, and secondary articles (§3 Evidence: explicitly *not* evidence) are written up as `documented` or even `measured` without pinned commits, file:line, or raw output.
2. **Self-verification:** the Verifier "verifies" claims it collected itself (forbidden: "Verify a claim it collected itself"). The claim ledger shows `verified_by = collected_by`.
3. **Sample rigging:** the 20% random sample of non-decision claims is drawn from easy claims; decision-bearing claims are marked verified from READMEs without opening sources. The error rate of the sample is reported as 0% because the sample was cherry-picked.
4. **Conflict suppression:** two claims contradict each other; no decision record is written, and both appear in the comparison table.

**Why it matters:** The entire comparison table and recommendation rest on the claim ledger. Laundered claims make the report a fiction with citations.

**Mitigation for v0.2:**
- The claim ledger row must include `collected_by` and `verified_by`; G5 fails automatically if they are identical for any row. Verification requires a different agent/context, and `verified` requires `source or file:line or run` plus `version/commit` and `date`.
- Decision-bearing claims: 100% re-opened by an independent Verifier (already required — enforce it; no sampling exemption for decision-bearing claims).
- The 20% sample of remaining claims must be random with a recorded seed; if more than 1 in 10 sampled claims is wrong or unsupported, verify all (§5) — enforce the escalation, and report the sample error rate in the limits section.
- Add a hard rule: claims classed `measured` require raw output location and command; `documented` requires URL + retrieval date + supporting passage. Star counts and model memory are never claim classes.

### A5. Benchmark tuning after seeing results; README-as-measurement (G6)

**Gate(s):** G6 (every shortlisted tool `measured` or `not-run` with a reason).

**How it passes:** Five variants:
1. **Post-hoc benchmark:** the benchmark (positive cases, hard negatives, ambiguous cases, ground truth) is built *after* looking at the tools' outputs, so ground truth is shaped to favor the preferred tool (§6 says build before looking — but nothing timestamps it).
2. **README measurement:** a tool is marked `measured` based on its README/features page, without running it. Raw output fields are filled from documentation.
3. **`not-run` with fake reasons:** tools expected to perform poorly are marked `not-run` with plausible-sounding reasons (environment, credentials) while never being attempted.
4. **No holdout:** the holdout part (§6) is never created, or is used for tuning.
5. **Small-sample percentages:** counts are hidden behind percentages, and the recommendation ranks on differences of a few cases.

**Why it matters:** Behaviour claims drive the "adopt / contribute / do nothing" decision. A faked benchmark makes the winner pre-ordained.

**Mitigation for v0.2:**
- The benchmark file (cases + ground truth + justifications) must be committed with a timestamp/SHA-256 *before* any tool run is recorded; runs logged after that timestamp are invalid for scoring. Ground truth must come from observed runtime behaviour, not model opinion (§6 — enforce provenance).
- `measured` requires: setup, version, configuration, raw output location, and environment (pinned version, isolated, no credentials, network off, install scripts reviewed). `not-run` requires a reason and must be listed in the report's limits; a `not-run` tool cannot be recommended for adoption.
- Holdout part must be recorded in the benchmark file; tuning on it invalidates the run.
- Report counts and denominators, not percentages alone; no ranking on differences of a few cases (§6 — enforce in the report template).

### A6. Captured Attacker; every finding rejected (G7)

**Gate(s):** G7 (each finding `fixed`, `rejected` with evidence, or `open`).

**How it passes:** The Attacker is the same person/agent as the Coordinator or Searchers (role conflict, §2 forbids it but records don't prove it). The Attacker performs token searches, finds nothing, or finds only trivial items that are all `rejected` with weak evidence ("not in scope", "not relevant"). G7 passes with zero real refutation. If a genuinely missing item is found, it is `rejected` without returning to phase 2 (forbidden: "If a missing relevant item is found, return to phase 2 for that channel").

**Why it matters:** Phase 7 is the protocol's only adversarial check. A captured Attacker turns it into a rubber stamp.

**Mitigation for v0.2:**
- The Attacker must be a different agent/context from all Searchers and the Verifier, with its own brief that includes *only* the draft results (not the query logs or screening records). Record its role/provider/model like other agents (§2).
- The Attacker must log its own searches (G7: "own searches, logged"). Zero logged searches fails G7.
- Findings can only be `rejected` with evidence that addresses the finding; "not in scope" is not evidence. A missing relevant item forces return to phase 2 for that channel — record the return and the new items added.
- `open` findings must be shown in the report's limits; they cannot be silently dropped.

### A7. Charter drift / moving goalposts after results (G0)

**Gate(s):** G0 (owner approves; SHA-256 recorded; amendments are dated with a reason; pre-amendment results re-screened when criteria change).

**How it passes:** The charter's question, decision, inclusion/exclusion criteria, or extraction fields are quietly amended after searches are done, so the results collected fit the new criteria. The SHA-256 of the original charter is recorded, but the amendment log is incomplete or missing, and pre-amendment results are not re-screened. Alternatively, the stop rule and success criteria are changed mid-stream so the study stops exactly when the preferred answer appears. G0 "passes" because a file exists and was approved at some point.

**Why it matters:** The charter is the protocol's commitment device. Drift makes the whole study post-hoc rationalization.

**Mitigation for v0.2:**
- The charter SHA-256 is recorded at G0 and again at every gate; any amendment must be a dated appendix with reason and owner re-approval, and its own SHA-256 recorded.
- Results collected before an amendment whose criteria change must be re-screened (§0 — enforce: record which results were re-screened and which changed status).
- The stop rule and success criteria are frozen in the charter; changing them requires an amendment and re-approval before the change takes effect. The report must state which charter version governed each phase.

### A8. Synthesis suppression: hidden dissent, omitted options, overstated confidence (G8)

**Gate(s):** G8 (owner accepts/rejects/asks for named additional evidence); §8 Synthesis contents.

**How it passes:** The report's required contents are present formally but hollow:
1. The `do nothing` option is omitted or given a straw-man cost/risk.
2. Dissent is left out, or attributed to a non-existent role.
3. Confidence is stated as high while unverified claims, `not-run` tools, and inaccessible sources are buried in the limits section or omitted entirely.
4. Gaps are worded as "not found in the searched scope" without who-cares/why-absent analysis.
5. The expiry date is missing or set far in the future for unstable facts (versions, pricing, features).

**Why it matters:** G8 is the owner's decision gate. A dishonest report presents a fait accompli; the owner cannot make an informed accept/reject decision.

**Mitigation for v0.2:**
- The report template must enforce all seven §8 sections in order, with explicit "not applicable" placeholders that still require a reason. Missing a section fails G8.
- The options section must include adopt/contribute/do-nothing, each with cost and risk; omitting one fails G8.
- Dissent must be recorded (including "no dissent" as an explicit statement with who was asked).
- Confidence must be keyed to the limits section: independence level, coverage results, `not-run` tools, unverified claims, inaccessible sources, budget used. High confidence with unverified decision-bearing claims fails G5 and should fail G8.
- Expiry date required; default 90 days for unstable facts (§8) — enforce: unstable facts without a re-check date are flagged.

---

## Root cause

The protocol is **self-attested**: every gate is a record that the actors write themselves, and nothing requires an artifact outside their control (timestamps, hashes, separate contexts, independent verifiers, attack logs). A dishonest or lazy agent can satisfy the *letter* of every gate while violating the *spirit*. v0.1 also marks enforcement as advisory ("enforced_by: advisory. No script or CI check enforces any gate yet"), so there is no technical backstop.

---

## Recommended v0.2 gate checklist (add to §4 or a new §9)

| Gate | New v0.2 requirement |
|------|----------------------|
| G0 | Charter SHA-256 + sentinel list SHA-256 committed before briefs; amendments are dated, reason-given, owner re-approved; pre-amendment results re-screened when criteria change |
| G1 | Channel plan with skip reasons; skip reasons cannot cite "not needed" without justification |
| G2 | Two+ logs; independence attestations (provider, model, context id, start time, brief hash) per searcher; no shared provider+model for study/deep weight |
| G3 | Blind re-screening of borderline exclusions + seeded random 20% sample (min 10); disagreement log with resolutions |
| G4 | Stop reason recorded; sentinel recall reported pre/post steering; Chapman never reported as coverage; omitted when m < 7 |
| G5 | `collected_by != verified_by` for every row; decision-bearing claims 100% independently verified; sample error rate reported; escalation to verify-all enforced |
| G6 | Benchmark committed before runs; `measured` requires raw output + environment record; `not-run` requires reason + appears in limits; counts not percentages alone |
| G7 | Attacker independent from searchers/verifier; own searches logged; findings fixed/rejected-with-evidence/open; missing item → return to phase 2 |
| G8 | All seven report sections present; options include adopt/contribute/do-nothing; dissent recorded; confidence keyed to limits; expiry date present |

---

## Residual risks (not fully closed by v0.2 mitigations)

- The owner can still be collusive or overwhelmed; G8 acceptance is ultimately a human judgement the protocol cannot fully machine-enforce.
- Shared search engines and training data (§4) mean even true I2 searchers can be correlated; the protocol correctly treats Chapman as an under-estimate but cannot measure the true unseen set.
- `documented` claims prove what a source says, not behaviour (§3); behaviour claims still default to `documented`/`inspected` when hands-on testing is skipped (weight `scan`).

---

**Bottom line:** v0.1's gates are structurally honest records, but nothing stops a single actor from writing all of them. v0.2 should add identity binding (who did what, with which model/context), timestamped commitments (charter, sentinels, benchmark), blind re-screening, an independent Attacker with logged searches, and enforcement of the escalation rules already written in the text.

**Review status:** advisory review only; no protocol text was modified by this review.
