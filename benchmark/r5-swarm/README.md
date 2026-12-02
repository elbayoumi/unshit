# r5-swarm

Round 5 harness for `fix --apply --ai` and `fix --swarm`. The agent is a stub (`stubbin/opencode`) with a mode per file: ok, slow, crash, noop, outscope, verifyfail, big. It measures orchestration, isolation and landing, not the quality of a real model's fixes.

Scripts hard-code `R` in `lib.mjs` as the scratch directory; edit it before running. Set `UNSHIT_BIN` to a built `bin/unshit.js`.

- `isolation.mjs`: kill -9, HEAD moving mid-run, per-mode landing.
- `speed.mjs`: 8 independent tasks, concurrency 1 vs 8, alternating, 5 reps.
- `fuzz.mjs <worker> <from> <to>`: seeded runs (seed 1000 + run index) with the invariants listed in `docs/DELIVERY_R5_REPORT_AR.md`.
