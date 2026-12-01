# Round 18 protocol: fair dead-code comparison with knip

Written before any round-18 measurement. Changing a criterion after results exist
requires a dated note here that says what changed and why; the original text stays.

## Question

For each rule, is unshit ahead of knip on code neither the detectors nor the oracle
were tuned on? The answer is given per rule. No aggregate "better than knip" claim.

| unshit rule | knip issue types |
|---|---|
| `ts/unused-file` | `files` |
| `ts/unused-export` | `exports` |
| `ts/unused-type-export` | `types` |
| `deps/unused-dependency` | `dependencies`, `devDependencies` |

## Data

- **Dev set:** hono, execa, zod, commander.js, fastify. Used to find and fix bugs.
  Numbers on it are never reported as precision on unseen code.
- **Holdout set:** projects not used in any earlier round, including applications and
  at least one monorepo, not only libraries. Names and commit SHAs are recorded here
  before either tool runs on them. No fix based on a holdout finding is made before
  the holdout numbers are recorded. After that the set counts as dev data.

## Run conditions

- Both tools run on a copy of each project with dependencies installed, with install
  lifecycle scripts disabled. The project checkout used for judging is the same one.
- knip version 6.48.0. A knip or unshit config that the project itself ships is
  respected; we add none of our own. Each project is labelled "ships knip config"
  or not, and results are also split by that label.
- A project where either tool fails to load or reports a config-load error is listed
  as excluded with the error, not silently counted.

## Matching

A finding is `(project, rule, file, symbol)`; for dependencies
`(project, manifest, package)`. Findings split into: both tools, unshit only, knip only.
A finding in a file that one tool excludes by default is kept and counted as a miss
for that tool.

## Judging

- **True issue:** removing it (the file, the `export` keyword, or the dependency
  declaration) breaks no install, build, type check, test, package script, runtime
  load by path, or public API reachable through the package's published entry points.
- Verdicts: `true`, `false`, `undecidable`, each with `file:line` evidence or the
  searches that came back empty.
- Sample per project-pooled rule: for each of "unshit only" and "knip only", all items
  if at most 40, else 40 drawn with seed 20261128; from "both", 20 drawn the same way.
- The judge gets a shuffled list with tool labels and tool messages removed. A second
  judge repeats at least 20% of items; disagreements are reported with their count and
  settled by a third pass against the definition above.
- Judges are not the agents that changed detector or oracle code in this round.

## Metrics, per rule

- **Precision:** `true / (true + false)`, estimated per tool by weighting each stratum
  (both, own-only) by its full size. `undecidable` is reported separately with the
  bounds it implies (all true, all false).
- **Relative recall:** the tool's share of the estimated true issues pooled from both
  tools. Issues missed by both are invisible, so this is not absolute recall.
- **Speed:** median wall time of 5 runs after 1 warm-up, same machine, same copy.
  Reported next to the verdict and never merged into it.
- 95% intervals come from a seeded bootstrap that resamples within strata.

## Verdict, per rule, on the holdout only

- **Ahead:** unshit's precision estimate is not below knip's, the 95% interval of the
  relative-recall difference (unshit − knip) is entirely above 0, and there are at
  least 20 estimated pooled true issues from at least 3 projects.
- **Behind:** the mirror image in knip's favour.
- **Trade-off:** each tool is better on one of precision or relative recall, with the
  95% interval of each of those differences excluding 0.
- **Inconclusive (غير محسوم):** everything else, including too few items.

If one rule's `undecidable` bounds could flip its verdict, it is inconclusive.

## Recorded projects (added 2026-11-28, before either tool ran on them)

| Holdout project | Kind | Commit | Ships knip config |
|---|---|---|---|
| umami-software/umami | web application | `dbb8d606fbd4e99220fb83bcb4abad3e0f97f42a` | no |
| louislam/uptime-kuma | web application | `ddbf68609cb76b0f85736ccbcf5683a2e4b9b442` | no |
| excalidraw/excalidraw | monorepo, app and packages | `f4e5226a3d84d51758e5967c23674f3671c11ea5` | no |
| lukevella/rallly | monorepo, application | `19241aa1de4bcaa8984599e7ad5b08a03462a3e9` | yes (`apps/web/knip.json`) |
| trpc/trpc | monorepo, library | `07180f3a07094649340d864db9f5cb4a22dfbe7b` | no |
| pmndrs/zustand | small library | `5d66d53be80363b94491868b41325ea058fd16bb` | no |

