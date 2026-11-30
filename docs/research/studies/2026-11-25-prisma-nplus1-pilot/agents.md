# Agents & Independence Record

- **Coordinator:** Antigravity (Gemini 4 Hydrogen Medium) — froze charter/sentinels, briefed agents, merged logs, ran gates.
- **Protocol Reviewers (independent contexts, different models — I2/I1):**
  - Architecture & Crewloom Integration: `opencode/big-pickle`
  - Practicality & Pilot Feasibility: `opencode/beam-free`
  - Adversarial Red-Team: `opencode/nemotron-3.5-super-vl-free` (`deepseek/deepseek-v4-pro` failed: `Insufficient Balance`)
- **Pilot Study Agents (separate contexts, different models):**
  - Searcher-1 (Problem-First): `opencode/beam-free` (12 searches, shell `gh`/`npm`/`curl`)
  - Searcher-2 (Ecosystem-First): `opencode/nemotron-3.5-super-vl-free` (12 searches, shell `gh`/`npm`/`curl`)
  - Verifier & Re-screener: `opencode/big-pickle` (inspected all 17 candidates via npm/GitHub APIs, wrote `screening.md` and `claims.jsonl`)
  - Attacker: `opencode/deepseek-v4.1-flash-free` (no part in searching or verifying; up to 10 searches)
- **Independence level achieved:** `I2` between Searcher-1 (`beam-free`), Searcher-2 (`nemotron-3.5-super-vl-free`), Verifier (`big-pickle`), and Attacker (`deepseek-v4.1-flash-free`), all under `opencode` CLI with separate contexts and distinct model families (shared GitHub/npm search endpoints).
