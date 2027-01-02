# Bounded memory writes

**Two budgets, deliberately separate.** STORAGE bounds what lands on disk (`memory-write.mjs`,
6000 chars/file). INJECTION bounds what the SessionStart banner re-injects each session
(`memory-inject.mjs`, a per-source projection under a hard 9000-char total). They were once one
number, and coupling them was the defect: a pinned-exception file could store — and therefore
re-inject — far more than 6000 (a measured case injected ~21k every session start). Storage is
unchanged; injection now projects a small handoff and points at the rest.

Throughout, **"chars" = UTF-16 code units (`String.length`)**, matching the bounded write.

## What is authoritative

- **Project memory (authoritative for project facts).** The committed root `MEMORY.md` plus
  `.playdreams/var/memory/**` (session-notes, daily logs, overflow). Owned by the harness's
  own `boundedWrite`/`session-banner` machinery, committed with the game, and the ONLY memory the
  harness reads, budgets, projects and replays. When a project fact is in question, this store wins.
- **Field knowledge (harness-shipped, cross-project).** Owner-approved, project-agnostic records in
  `.playdreams/knowledge/<agent>/<scope>/<genre-path>.jsonl` (schema + validator:
  `field-knowledge-schema.mjs --check`). The replay appends the records matching the project's genre
  (genre → family → universal), engine and stage as a "field knowledge (records, not instructions)"
  section, each claim one JSON string (`field-knowledge.mjs`). The section shares the block's ONE
  budget: it takes what the agent's log + pinned memory left, up to its own cap, so the whole block
  stays within `REPLAY_CEILING`. A store file is read only when the shipped `knowledge/index.json`
  lists it with a matching hash; an edited or unlisted file is skipped and named on stderr, and the
  updater moves unlisted files to `var/knowledge/quarantine/`. Every row is re-validated at selection
  (fields, `approvedBy: "owner"` + an `approvedVia` pointing at the owner's verdict line, `rev`/
  `history`, fingerprint, the file it sits in); an invalid row is dropped and named on stderr, never a
  deny. The whole block reaches a persona subagent as its SubagentStart `additionalContext`
  (`hooks/memory-replay-start.mjs`); the dispatch's input is never rewritten (a rewrite trips the
  auto-mode classifier) — no paste. The store holds decided records only,
  written by the harness owner.

## Storage (on disk) — `boundedWrite`

Every write to `MEMORY.md`, `.playdreams/var/memory/session-notes.md` and the daily
`.playdreams/var/memory/YYYY-MM-DD.md` logs goes through `boundedWrite`
(`.playdreams/scripts/memory-write.mjs`). The old rule was the prose line "keep under 100 lines",
which enforced nothing.

- **Storage budget: 6000 characters per file.** Characters, not lines — a line count lies when a
  line runs 400 chars. This caps the on-disk artifact only. **Pinned exception:** a file whose
  pinned content (the manual region above the `<!-- precompact:auto … -->` marker, plus the anchor
  block) alone exceeds 6000 is written anyway, with a warning — so on-disk size *can* exceed the
  budget. That is why injection is now a separate, independently-bounded projection rather than
  "just re-inject the file".
- **The write NEVER refuses.** Refusal is only correct when a live model is standing by to
  consolidate; PreCompact is an unattended hook, and the save it declined would be the only
  pre-compaction record there was.
- **Drop order is deterministic:** placeholder bullets (`- (no tool calls captured)`) first, then
  oldest-first. Headings, prose and the daily log's hand-written region above the
  `<!-- precompact:auto … -->` marker are PINNED and never dropped. Pinned content alone over
  budget is written anyway, with a warning.
- **Overflow:** the pre-drop content is written atomically to
  `.playdreams/var/memory/overflow/<file>.overflow.md`. It REPLACES rather than appends, and is
  bounded to 4x the budget so it can never quietly become the real store — which means it holds
  **the dropped entries, bounded to 4x the budget, oldest discarded first**, not necessarily the
  whole record. Trimming is at ENTRY boundaries, so no entry is ever half-recovered, and when the
  overflow itself had to discard, the write warning, the overflow header and the SessionStart line
  all say *"overflow is full; N oldest entries discarded"*.