None of their names appear in earlier tests, benchmarks or research notes in this repository.

## Notes added 2026-11-29, before either tool ran on the installed copies

- **Cache:** unshit caches per-file findings by default; knip does not. unshit runs
  with `--no-cache`, and `.unshit/` is removed before every run (the five dev copies
  carried one over from the corpus).
- **rallly config:** both tools run at the repository root, where knip does not read
  `apps/web/knip.json`. The project has no script that runs knip. To respect the
  file, knip findings on `apps/web/i18next-scanner.config.js` or on exports tagged
  `@lintignore` under `apps/web` are removed before matching.
- **Installs:** execa and fastify ship no lockfile; the generated ones are saved.
  zod's `pnpm-lock.yaml` fails under pnpm (`no entry for 'zod@4.6.7'`), so it was
  resolved afresh with pnpm 12.15.0; the generated lockfile is saved, the shipped one
  restored. excalidraw's `yarn.lock` was pointed at registry.npmjs.org for the
  install and restored. All installs ran with lifecycle scripts disabled.
- **Runner:** `benchmark/r18/run.mjs`.


## Notes added 2026-11-29, after the first run and before matching or judging

Seen at this point: exit codes, stderr, timings and per-type finding counts.

- **Excluded:** umami and trpc, by the config-load rule above. knip exit 2.
  - umami: `Error loading prisma.config.ts (Cannot resolve environment variable: DATABASE_URL.)`
  - trpc: `Error loading examples/tanstack-start-sse-chat/drizzle.config.ts (Missing POSTGRES_URL
    or DATABASE_URL environment variable)` and `Error loading examples/nuxt/nuxt.config.ts
    (File './.nuxt/tsconfig.json' not found.)`

  The verdict set is zustand, uptime-kuma, excalidraw and rallly. Both loaders failed for
  want of environment or generated files we did not provide; it is not a measurement of
  either tool on these two projects.
- **knip stdout:** on rallly and trpc, project config files print before the JSON report.
  The report is read from its first `{"issues"`.
- **Judging scope:** only the holdout verdict set is sampled and judged.
- **Speed is provisional:** the 1-minute load average was 13 to 16 on 15 cores during the
  run, and Spotlight indexing was among the busiest processes. Timings are to be measured
  again on a quiet machine.

## Notes added 2026-11-29, before any judge verdict existed

- **No verdicts yet:** the free OpenCode models tried as judges (`seaglass-alpha-free`,
  `big-pickle`, `iceman-free`) stopped with `Free usage limit reached` before writing a
  verdict.
- **Scoring code:** `benchmark/r18/metrics.mjs`, written now. It fixes these readings of
  the text above:
  - A stratum's share of true items is `true / (true + false)` of its sample.
  - "From at least 3 projects": at least 3 projects hold a sampled item judged true.
  - "Bounds could flip": each stratum's undecidable items are taken as all true or all
    false, in all eight combinations; any change of verdict makes the rule inconclusive.
  - The bootstrap takes 10000 replicates with seed 20261128 and reports percentile
    intervals. A replicate in which a needed stratum has no decided item is skipped.
  - The second judge repeats 20% of each rule's sample, rounded up, drawn with the same
    seed (`--draw-second`).

### Note added 2026-11-29: first judge run rejected, judge isolation

- Route: judge runs from the CLI were refused by the provider's free-tier limit, so the user runs
  them in the OpenCode desktop app (2.4.2, model `hy4-flash-free`).
- The first zustand run is rejected and enters no number. The session's only user message was the
  project path, without the judge prompt. The judge then read files outside the project, including
  the head of `sample/key.json`, which showed the stratum of all 12 claims before it wrote its
  verdicts. The file is kept as `judging/rejected/j-zustand.app-run1-saw-key.verdicts.json`.
- From now on a judge works on a copy of the project in a neutral directory outside the benchmark
  tree, with its items and prompt inside `.r18-judge/`. Every session's tool calls are audited
  before its verdicts count; a session that reads the key, the sample, raw tool output, other
  verdicts or anything about the tools is rejected. The 12 zustand claims are judged again in a
  new session.

## Note added 2026-11-30: judging as it was actually run

Written after the verdicts and metrics existed. It changes no criterion. It records
departures from the text above and the limits they leave.

### Judges

