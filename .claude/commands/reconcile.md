---
description: Detect drift between implemented game and design docs; update docs only with approval.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name reconcile`

You are the orchestrator running reconciliation. Do:
1. Dispatch a READ-ONLY Civi diff worker (Task subagent_type=civi, model opus): compare implemented reality
   (pd-godot-engineering get_project_index + the latest screenshot pngPath + feature scenes + any
   .playdreams/var/tracking/model-runs.jsonl playtest entries) against docs/GDD.md and docs/features/*.md.
   It ALSO compares (a) committed resource values (`.tres`/`.cfg`, or the engine's equivalent) against
   script defaults — a committed resource value overrides a code default, so the default is not the
   shipped behaviour — and (b) the shipped content inventory (data files under `config.gameDir`:
   levels, tables, `data/*.json`) against what the docs say is missing — shipped content can already
   contain the thing a "capture on the roadmap" pass would add.
   Have it ALSO run `node .playdreams/scripts/ac-coverage.mjs --json` and open its drift report with one
   `ac-coverage:` line -- the acceptance criteria that have NO test tagged `AC: <story-key>/<n>`, named
   (e.g. `ac-coverage: 2 uncovered -- 1-2-player-health/3, 1-4-scoring/2`), or `ac-coverage: all covered`.
   It returns a drift report ONLY -- it does not write canon in this step.
2. Present the drift report to the user as `[Civi]` tagged chat, `ac-coverage:` line included.
   Treat it as an ADVISORY signal, never a gate: it proves an AC *has a named test*, never that the test
   asserts the AC (coverage != correctness), and an untagged-but-tested AC reads as uncovered. An uncovered
   AC is a question for the user ("is this AC real, dropped, or just untested?"), not an automatic finding.
3. ONLY on explicit user approval, dispatch Civi to write the approved updates to docs/GDD.md /
   docs/features/*.md (Civi is the single writer). Stamp scope-state stage back to its prior value.
4. Append a run-log entry (role=game-designer, taskType=reconcile, outcome).
5. Clear the reconcile-pending flag and stamp the seen marker so the Stop hook
   won't immediately re-arm:
   `node -e "import('node:fs').then(({existsSync,rmSync,writeFileSync,mkdirSync})=>{mkdirSync('.playdreams/var/state',{recursive:true});if(existsSync('.playdreams/var/state/reconcile-pending'))rmSync('.playdreams/var/state/reconcile-pending');writeFileSync('.playdreams/var/state/.reconcile-seen',new Date().toISOString())})"`
