# unshit Idea Bank

Use the [development round protocol](ROUND_PROTOCOL.md) to freeze the pilot design, win conditions, and regression limits before measuring. Keep proposals parked until the pilot meets those conditions. Record the commands, results, and decision alongside each proposal.

| Idea | Status | Evidence needed before implementation |
|---|---|---|
| Local hook activity | Available via explicit opt-in | Verify that the default invocation creates no activity log, the opt-in captures clean and blocked verdicts without code or file paths, and a write failure does not change the hook exit status. |
| Adaptive guidance during AI edits | Parked | Pilot short, advisory suggestions based on verified repeat findings. Replay the same tasks with guidance on and off, using identical final checks. Require a predefined useful improvement in first-attempt success or repeated regressions, with limits on clean edits interrupted and added hook latency. |
| Model and agent benchmark | Parked | Replay tasks on fresh project copies with pinned model versions, agent setups, instructions, tools, and attempt budgets. Run repeats and report results by task type. Require stable conclusions across repeated runs before publishing a score. Keep benchmark runs separate from normal hook execution. |
| Task and model attribution | Parked | Show that the integration supplies reliable identifiers and can distinguish missing attribution. Validate event linkage across retries and final review. Define what users can inspect, export, and clear before collecting additional fields. |

Keep the proposed features independently configurable and off by default. Use aggregate local hook results as operational feedback. A controlled comparison needs its own task-level outcomes, including final verification and sample size.
