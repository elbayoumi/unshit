# Round 1 harness (fix --apply safety)

Scripts used for the v0.10.2 run in [docs/DELIVERY_R1_REPORT_V0102_AR.md](../../docs/DELIVERY_R1_REPORT_V0102_AR.md).

Set `R` to a work directory that holds `base-zustand`, `base-umami` and `base-commander` (clean checkouts with dependencies installed) and a copy of the `unshit` wrapper from this folder. Set `UNSHIT_BIN` to the built `bin/unshit.js`.

- `run.sh <name>`: copies `base-<name>` to `run-<name>`, runs the project's verify script, previews, applies, verifies again, then reruns preview and apply. Output goes to `out-<name>/`.
- `kill.sh <seconds>`: applies on a fresh copy of `base-umami`, sends `kill -9` after the delay, then checks the tree and reruns `--apply`.
- `verify-*.sh`: the pinned verify commands per project.

It writes only to copies under `R`; never point it at a real checkout.
