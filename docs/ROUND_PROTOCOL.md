# unshit Development Round Protocol

**Version 1.0 · Status: proposed · Enforcement: review checklist**

Use this protocol for rounds that improve detection, PR gating, developer feedback, or fix safety. A round tests one claim against the previous `unshit` build and, when a comparable task exists, a relevant open-source tool. The same process applies to experiments that end without a code change.

## Skills

| Skill | Input and work | Required output |
|---|---|---|
| Scope the round | Turn a user problem into one claim. Define what a true finding is, which files and features count, and what must stay stable. | A charter with a primary metric, a minimum useful improvement, and regression limits. |
| Select the comparator | Check what each candidate actually supports. Reproduce a small positive and a clean case with each shortlisted tool. Use the [landscape study](research/PROTOCOL_LANDSCAPE_STUDY.md) when selection requires wider research. | A pinned comparator setup, why it was selected, and a map of shared and tool-specific coverage. |
| Label and measure | Label real findings and missed cases from source evidence. Add targeted fixtures for edge cases. Freeze evaluation inputs before editing the detector. | A labeled corpus, reproducible commands, and raw baseline output. |
| Implement the change | Reduce the discrepancy to a fixture, add a regression test, and make the smallest change that solves it. Run the development set to iterate. | A patch, a test, and the applicable changelog entry. |
| Challenge the result | Re-run the gates on unseen cases. Inspect disagreements, runner errors, and cases where the previous build or competitor won. Record who reviewed the evidence. | A verdict tied to results and a backlog item for each material unresolved gap. |

## Rules

1. **Freeze the comparison before editing.** Record the baseline commit, candidate revision or patch, comparator versions and configuration, corpus commits, seed, runtime, and environment. Decide the win condition and tolerances in advance. If the question or labels change materially, record the change and rerun all compared builds on a fresh holdout.
2. **Compare the same task.** Normalize finding granularity and compare shared coverage on the same sources. Report each tool's additional coverage separately. For a user workflow, also compare the strongest relevant combination of tools that can run that workflow. A missing capability or a command that failed to run gets an explicit status. A crashed or misconfigured comparator yields no competitive verdict for the affected scope.
3. **Use evidence independent of detector output.** A comparator finding is a candidate for review. Confirm or reject it with source evidence, a reproducer, or pre-labeled fixtures. Keep uncertain cases visible and report their counts. Use both clean and defective examples. Measure recall only where there is a known or independently audited set of positives. Keep synthetic and real-project results separate.
4. **Protect the holdout.** Tune against development cases and evaluate on repositories, revisions, or scenarios withheld from that work. Once a holdout miss is used to tune a change, move that case into development and replace it for the next competitive verdict. Publish the evaluated cases with the result when sharing is permitted.
5. **Keep the project invariants.** Follow [AGENTS.md](../AGENTS.md) and [ARCHITECTURE.md](../ARCHITECTURE.md). Keep scanning read-only and `fix` dry-run by default. Run writes on disposable copies during experiments. Keep TypeScript as the only runtime dependency. Add tests for new rules and bug fixes and record user-visible changes under `[Unreleased]`.
6. **Match the verdict to the evidence.** State the tested rule or workflow, sample, metric, and limitations. Avoid claiming overall superiority from one winning metric or one corpus. Use identical environment settings and repeated alternating runs for performance comparisons, with cold and warm results reported separately.

## Run a round

| Phase | Action | Exit condition |
|---|---|---|
| 1. Charter | Fill in the template below. Choose the user scenario, competitor, datasets, primary metric, and mandatory guardrails. | The win condition and scope can be applied without looking at results. |
| 2. Baseline | Run the current `unshit` build and comparator on pinned inputs. Capture commands, exits, warnings, timings, and raw findings. | Inputs and comparator behavior are reproducible. |
| 3. Improve | Fix a reproduced gap and test the candidate on development cases. | The reproducer passes and the project checks pass. |
| 4. Evaluate | Run the candidate, baseline, and comparator on the same frozen evaluation inputs. Review disagreements and failed gates. | Every applicable gate has evidence or an explicit unresolved status. |
| 5. Close | Record the decision, publish reproducible evidence where possible, and carry unresolved items into the next round. | A reader can reproduce the result and see what would change the verdict. |

