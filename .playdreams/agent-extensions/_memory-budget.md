# Bounded memory writes

**Two budgets, deliberately separate.** STORAGE bounds what lands on disk (`memory-write.mjs`,
6000 chars/file). INJECTION bounds what the SessionStart banner re-injects each session
(`memory-inject.mjs`, a per-source projection under a hard 9000-char total). They were once one
number, and coupling them was the defect: a pinned-exception file could store — and therefore
re-inject — far more than 6000 (a measured case injected ~21k every session start). Storage is
unchanged; injection now projects a small handoff and points at the rest.

Throughout, **"chars" = UTF-16 code units (`String.length`)**, matching the bounded write.

## Two memory stores — which is authoritative

Two independent stores both call their top file `MEMORY.md`, and they are NOT the same store:

- **Project memory (authoritative for project facts).** The committed root `MEMORY.md` plus
  `.playdreams/var/memory/**` (session-notes, daily logs, anchors, overflow). Owned by the harness's
  own `boundedWrite`/`session-banner` machinery, committed with the game, and the ONLY memory the
  harness reads, budgets, projects and replays. When a project fact is in question, this store wins.
- **User-level auto-memory (per-machine preference/feedback, never project truth).** Claude Code's own
  `~/.claude/.../memory/` store (one-fact files + an index). It is per-machine, loaded by Claude Code
  into the MAIN session only, and holds how *this operator* likes to work — never a fact about the
  game. No harness code reads or writes it, and it **never reaches a dispatch**: the SessionStart
  banner and the per-agent replay both draw exclusively from project memory, so nothing a subagent
  receives is sourced from the user-level store.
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
  auto-mode classifier) — no paste. The store holds decided records only: a
  project's nominations wait in `.playdreams/var/knowledge/outbox.jsonl`, shown as one `[knowledge]`
  offer line; `--pending` lists them.