At the user's request OpenCode was dropped for Claude and Antigravity models. Before
that, attempts on 2026-11-29 through the OpenCode CLI (2.4.2 and 1.19.6) and desktop
app met free-tier limit refusals or gave runs that do not count; OpenCode was also
reinstalled and its version changed during those attempts.

| Pass | Scope | Model and client |
|---|---|---|
| first | zustand (12) | Gemini 4 Hydrogen High, Antigravity CLI `agy` 1.5.20 |
| first | excalidraw (78), uptime-kuma (97), rallly (85 + 84) | `claude-sonnet-5-5` subagents |
| second | 70 claims outside zustand | `claude-opus-5-5` subagents |
| second | zustand (2) | `claude-sonnet-5-5` subagent |
| third | r18-303 | `claude-haiku-5-5` subagent |
| third | r18-201, r18-210 | none accepted; entered as `undecidable` |

- The coordinator launched the judges itself instead of the user. Judges were fresh
  agents that had changed no detector or oracle code.
- The first pass mixes two model families, and the zustand project is the only
  Gemini one.
- Gemini quota ran out; it was not waited for. Partial runs were discarded, including
  an uptime-kuma run that started a subagent whose transcript was not audited.
- Claude Fable needed paid usage credits, which were not spent.

### Isolation, and what it does not cover

- Judge copies have fresh history (trees equal to the recorded commits); later copies
  were made with `.r18-judge/` excluded.
- `agy`'s permission allow-list did not isolate the judge. It ran inside a macOS
  `sandbox-exec` profile, checked with a canary. The profile allows everything it does
  not deny; it denies the projects tree outside the copy and the known session and
  scratch directories, so it is not a complete sandbox. The prompt had an added note
  describing the environment.
- No `agy` run used its code-search tool, including the accepted zustand pass.
- Claude subagents were isolated only by instruction, `chmod 000` on sensitive paths
  and an audit of the transcript. This is weaker than a sandbox. They also received
  this repository's agent instructions and memory index as context, so they were
  blind to the tool behind each claim but not to the fact that unshit exists.
- Symlinks leaving the copy were checked in the accepted Claude copies and found none
  (not checked in two rejected copies).
- Second and third passes, but not the first, carried an added instruction not to
  reshape a blocked call.

### Deviations inside accepted Claude runs

- Some runs used commands outside the requested form (searches through the `rtk`
  wrapper, `cd`, shell loops). Some calls were blocked because a hook rewrote them.
- Some judges tried again after a block. First pass, which had no rule about this:
  one rallly judge reissued commands as the hook quoted them, and the uptime-kuma judge
  reshaped searches. Second pass, against its instruction: one rallly judge, after a
  hook-blocked call, used a file read and a narrower search for the same read-only
  question. All stayed inside the copy.
- uptime-kuma first pass had a blind follow-up for claims left unsupported by blocked
  searches. r18-303 became `undecidable` there. Evidence for r18-205, 234, 249 and
  293 is weaker than for the rest.
- In excalidraw, r18-201, 210, 214, 266 and 336 are judgement calls: nothing imports
  them, and `false` rests only on the published `"./*"` types subpath. The judges did
  not apply that reason uniformly (see the results). The same unevenness may affect
  excalidraw claims that only one judge saw.
- One second-pass rallly judge reported 10 true / 4 false in its final message while
  its file, written once, holds 11 / 3. The file is what counts.
- The third-pass uptime-kuma run also made one empty call to a tool that does not
  exist, with no effect, and had one failed command. Its evidence was spot-checked
  against `package.json` and `package-lock.json`.

### Rejected third-pass runs

- Gemini: three runs answered `undecidable` because search was unavailable and
  commands were denied; one also had a subagent active that was not audited.
- Claude Haiku on r18-201 and r18-210: the first of two searches ran although its
  report did not say so correctly. Rejected for tool failure and misreport. Its
  answers were also `undecidable`, so the entered values do not depend on rejecting it.

### Speed

- The re-run of 2026-11-30 (05:03 to 05:21 EET) is rejected: the system power log shows
  the Mac asleep or in DarkWake during the window (lid closed, on battery), and one
  knip run took 1037606 ms. Both tools' findings in that run were identical to the
  first run's on all four projects.
- Speed is to be measured again with the lid open, sleep prevented for that process
  only, and the power log checked for the window. Until then it is provisional.
