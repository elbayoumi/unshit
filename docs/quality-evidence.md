# Quality evidence and regression policy

This tool reports different evidence from the build, typechecker, tests, and
release verification. A score is not approval to ship.

## Regression fixtures

- **Architecture coverage:** Count internal import attempts from each source
  file, including unresolved imports. For an intra-package contract, check the
  package's source coverage independently of any sibling. Keep the aggregate
  coverage in the report for context. A scope below 80% resolution is listed
  as incomplete; its absence of findings is not proof of compliance.
- **RTL layout:** Recognize mirrored position/spacing utility pairs in a JSX
  className. Continue reporting locale-dependent user-facing strings, even on
  the same element. A generic fixture keeps the test independent of any client
  project.
- **Invalid thresholds:** An unknown or missing threshold is not a successful
  scan. Reject it before loading or writing scan data.

## CI-facing behavior

`unshit structure DIR --format json --fail-on error --no-cache`:

| Exit | Evidence |
|---:|---|
| 0 | Assessment completed and nothing meets the threshold. |
| 1 | At least one verified finding meets the threshold, even if another scope is incomplete. |
| 2 | Invalid command or arguments. |
| 3 | No verified finding meets the threshold, but the assessment is incomplete. |

Without a threshold, structure remains diagnostic. In CI, decide separately
how to handle incomplete scopes and known baseline debt. Do not enforce the
whole existing backlog as if it were newly introduced.

## Extending coverage

When real projects reveal a problem, record a minimal positive and negative
fixture, then re-run the same pinned snapshot before and after the change.
Track true positives, false positives, missed cases in the fixture set,
coverage per language/package, and scan time. Introduce new heuristics in
report-only mode before making them blocking. Never auto-apply uncertain
findings; use the stack's own analyzers and runtime tests as corroboration.