The rule is decidable and therefore enforced in code, not by memory (Non-negotiable #8): the injection
source list (`memory-inject.mjs` / `session-banner.mjs` `gather`) and the per-agent replay allowlist
are asserted to contain only repo-relative project paths, never a `~/.claude` / home-directory path
(`dual-store-precedence.test.mjs`). A future edit that tried to inject the user-level store would fail
that test.

> The harness *reports* the user store's size (never its content) — see **Claude Code auto-memory**
> below. Reporting only; it never makes the user store authoritative.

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
  | today anchors | 500 | `ANCHOR_MARK`→EOF slice, absent-tolerant |
  | session-notes | 800 | all-pinned (no `AUTO_MARK`), boundary-safe |
  | yesterday pinned | 1500 | as today pinned |
  | yesterday anchors | 400 | as today anchors |

- **What is dropped:** the daily logs' AUTO region *bullets* (the mechanical prose snapshot) are
  never injected — only the pinned handoff and the anchor index are. The full record stays on disk.
- **Every projected section ends with a `[handoff]` pointer** naming the on-disk file (recovers
  hand-authored pinned text) and `transcript-search.mjs` (recovers dropped auto detail).
- **Hard total ceiling: 9000 chars.** After the banner is assembled, `capTotalInjection` guarantees
  the whole injection is ≤ 9000 by dropping the lowest-priority memory parts first — keep-priority
  high→low: `MEMORY.md` → today pinned → session-notes → today anchors → yesterday pinned →
  yesterday anchors — with a final hard-truncate as the ultimate guarantee. Per-source budgets are
  sized so this backstop essentially never fires (worst case ≈ 7.6k; a measured realistic case
  projects ~21k down to ~6.3k, a ~70% cut).
- **The ceiling covers the whole hook stdout, and memory drops last.** Claude Code caps a hook's
  stdout at 10,000 chars and past it injects only a ~2k preview, so 9000 is the margin. Every banner
  part has one class in `banner-fit.mjs` (`critical` / `memory` / `status` / `offer`). Over the
  ceiling: withhold the Tier-3 status lines (a pointer returns if it fits), then collapse every offer
  into one `[offers] N pending (…) — run /game-status` line, then run the memory drop order above.
  `critical` lines (liveness, layout, version, scope, companion, env errors, `[engine]`) never drop.
  Under the ceiling the output is unchanged.
- **All budgets are exported constants** in `memory-inject.mjs` (`MEMORY_INJECT_BUDGET`,
  `DAILY_PINNED_INJECT_TODAY`, …, `SESSIONSTART_INJECTION_CEILING`) — change them there, not in prose.

# When the record is written, and by which summariser

The PreCompact hook (`precompact-save.mjs`) writes both files. Two things about WHEN and HOW are
not obvious and both are now visible rather than silent:

- **The summariser is MECHANICAL, and that is the design — not a downgrade.** A PreCompact hook is
  an unattended subprocess with no session in it to reason with, so it extracts: the typed handoff
  (goal / state / next / waiting / blockers / where — the same lines as `handoff.md`, pinned against
  the budget), the user's requests and identifier-bearing tool calls (daily log only), and the anchor
  index. It records nothing about WHY. **A harness script never calls a model** — the harness runs inside
  Claude Code, Claude Code IS the model, and `no-model-calls.test.mjs` keeps it that way.
- **Judgement is the SESSION's job.** Anything decided, agreed, ruled out or still open goes into
  the daily log ABOVE the `<!-- precompact:auto` marker, in the words used, as the work happens (or
  when you run `/save-context`). That region is pinned: preserved byte for byte by every later save,
  and dropped only after every auto bullet. What is written there is already the record — compaction
  has nothing left to summarise.
- **A manual save: `/save-context`** → `node .playdreams/hooks/precompact-save.mjs --manual`
  (`--transcript <path>` when several agent sessions share the project dir). Same writers, same
  budget, idempotent — the auto region is REPLACED, so repeat runs never duplicate. Run it **once,
  around 75% context, and ALWAYS before `/clear`**: `/clear` fires no PreCompact hook, so without a
  manual run that session's notes and anchors are simply lost, while `/compact` fires one already.
  Earlier is not better — a later run overwrites an earlier one, and the extraction reads the
  transcript tail either way.

# The "where you left off" note

`.playdreams/var/memory/handoff.md` (`scripts/handoff-note.mjs`) is a typed handoff with six fixed
fields — `goal`, `state`, `next`, `waiting`, `blockers`, `where` — capped per field (~700
chars worst case, ~300 typical). SessionStart prints it FIRST, as `=== WHERE YOU LEFT OFF (saved …)
===`, before the scope ledger and every other memory part; it is in no drop list.

- **Derived in code** on every PreCompact and `/save-context` run, from the transcript tail (first
  ask, last reply, a `Next:` line, a trailing question, a "blocked" line — only from the replies
  since the latest ask), `.git/HEAD` files (branch, worktrees named in tool calls) and the scope
  ledger (stage, first pending gate). File reads only: no process spawn in either hot hook. An
  absent signal leaves its field out; it is never filled with a placeholder.
- **Typed by the session** where only it knows: `handoff-note.mjs set --goal "…" --next "…"` (what
  `/save-context-with-prompt` runs). A typed `goal` survives re-derives for the rest of that
  transcript; the other typed fields survive until the latest user message changes.
- Written through `boundedWrite` (budget 900 chars) like every memory file.

# Searching our own past sessions

`transcript-search.mjs` is the other half of the same problem. A bounded write is lossy by
construction; it is acceptable only because the detail it dropped stays *addressable* — the
transcripts Claude Code already keeps are searchable, so a needle fact from an earlier session
("what did the user say about X", "which file held Y", "what was the error last time Z ran") is
one command away instead of gone.

- **Three commands.** `--build` (index / re-index), `--status` (what is indexed), and
  `<query>` (search). Flags: `--session <id>` · `--role user|assistant` · `--since YYYY-MM-DD` ·
  `--limit N` · `--context N` (neighbouring messages) · `--include-current` · `--json`. Each hit
  reports the session id, timestamp, role, a snippet and `sourcePath:line` — open that line of
  that `.jsonl` and you are looking at the exact event.
- **Scope: this project only.** A session is indexed when the `cwd` recorded in its own events
  resolves to this project root or one of its worktrees (`git worktree list`, plus `.worktrees/`
  and `.claude/worktrees/`). Claude Code's directory name sanitizes every non-alphanumeric
  character to `-`, so `/x/a-b` and `/x/a/b` collide there; the directory match is only a
  prefilter and the events' `cwd` is the authority. Another project's transcripts never enter.
- **Redaction happens at index time.** Key/token/bearer/`.env`-shaped text is replaced with
  `[REDACTED]` before a row is written (`lib/redact-secrets.mjs`), so nothing secret-shaped can
  come back out of a query, a `--json` dump or a grep of the index.
- **The current session is excluded by default** — its contents are already in the context window
  of whoever is running the search. `--include-current` overrides.
- **Rebuild is cheap and never stale.** Rows are owned by their source file: a transcript whose
  mtime/size moved is re-read, one that shrank in place loses its old rows, one that vanished
  loses all of them, and unchanged files are not opened at all. Measured on this machine (2026-09-03):
  226 candidate transcripts, 198 MB read, 6.0 s cold build, 10.7 MB index, ~1 s per query;
  a no-change rebuild is ~1 s.
- **The index is gitignored** (`.playdreams/var/memory/transcript-index/`) — derived, per-machine,
  rebuildable. It is not wired into SessionStart or any hook: it costs nothing until you ask.

# The anchor index

A narrative summary loses exactly the facts a resumed session cannot re-derive: the path, the
scene, the failing test, the error code. `transcript-anchors.mjs` appends a mechanical, LLM-free
`## Anchors` section to both PreCompact records (the session-notes auto section and the daily log's
auto region) — a frequency-ranked list of the identifiers OUR work is addressed by, extracted with
regexes over the TYPED events, tool arguments included (`Bash(command: …)` is truncated at 200
chars in the rendered text, so the prose path cannot see the tail of a long command).

- **Ten categories, first-claim wins:** `errors` (`SCRIPT ERROR:` / `…Error:` / `ERR_*`) ·
  `resources` (`res://…`) · `scripts` (`.playdreams/{scripts,hooks}/*.mjs`, listed by basename) ·
  `files` (`.gd .tscn .cs .ts .mjs` paths) · `scenes` (`*.tscn` basenames) · `autoloads` ·
  `tests` (`test_*`) · `gates` (`A_artDirection`, `B_gdd`, `C_readiness`, `engineGate`,
  `templateScan`) · `scopeKeys` (the camelCase scope-state keys) · `features`
  (`docs/features/<id>.md`, `--id <id>`).
- **Caps:** 8 entries per category, 1200 characters for the whole block (heading included),
  80 chars per id. Categories with no match are omitted. Ranking is count-descending, ties broken
  by first appearance — the same transcript always yields the same index.
- **Priority 2 — dropped LAST by the write budget** (prose bullets are 1, empty-section
  placeholders 0). Prose is re-derivable and stays recoverable in the overflow file; an exact
  identifier is neither. The block lives inside the auto region, so it can never displace the
  pinned manual region.
- **Switch:** `PLAYDREAMS_ANCHORS=0` suppresses the section. That is also the OFF arm of the
  ablation below.

**The ablation (why it ships), in two arms.** Hermes Agent reports 23.3 → 60.0 recall for a
similar index, but that run bundled seven changes with no ablation, so it is not evidence about
ours. Ours is measured twice, and the two arms answer different questions.

**Arm 1 — the saturated-tail fixture** (`precompact-baseline-anchors.test.mjs`). One 42.5 KB
synthetic transcript, ten needles planted (one per category, early/middle/late, half in tool
arguments), the same hook run twice:

| arm | needles recovered | daily log | session notes |
|-----|-------------------|-----------|---------------|
| anchors OFF | **0 / 10 (0.0%)** | 4282 chars | 1803 chars |
| anchors ON | **10 / 10 (100.0%)** | 5091 chars | 2612 chars |

**Read that 0% correctly.** The fixture appends twenty unrelated tool calls after the last planted
needle, so under the summary's last-10/12 policy the OFF arm *cannot* retain anything — the 0/10 is
a property of the construction. What this arm honestly shows is bounded: **anchors recover what a
ten-bullet summary drops.** It is not a measurement of summaries in the wild.

**Arm 2 — the natural corpus** (`precompact-natural-ablation.test.mjs`, measured 2026-09-03 on this
machine). Ten REAL Claude Code transcripts of this project, ≥200 messages each; needles are the
`.gd` / `.tscn` / `.mjs` / `res://` path tokens appearing in the first 30% of each conversation,
found by a regex written in the test rather than by the anchor module's own categories, with **no
tail filtering** — the OFF arm is free to score:

| transcript | messages | needles | OFF | ON |
|---|---|---|---|---|
| 13b63da5… | 255 | 12 | 1 | 7 |
| 2dabc992… | 320 | 11 | 0 | 3 |
| 074472ee… | 227 | 12 | 1 | 7 |
| d0a0f248… | 204 | 12 | 1 | 5 |
| f869b812… | 302 | 12 | 0 | 5 |
| 9bd4e75b… | 267 | 7 | 1 | 2 |
| bd480e62… | 250 | 12 | 3 | 8 |
| 2c073975… | 330 | 12 | 1 | 5 |
| 29118709… | 219 | 12 | 0 | 6 |
| a0f2e87a… | 233 | 10 | 2 | 8 |
| **TOTAL** | | **112** | **10 (8.9%)** | **56 (50.0%)** |

Anchors recover an early identifier about **five times** as often as the prose summary alone on
transcripts nobody constructed for them. The arm asserts only `ON >= OFF` — it is a measurement,
not a threshold — and it SKIPS with a reason on a machine with no transcript store, rather than
passing vacuously.

**Cost.** The block cost 809 characters in each file and displaced **0** prose bullets on the
fixture (both files stay under the 6000-char budget). On a second fixture padded until the daily log
genuinely exceeds the budget it displaces **2** bullets from the daily log and **0** from
session-notes, and the block itself survives — which is the priority decision working. It can never
displace the pinned manual region (asserted in `precompact-baseline-anchors.test.mjs`). No budget
change is proposed.

**The failure mode, and its structural mitigation.** The regexes silently match nothing after a
path convention changes, and the index still looks fine because it is merely short. So the fixture
plants one identifier per category and the test FAILS when any category yields zero — regex rot is
a red suite, not a quietly emptier memory file. The natural arm is the second net: its recall would
fall toward the OFF arm's if the regexes stopped matching real paths.

# Archiving persona-log records

`memory-archive.mjs` moves dead records out of a persona log (`design-log`, `art-log`, `growth-log`)
into a committed, append-only `archive/<log>.archive.md` beside it. The archive is never a replay
source; it is kept for audit, and its ids still satisfy a `supersedes` lint.

- **Reasons:** `expired` (`expires` reached), `superseded` (`status=superseded` or named by any
  record's `supersedes`), `duplicate` (an older live copy of a newer live body).
- **Refusals:** a record an ordinal id (`<log>#ordN`) follows — removing it would renumber that id;
  the numbered log's highest entry — the next `/learn` entry would reuse its number; a superseder
  whose target stays — the target would replay again. A log failing its record lint moves nothing.
- **Flow:** dry run `--agent <a>` prints `base <sha12>` and both diffs, writes nothing →
  `--apply --base <sha12> --by <owner|user|director>` re-reads under the memory lock, refuses a log
  that moved since, appends to the archive first, then rewrites the log.
- **Concurrency:** archival and `/learn` approve/rollback rewrite a persona log under
  `withLock(…, { exclusive: true })` (a held lock is never bypassed: UNVERIFIABLE, retry), and
  re-read the log right before replacing it (`lib/persona-log-write.mjs`: a changed log, or a write
  that did not land, is a retriable conflict). A stale lock is broken when old AND its owner pid is
  provably dead on this host, or — whatever the pid — past a 10-minute hard ceiling. `approve`
  re-checks its preview inside the lock. Other memory writes keep the "always lands" lock.
- **Residual risk:** strict exclusivity is not achievable portably without native locks — between
  a lock-token check and its unlink another writer can slip in. The re-read is not an atomic
  compare-and-swap, so a lost write is possible, but only if the lock already failed (a
  double-owner micro-race) AND one writer's re-read-to-rename window overlaps the other's whole
  cycle. It is detected after every `approve` and restored by
  `lesson-propose.mjs reconcile [--dry-run]` (approved candidates are the journal; archived entries
  count as present).
- **Wedged lock:** `memory-archive.mjs --break-lock <log-or-lock-path>` removes it and prints its
  pid/host/age. Shared or network filesystems are unsupported (hostname is not a reliable identity).
- **Lint** also refuses a duplicate record id and a calendar-impossible `expires` (`2026-02-30`).
- **Replay-neutral by construction (tested):** only records replay already drops ever move.
- `/learn` writes the metadata: `add … [--expires YYYY-MM-DD] [--supersedes <id>] [--aliases a,b]`.

# Claude Code auto-memory — warning, audit, opt-in compaction

Claude Code loads the first 200 lines or ~25KB of its auto-memory `MEMORY.md`; entries past that
never load, silently. The harness measures it in **UTF-8 bytes and lines** (limits in
`.playdreams/config.json` → `memory.autoMemory`: `maxBytes` 25000 — calibrated, not documented —
`maxLines` 200, `warnAt` 0.8, `maxLineBytes` 120).

**Rule: auto-memory index — one line per entry, ≤ 120 bytes; fold related facts into one entry and
topic file.** 200 lines at 120 bytes stay under 24,000 bytes whatever the script or newline style.

- **Banner.** One `[auto-memory] <state> …` line at `warnAt`, or below it when an entry is a
  duplicate, names the same target twice, or points at a missing/linked file. It names the store by
  state, never by path. States: `confirmed` (`PLAYDREAMS_AUTO_MEMORY_DIR` set — env or the `env`
  block of `.claude/settings.local.json`), `candidate (settings)`, `candidate (derived)`,
  `unverifiable`, `disabled` (silent). `unverifiable` is silent unless
  `PLAYDREAMS_AUTO_MEMORY_DIR` is set but unusable (missing, not absolute, not a directory, not a
  string) — then one path-free line names the fix. Over the SessionStart ceiling the status lines
  are withheld before any memory section (one pointer line replaces them when it fits).
- **Where is it?** `node .playdreams/scripts/auto-memory.mjs --where` prints the path, terminal only.
  Check it, then set `PLAYDREAMS_AUTO_MEMORY_DIR` to confirm it.
- **Audit (read-only, always safe).** `node .playdreams/scripts/auto-memory.mjs --audit [--archive
  a.md,b.md]` runs on any resolved state and writes nothing: sizes, headroom, parse coverage (share
  of index bytes in parsed lines, blanks or a leading heading), the checks, every line with its
  bytes and class, the largest lines, the plan an apply would perform, and its `--base` digest.
- **Minimal compaction (opt-in, never automatic).** `auto-memory.mjs --apply --base <digest>
  [--archive a.md,b.md]` removes byte-exact duplicate index lines (first kept) and moves the named
  whole lines, verbatim, into a keyed generated block in `archive.md`, adding one fixed pointer line
  to the index. Refused unless the directory is `confirmed`, parse coverage is 100%, nothing is a
  symlink/junction or resolves outside the directory, the archive block is unedited, and nothing
  changed since the audit. **Run it with no active Claude Code session on that store.** Backups go to
  `<memory dir>/.harness-backups/<base>/` with a manifest (`--backup-dir` overrides); the newest 5
  are kept and older ones go only with `--prune-backups` (confirmed directory only, like `--apply`).
  A backup root carries a `.harness-backup-root` marker; prune deletes only folders whose manifest
  validates under a marked root, never through a link, and reports every folder it could not remove.
  A backup is reused only when its manifest is exactly this backup; an unreadable source aborts it.
  A crash leaves `.harness-apply-journal.json`;
  the next run names the backup to restore from and re-applies nothing. No selection is automatic —
  no age, no frontmatter, no semantic judgement — and line shortening is deferred.