### Metrics and gates

| Round focus | Use these measurements | Guardrail to check |
|---|---|---|
| Detection | Confirmed true positives, false positives, known positives missed, and undecided cases per rule and project. Report counts and denominators. | Hard negatives stay quiet and relevant frozen checks pass. |
| Live AI workflow | Replay identical proposed changes. Count real regressions blocked and clean edits blocked. Record incomplete checks and hook p95. | A check that could not run is distinguishable from a clean result. Compare CLI and MCP verdicts on equivalent inputs when both are in scope. |
| `guard` or `pr` | Compare findings against the full-scan reference projected onto the declared change scope. Measure p50 and p95 separately. | Cover a genuine new finding, a pre-existing finding, an improvement, and a missing base. Keep expected scope differences explicit. |
| Fixer | Compare previewed edits and deletions with the final diff. Run the repository's checks and rescan after application. | Keep dry-run read-only. Require zero deletions outside the reviewed plan. Test repeat runs and failure or rollback behavior where applicable. |

**Decision labels**

- **WIN** — The declared comparative criterion and all applicable guardrails pass.
- **IMPROVED** — The candidate beats its own baseline and passes guardrails. Competitive superiority is unproven.
- **NO WIN** — Usable evidence shows the criterion or a guardrail failed.
- **INCONCLUSIVE** — A missing or invalid measurement prevents a verdict. Record what would resolve it.

## Tools already available

See [benchmark/README.md](../benchmark/README.md) for setup, script arguments, and report locations. Write experimental outputs to a round-specific folder so historical results stay intact.

| Task | Existing tool or command |
|---|---|
| Build and check | `pnpm run typecheck && pnpm test`, then `pnpm run build` if the benchmark needs a fresh build |
| Frozen checks | `node benchmark/frozen/run.mjs` |
| Open-source comparison | `benchmark/g4/run.mjs` for Knip, jscpd, dependency-cruiser, Oxlint, and Biome. Select only the tools relevant to the charter. |
| Detection quality | `benchmark/recall/run.mjs`, `benchmark/recall-extra/run.mjs`, `benchmark/precision/`, `benchmark/oracle/run.mjs` |
| Diff and hook behavior | `benchmark/changed-equivalence.mjs`, `benchmark/changed-latency.mjs`, `benchmark/hook-latency/run.mjs`, and the CLI or MCP entry points |
| Fix verification | `benchmark/fix-soundness/run.mjs` and `git diff` on disposable copies. Add a scoped test for preview/application parity if the round targets it. |

## Idea bank

Use the [idea bank](IDEA_BANK.md) for proposals awaiting evidence. A proposal moves into implementation only after its charter and pilot evidence meet the documented acceptance criteria.

## Round record template

```markdown
# Round N — Task

## Charter
- User problem and reproducer
- Claim and minimum useful improvement
- Baseline commit, comparator versions and configuration
- Shared scope, tool-specific scope and exclusions
- Development and holdout corpus refs, seed and labeling method
- Primary metric and mandatory guardrails

## Results
- Candidate commit or patch, run environment and exact commands
- Baseline, candidate and competitor counts with denominators
- Raw outputs and any errors, timeouts or unsupported cases
- Reviewed disagreements, losing cases and their evidence
- Gate results, reviewer and review limitations

## Decision
- WIN / IMPROVED / NO WIN / INCONCLUSIVE
- Supported claim and where it applies
- Unresolved issues and next experiment
```

## Example charter for an unused-file round

Compare the previous `unshit` build, the candidate, and Knip on pinned TypeScript repositories unused in tuning. In their shared scope, the candidate must identify at least as many independently confirmed unused files as Knip and produce fewer confirmed false positives. Freeze a minimum meaningful difference and sample size before running the comparison. Report unknown cases and any clean files that would have been deleted. A detection win and a fixer win are separate results, each with its own guardrails.
