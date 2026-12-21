---
description: Read a gameplay video into a cited measurement record — frames, layout boxes, named spans, a measurements ledger, and the classified list of what the footage cannot answer. Analysis only; it stops at the record.
argument-hint: <video-path> --fps native|<N> --width native|<N> --spans <s:e,...>|whole [--clip-id <id>] [--what "<what to read>"]
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name read-video`

You are the orchestrator. `$ARGUMENTS` names a video and its measurement basis.

**Do not do this work inline.** It is open-ended, verbose, context-hungry and authors artifacts —
dispatch it (doctrine Non-negotiable #7). Raw video never enters an agent context: the scripts write
frame *files* and return compact JSON, and the dispatch opens at most a handful of stills.

1. **Refuse an incomplete basis, before anything else.** `<video-path>`, `--fps`, `--width` and
   `--spans` are all REQUIRED. If any is missing, print what each one decides and ask the user —
   never default them. They are the measurement basis, and a caller that picks them silently invents
   the very thing the four-part citation exists to make traceable. Recommend `--fps native`
   (a chosen rate is a decision about what the read is allowed to find; a 1 fps dump once concluded
   a game had no title screen, and it is 1.96 s long). `--spans whole` is a legitimate answer — it
   says the clip is one span, typed deliberately.

2. **Resolve the model.** `node .playdreams/scripts/model-router.mjs research`. Pass the answer as
   `model:`; never hardcode it. On a returned BLOCKED, or a second failure on the same clip,
   re-resolve with `--escalate`. No review dispatch — this is an analysis artifact, not code.

3. **Dispatch one agent, with the `video-read` skill and the full argument set pasted in.** Give it
   the video path, the three basis flags verbatim, the `--clip-id` if the user gave one, the
   `--what` text. Tell it to run the skill end to end:
   `init` → `run` → (the span-set refusal → `--select` after the user picks) → measurements →
   absence list → `validate` → `handoff`.

4. **The span selection comes back to you.** The first `run` normally refuses: any clip with more
   than one candidate span needs a user-validated span set. Show the user the candidate spans and
   their boundaries, get the selection, and pass it to the dispatch as `--select <span-ids>`. Do not
   choose for them — a composer that narrowed the spans itself would be choosing the basis.

5. **Report back the hand-off block plus one status line, and nothing else.** No frame dumps, no raw
   JSON. `pass` (0) and `unverifiable` (2) both deliver a block — `unverifiable` marked, which is
   the normal honest outcome of a read with an open question. `fail` (1) and `absent` (3) deliver
   nothing; report what refused and what would close it.

6. **Then stop.** `/read-video` gates nothing, writes no `scope-state.json` field, advances no
   stage, issues no intake token and authors no game code. Building from the record is a separate
   ask: the user pastes the block into `/write-plan` → `/execute-plan`. Offer that as a next step; do not start it.

This is not Jen's `video-to-frames-import`, which is end-to-end art production from an AI-generated
character clip. Neither is a stage of the other.

$ARGUMENTS
