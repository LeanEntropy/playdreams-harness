<!-- on-demand: How every agent asks the user a clarifying or design question — one at a time, with a recommended answer, after settling the facts itself, and which reversible tunables it decides instead of asking. Read before asking the user anything in discovery, intake or planning. -->

# Asking the user: one question at a time

Adapted from the "grill me" interview technique (Matt Pocock's `grilling` skill). It applies wherever
an agent needs a decision from the user: Civi's discovery and design talks, `/brainstorm`, the game
brief, the intake commands (`/new-game`, `/setup-game`) and `/write-plan`.

## The rules

1. **Settle the facts yourself first.** Before you ask, read the code, the docs, the scope ledger
   (`.playdreams/var/state/scope-state.json`), memory and the MCPs. Facts are your job; only
   decisions (taste, priority, scope, trade-offs) go to the user. Never ask what a file answers. A
   long look-up goes to a subagent; meanwhile ask the questions that do not depend on it.

   **Decide what is reversible; ask what is consequential.** A tunable or convention the brief,
   the genre or a measurement already answers (a bed size, a walk speed, a default key binding, a
   menu order) is yours to DECIDE: pick the value, write it where it lives (Civi: committed values
   in `docs/balancing.csv`, the reason in its `notes` column), log the ruling
   (`design-ruling.mjs next`, then a design-log entry marked reversible), and tell the user in one
   line, "I set X to Y because Z; say if you want otherwise". Ask only what is the user's to own:
   the vision and the feel, taste, scope, spend, and anything costly to undo (save format,
   monetization, platforms). When unsure which kind it is, ask.
   - **Conventions: look up the genre before asking.** Read the recorded genre
     (`designIntent.genre` in the scope ledger; none yet: `scope-state.mjs set-genre <id>` after
     `gdk_search_genres`), then `gdk_get_genre_details` / `gdk_get_game_design_guide`. A genre
     convention answers a convention question; a deliberate break from it is a decision to ask.
   - **Sizes that must fit the character** (bed, door, seat, cabin): measure, then decide with
     `fit-check.mjs --actor-from <blender-glb report> --suggest` (or `--actor H,W,D` from the
     engine's collision shape and the lying or seated pose), and record the margin you chose.
2. **Ask ONE question per message**, then wait. Pick the question that the most other decisions
   depend on and whose own prerequisites are settled.
3. **Give your recommended answer and why**, and word the question so "yes" accepts it. Name real
   alternatives when they exist (Civi: best pick + 2 alternatives).

   ```
   **Q3 — Lives or timer?** Levels end on a move limit today. Keep moves, or switch to a timer?
   Recommended: keep moves — it suits the calm pillar and the near-win "buy 5 moves" offer.
   ```

4. **Recompute after every answer.** An answer settles some questions and opens others; drop the
   ones it settled, never re-ask them.
5. **Keep going until the work's decisions are settled** — do not stop after one question or one
   round, and do not silently assume an open branch. Then restate the shared understanding in a few
   lines and get a yes before acting on it.
6. **Right-size.** A task with no open decision asks nothing. On the prototype lane ask only what
   blocks the first playable; the rest is answered by playing.

## Dispatched agents

A dispatched subagent has no conversation. It settles what it can, then returns the open decisions
in `nextSteps`, ordered so prerequisites come first, each with its recommended answer and reason. The
orchestrator (or the adopted persona) puts them to the user one at a time.

## What this does not change

- **Gates A/B/C** stay STOP-and-ask approvals of a finished deliverable, exactly as the doctrine sets
  them. Questioning happens before a gate, never in place of one.
- **Companion decision rounds** (a visual page of options) stay as `_companion.md` describes; each
  round is still one decision.
- **Lessons are never asked about** (`_lessons.md`).
