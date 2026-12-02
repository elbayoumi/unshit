# Round 2 harness (guard --changed against the full scan)

Used for [docs/DELIVERY_R2_REPORT_AR.md](../../docs/DELIVERY_R2_REPORT_AR.md).

```sh
UNSHIT_BIN=$PWD/bin/unshit.js WORK=/tmp/r2-work \
  ZUSTAND=<checkout> COMMANDER=<checkout> HONO=<checkout> node benchmark/guard-round2/run.mjs
```

Each checkout is cloned into `WORK`; the originals are never written. For each project it applies four changes (a comment only, a new finding, a new unused file, an edit staged and then undone), scores `guard --changed` with and without `--lines` through the CLI and the MCP tool, and compares both with a full scan projected onto the changed files and lines (computed from `git diff HEAD -U0`, independent of the guard code). Results go to `WORK/results.json`.