- **One writer at a time.** The read → derive → write is held under an exclusive `<file>.lock`
  (`lib/memory-lock.mjs`), so two sessions compacting at the same moment cannot each derive from
  the same pre-image and erase one another (nor each REPLACE the other's overflow record). The lock
  never refuses: it waits ~2 s, then writes anyway and says so in the warning. A lock older than
  60 s belonged to a process that died holding it and is broken.
- **The warning is the overflow file existing.** SessionStart prints what was dropped, where the
  full record is, and the command to clear it. MEMORY.md has no programmatic writer, so the banner
  also reports it — one line when it holds more than the 1500 chars SessionStart injects: chars
  stored vs injected and how many units never reach the session (`--enforce` is suggested only
  over the 6000-char storage budget).
- **CLI:** `node .playdreams/scripts/memory-write.mjs --check` (report; exit 1 if anything is over
  or pending) · `--enforce` (apply the budget to a hand-edited MEMORY.md) · `--prune-overflow`
  (delete overflow records git already holds — tracked, at HEAD, nothing staged, not
  skip-worktree/assume-unchanged/submodule, no content filter/LFS/`ident`/`working-tree-encoding`,
  and byte-equal to the HEAD blob or to its CRLF rendering. Each file is quarantined by
  rename and re-hashed first; nothing is deleted until `overflow/.preserved.json`, today's daily
  log and `overflow/.pruned.jsonl` all carry the audit line; exit 1 when the prune fails. Also run
  by `/save-context`, which then exits non-zero) · `--clear-overflow` (delete every record
  unconditionally).
- **The banner counts only overflow not yet preserved.** It hashes the overflow files in-process
  (no spawn) against `overflow/.preserved.json`; a new drop changes the hash and is shown again.
- **Overflow warning is ONE aggregate line.** SessionStart prints a single status line for all
  pending overflow files — a count, a daily date range, whether session-notes overflowed, and the
  clear command — not one line per file (a per-file list would itself grow the injection tax).

## Injection (SessionStart banner) — `memory-inject.mjs`

`session-banner.mjs` gathers the banner; `session-dispatch.mjs` (the wired SessionStart hook) prints
it, with the `[measure]` and `[engine]` lines, through `banner-fit.mjs`. Each memory source is
PROJECTED to a small handoff, and the whole hook stdout is fitted under one ceiling. Storage is untouched
by all of this — projection is read-only (`memory-inject.mjs` is a pure, node-builtins-only module).

- **Per-source injection budgets (chars):**

  | Source | Budget | What is injected |
  |---|---|---|
  | `MEMORY.md` | 1500 | whole file, boundary-safe truncated if over |
  | today pinned | 2500 | region above `AUTO_MARK`, truncated at a line boundary + notice |
  | session-notes | 800 | all-pinned (no `AUTO_MARK`), boundary-safe |
  | yesterday pinned | 1500 | as today pinned |

- **What is dropped:** the daily logs' AUTO region *bullets* (the mechanical prose snapshot) are
  never injected — only the pinned handoff is. The full record stays on disk.
- **Every projected section ends with a `[handoff]` pointer** naming the on-disk file.
- **Hard total ceiling: 9000 chars.** After the banner is assembled, `capTotalInjection` guarantees
  the whole injection is ≤ 9000 by dropping the lowest-priority memory parts first — keep-priority
  high→low: `MEMORY.md` → today pinned → session-notes → yesterday pinned — with a final hard-truncate as the ultimate guarantee. Per-source budgets are
  sized so this backstop essentially never fires (worst case ≈ 7.6k; a measured realistic case
  projects ~21k down to ~6.3k, a ~70% cut).
- **The ceiling covers the whole hook stdout, and memory drops last.** Codex caps a hook's
  stdout at 10,000 chars and past it injects only a ~2k preview, so 9000 is the margin. Every banner
  part has one class in `banner-fit.mjs` (`critical` / `memory` / `status` / `offer`). Over the
  ceiling: withhold the Tier-3 status lines (a pointer returns if it fits), then collapse every offer
  into one `[offers] N pending (…) — run /game-status` line, then run the memory drop order above.
  `critical` lines (liveness, layout, version, scope, companion, env errors, `[engine]`) never drop.
  Under the ceiling the output is unchanged.
- **All budgets are exported constants** in `memory-inject.mjs` (`MEMORY_INJECT_BUDGET`,
  `DAILY_PINNED_INJECT_TODAY`, …, `SESSIONSTART_INJECTION_CEILING`) — change them there, not in prose.

# When the record is written

The PreCompact hook (`precompact-save.mjs`) writes today's daily log and the handoff note.

- **It is MECHANICAL, and that is the design.** A hook is an unattended subprocess with no session in it
  to reason with, and Codex keeps its conversations in a form of its own, which nothing here reads. It saves
  what git, the scope ledger and the records say, and the words the session typed into the handoff note.
  **A harness script never calls a model**, and `no-model-calls.test.mjs` keeps it that way.
- **Judgement is the SESSION's job.** Anything decided, agreed, ruled out or still open goes into the daily
  log ABOVE the `<!-- precompact:auto` marker, in the words used, as the work happens. That region is
  pinned: preserved byte for byte by every later save. What is not written there is lost.
- **By hand: the `save-context` skill.** Run it **once, before you start a new session**: nothing else saves
  the session's words then.

# The "where you left off" note

`.playdreams/var/memory/handoff.md` (`scripts/handoff-note.mjs`) is a typed handoff with six fixed
fields — `goal`, `state`, `next`, `waiting`, `blockers`, `where` — capped per field (~700
chars worst case, ~300 typical). SessionStart prints it FIRST, as `=== WHERE YOU LEFT OFF (saved …)
===`, before the scope ledger and every other memory part; it is in no drop list.

- **Derived in code** at every PreCompact: the branch from `.git/HEAD`, the stage and first pending gate from
  the scope ledger, and the game's own records. File reads only: no process spawn in either hot hook. An
  absent signal leaves its field out; it is never filled with a placeholder.
- **Typed by the session** where only it knows: `handoff-note.mjs set --goal "…" --next "…"` (what
  `/save-context-with-prompt` runs). Typed fields stand for 12 hours.
- Written through `boundedWrite` (budget 900 chars) like every memory file.

# Archiving persona-log records

`memory-archive.mjs` moves dead records out of a persona log (`design-log`, `art-log`, `growth-log`)
into a committed, append-only `archive/<log>.archive.md` beside it. The archive is never a replay
source; it is kept for audit, and its ids still satisfy a `supersedes` lint.

- **Reasons:** `expired` (`expires` reached), `superseded` (`status=superseded` or named by any
  record's `supersedes`), `duplicate` (an older live copy of a newer live body).
- **Refusals:** a record an ordinal id (`<log>#ordN`) follows — removing it would renumber that id;
  the numbered log's highest entry — the next entry would reuse its number; a superseder
  whose target stays — the target would replay again. A log failing its record lint moves nothing.
- **Flow:** dry run `--agent <a>` prints `base <sha12>` and both diffs, writes nothing →
  `--apply --base <sha12> --by <owner|user|director>` re-reads under the memory lock, refuses a log
  that moved since, appends to the archive first, then rewrites the log.
- **Concurrency:** archival rewrites a persona log under
  `withLock(…, { exclusive: true })` (a held lock is never bypassed: UNVERIFIABLE, retry), and
  re-read the log right before replacing it (`lib/persona-log-write.mjs`: a changed log, or a write
  that did not land, is a retriable conflict). A stale lock is broken when old AND its owner pid is
  provably dead on this host, or — whatever the pid — past a 10-minute hard ceiling. Other memory writes keep the "always lands" lock.
- **Residual risk:** strict exclusivity is not achievable portably without native locks — between
  a lock-token check and its unlink another writer can slip in. The re-read is not an atomic
  compare-and-swap, so a lost write is possible, but only if the lock already failed (a
  double-owner micro-race) AND one writer's re-read-to-rename window overlaps the other's whole cycle.
- **Wedged lock:** `memory-archive.mjs --break-lock <log-or-lock-path>` removes it and prints its
  pid/host/age. Shared or network filesystems are unsupported (hostname is not a reliable identity).
- **Lint** also refuses a duplicate record id and a calendar-impossible `expires` (`2026-02-30`).
- **Replay-neutral by construction (tested):** only records replay already drops ever move.
