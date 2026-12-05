# Standards benchmark, part 1

This folder explains the first step toward a reproducible, standards-mapped benchmark. It does not certify anything against ISO and it does not detect who wrote the code.

## What exists

- **Rule cards** (`src/standards/cards.ts`): for each rule the frozen suite scores, the evidence it looks at, references with an honest match level (`exact`, `related`, `none`), language status, exclusions, near-miss fixtures and severity. `tests/standards-cards.test.ts` checks that cards name real rules, that every fixture exists, and that no citation claims more than was read.
- **`unshit standards [path]`** (opt-in, experimental): runs the normal scan and reports, per language family, each rule as `measured`, `advisory` or `not-assessed`, with finding counts only where the rule looks at that language. It changes no other command.
- **Default-output parity gate** (`benchmark/parity/run.mjs`): records the exit code and a SHA-256 of `scan` (json, human), `score` and `pin` for all 188 frozen cases and fails if any changes. Re-recording needs a written reason in the PR.
- **Frozen suite runner fix**: each case is scanned from a copy without `expected.json`. The label file named the dependency under test, so `deps/unused-dependency` read it as a use and recall fell to 0 on main. No fixture or label was edited.

## Status words

| Status | Meaning |
|---|---|
| measured | scored against the frozen benchmark for this language family |
| advisory | the rule runs on this language, no benchmark covers it |
| not-assessed | the rule does not look at this language; zero findings says nothing |

## Citation rules

- ISO/IEC 25010 and 5055 are cited by their catalogue pages only. Only the abstracts were read, so they are context and never a clause for a rule.
- A CWE is marked `exact` only after its description was read and says what the rule detects. Today that is CWE-1047 for import cycles. Everything else is `related` or `none`.
- No unshit threshold (complexity maximum, clone size, file length) is an ISO or CWE requirement.

## Not in this step

No new cross-language detection, no score changes, no default promotion. Rust, Python, Dart and PHP show up as `advisory` or `not-assessed` until fixtures exist.

## Run

```bash
pnpm build
node benchmark/frozen/run.mjs
node benchmark/parity/run.mjs            # full check, several minutes on one core
node benchmark/parity/run.mjs --only holdout   # one suite
```
