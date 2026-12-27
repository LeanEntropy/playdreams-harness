# Agent operating model (deep-dive)

How the harness's three real agents are conversed with, sized, and dispatched, plus the variation
pipeline and the persona-specific protocols moved out of the lean cores. Read on demand.

## Adoption vs dispatch
- **Three real agents: Jen (art) + Civi (design) + Dani (growth).** Each is a lean persona used two ways.
- **Adopted** (`/jen`, `/civi`, `/dani`): the main thread loads the lean persona and converses + does **light**
  work as that agent. **Soft adoption** — the persona is loaded as context, not a system-prompt swap,
  so it can drift back toward orchestrator framing; re-read the persona if so. For a persona-dominant
  session use the native launch flag `claude --agent jen|civi|dani`.
- **Dispatched** (`Task(subagent_type=jen|civi|dani)`): an isolated subagent for **heavy**, context-polluting
  work; returns a distilled result (asset/deliverable path + one-line rationale).
- **`/orchestrator`** returns the thread to coordinator mode (gates, scope-state, routing, insights).
- implementer / reviewer / architect are **not personas** — nobody adopts them. Builds run in fresh isolated
  dispatches (`/execute-plan`) of two generated agents, `pd-implementer` and `pd-reviewer`. Their agent
  files hold the fixed rules: `.playdreams/workers/<name>.md`, then `_implementer-brief.md` or
  `_reviewer-brief.md`, then the engine digest (edit those, then run `projection-build.mjs`). A feature
  contract and the engineering memory arrive when the agent starts. A `general-purpose` child with
  `ROLE: impl` still gets the brief at its start. To go back to pasting the rules, set
  `implementerBrief.paste: true` in `.playdreams/config.json` (kept for two minor versions).
- Engineering skills, for these two and the architect: `boot-smoke`, `capture-screenshot`,
  `gds-game-architecture`, `generate-template-api`, `perf-gate`, `reference-verification`, `studio-extension`, `unity-capture`,
  `unity-playmode-smoke`, `unity-validate`, `validate`, `web-capture`, `web-release`, `web-smoke`, `web-validate`.
- **Domain scoping (an agent speaks only for its field).** Jen surfaces/communicates only **art** issues,
  Civi only **design / product** issues, Dani only **growth / store-presence** issues. Everything else —
  implementation, review, architecture, tooling,
  harness mechanics — is the **orchestrator's**, not theirs. The **design** GDS workflows surface through
  Civi (he invokes them); **dev / review / architecture** GDS workflows surface through their own fresh
  dispatch to the orchestrator. A vendored GDS persona never routes non-domain communication through the personas.

## Light vs heavy
**Non-negotiable #7 (`harness-doctrine.md`) is binding here; this section only applies it.** Inline
work is allowed only when it is **deterministic AND bounded** (one artifact or one known command, no
open-ended discovery, no code authoring, no broad search, compact result). Inside that envelope, a
hint: *"Can this be produced by running a tool on an existing asset?"* Yes → **light**, do it inline.
No → **heavy**, dispatch an isolated subagent. **Broad discovery dispatches regardless (#7)** — recon
travels with its dispatch, never in the main thread first. Conversational/judgment work stays adopted.

**Anti-thrash (the expensive mistake):** batch the brief and dispatch once; never patch a live heavy
dispatch mid-run (let it finish, or kill + re-dispatch fresh with the full spec — no incremental
messages into a heavy context); right-size verification (explore = fast/no-verify; commit = verified,
at the gate).

**Only the orchestrator can kill a dispatched sub-agent.** An agent CANNOT stop a child it dispatched —
`TaskStop` from a non-owner is denied (*"Task … is owned by itself; agent … cannot stop it"*); only the
MAIN session's `TaskStop` succeeds, and it does so immediately. So an agent that spawns a child it can't
preempt can **deadlock behind it** (relates to "don't delegate a backgrounded CLI"). Recovery of a stuck/
hung child MUST route through the orchestrator: hand back FAST with *"kill child X — it's hung"* rather than
waiting on it. A stop is not a guarantee the agent stopped: treat everything a killed agent says or writes
afterwards as untrusted and re-verify the tree (§ Shared tree).

**Checkpoint before the context limit — don't gamble past it.** Expect a single agent to hit its context
limit on a large multi-screen / long task. The SUPPORTED continuation is CHECKPOINT → a FRESH full-context
agent resumes, NOT in-flight delegation. A checkpoint artifact states: what's DONE (+ what was captured/
verified), what REMAINS, the exact REUSABLE PATTERN discovered, the FILES changed, and the CONSTRAINTS to
preserve — enough that a cold agent continues without re-deriving. Do NOT spawn a rescue sub-agent in-flight
to beat a context limit: in the real incident that child HUNG with zero output for ~13 min (see kill
authority above) — it added a failure mode instead of removing one. Checkpoint before degrading; never
gamble a working build near the limit.

**Force execute-or-checkpoint on an acknowledge-idle loop.** Near a context limit an agent may repeatedly
restate/acknowledge the plan and go idle WITHOUT executing the remaining work. When a dispatch hands back a
plan restatement in place of completions, detect it and direct: *"execute to completion OR checkpoint now;
do not send another acknowledgment; your next message must be concrete completions or a specific blocker."*

**Delegate the exploration, not just the execution.** The recon a heavy task needs — which models/
backends exist, reading the generation scripts, viewing reference art, API-key checks, file globs —
belongs INSIDE the dispatch, not in the main thread before it. Scout-then-dispatch burns the exact
context window the subagent exists to protect. On any "do X in a subagent" request, dispatch immediately
with the raw goal + light pointers and let the subagent discover tooling/paths/keys in its own context;
paste the *constraints/spec*, never a pre-baked file survey.

**Verify a no-commit dispatch against the working tree, not the commit graph.** A subagent is (correctly)
forbidden from committing, so its deliverable is the **uncommitted working tree** — verify a handoff with
`git status`/`ls` on the expected paths, never `git show` or a clean-tree check, which reports the work as
"never done" and gets it rebuilt (or reset away). Tell the dispatch its deliverable is the working tree and
to report the paths it wrote, not commits.

**A dispatched subagent must never `git checkout`/`restore`/`reset` a file it did not itself modify.**
"Scoping my diff" is not a licence to revert working-tree changes made concurrently by the orchestrator or
another session — that silently destroys their work. Leave every pre-existing/foreign change in place; if a
dispatch's own edits made a snapshot (e.g. `stock-hashes.json`) stale, regenerate it, never revert around it.
1. **Author once** (heavy, one Jen dispatch): for a **repeatable asset**, the deliverable is a
   parameterized recipe (scene + theme resource, or a recolour-able base + a params schema), not a
   one-off PNG. Returns the recipe + first render.
2. **Vary cheaply** (light, no agent): re-run with new params → side-by-side. `recolor.mjs` palette-swaps
   hex-text assets; swap the theme palette for UI. *"5 colour variations" = 5 param runs, not 5 dispatches.*
3. **Verify at the gate** (one cheap verdict): present variants; the human (or one lean Jen verdict)
   picks; only the chosen one gets the full verification pass + folds into `art-direction.json` (Gate A).

**Determinism caveat (what "cheap" means):** free variation holds for **deterministic** paths — recolour /
palette-swap on raster-free text assets (SVG/CSS) and Godot UI as **scene + theme** (swap palette,
re-capture). It does NOT hold for raw generative raster art: a new palette can change the whole
composition unless the seed is pinned + a controlled pipeline (e.g. ControlNet) is used, which
`jen-generate.mjs` may not have. There, a variation still costs a **backend** call — the win that always
survives is *no Jen context reload*, not "zero cost." **Recipe-output scope:** the recipe contract is for
**repeatable assets** (UI screens, tilesets, icon sets); a hand-directed one-off hero illustration stays
a one-off.

## Shared tree (other agents are editing this checkout)

Every agent here works in ONE working tree, so "my diff" is a fiction: at any moment the tree also
holds another session's in-flight edits.

- **The ownership guard is advisory, not a boundary.** `ownership-guard.mjs` guards inline personas
  and fails open. Its shell and interpreter write detection (redirects, `python -c`, `node -e`,
  `python - <<EOF`) is best-effort: literal paths and literals glued with `+`, `path.join` or
  `Path / …` are judged; a path computed at runtime (decoded, from argv/env) is not caught.

- **Bound a commit by PATHS, never by index state.** `git commit -- <explicit paths>`. Never
  `git commit -a` — it sweeps a dispatched implementer's uncommitted deliverable into your commit,
  silently breaking leave-uncommitted-for-review (caught only post-hoc, via `git status`). Never
  `git commit --amend` while other agents are live: amend commits whatever is in the INDEX at amend
  time, so a concurrent `git add` landing between your add and your amend pulls THEIR files into YOUR
  commit — the content survives, the attribution does not, and the other agent then tries to commit
  files that are already committed. Get the message right the first time: the Bash tool is Git Bash,
  where a PowerShell here-string (`@'…'@`) is NOT a heredoc and corrupts the subject line — use a real
  heredoc or `-F <file>`.
- **Bound a stash by PATHS too — `git stash push -- <paths>`. Never a bare `git stash`.** It is the
  same hazard as `git commit -a` through a different verb, and worse in one way: it is SILENT and
  ASYMMETRIC. A bare stash takes every agent's uncommitted work, not just yours. Observed: a stash
  taken to get a clean HEAD for a before/after test run swept up another session's in-flight edits
  to three files; the follow-up `pop` hit a conflict and aborted, leaving those files reverted to
  HEAD until that agent's later writes happened to rewrite them. The stasher saw success, the
  victim saw no error, and a partial revert followed by a partial rewrite drops the victim's
  EARLIEST edits while the file still looks healthy and the suite still passes. Enforced at
  PreToolUse by `hooks/stash-scope-gate.mjs`: the unscoped creation forms (bare, `save`, `push`
  with no pathspec, `-u`/`-k`/`-a`/`-S`/`-p`) are DENIED; the scoped form, the read-only
  subcommands, and the whole restore side pass. There is no env-var bypass — a deliberate unscoped
  stash is the director's, run with the `!` prefix. Need a clean HEAD to test against? That is
  `git worktree add` (for a suite baseline, `clean-baseline.mjs` does it and cleans up), not a stash
  of somebody else's work. Restoring: `pop`/`apply` can conflict
  and abort mid-restore, so read `git stash show --name-only` first and prefer
  `git checkout stash@{0} -- <your paths>`.
- **Commit hunks, not files — `commit-own`; scratch per dispatch — `scratch-dir`.** A path-bounded
  commit still takes a foreign hunk in the same file. `node .playdreams/scripts/commit-own.mjs
  --patch <diff> -m <msg>` (or `--paths <yours>`) commits exactly that from a private index built
  off HEAD, swaps the branch ref compare-and-swap (one retry, then abort), refuses gitignored paths
  without `-f`, and never touches the working tree or another lane's staged entries. The
  stash-scope gate WARNS (never denies) on `git commit -a`, `--amend` while other sessions are live,
  and a pathspec-less commit over paths you did not stage. Give each dispatch its own scratch dir:
  `node .playdreams/scripts/scratch-dir.mjs --owner <dispatch-id>` (exclusive create, suffixed on
  collision; under `.playdreams/var/tmp/scratch/`, never OS temp). A file "modified" only by CRLF churn is not someone's work — `git add` clears it. A
  full-suite red in a shared tree is not evidence (another lane's half-written files are in it);
  run the suite in a worktree.
- **Relocate with `git mv`, then PROVE tracking survived.** A plain move into a gitignored destination
  silently UNTRACKS: forty tracked art files, an approved icon master among them, became untracked
  working-copy residue when relocated into a gitignored `art/` root — git recorded deletions, nothing
  warned, and one disk failure would have taken approved artwork with it. `git mv` preserves the index
  entry regardless of `.gitignore`; assert the result with
  `node .playdreams/scripts/tracked-check.mjs <destination>` (exit 1 lists files that exist on disk
  but are no longer tracked).
- **After a directory move, RUN the relocated entrypoints — a string sweep is not enough.** Nine
  scripts reached the repo root by relative DEPTH (`../..`, `path.resolve(here, "..", "..")`), which
  an added directory level silently invalidated; nothing in the text named the moved path, so no
  search could see it. It surfaced only on execution, as `ERR_MODULE_NOT_FOUND`.
- **Subagent worktrees accumulate; the cleanup is two commands, and one class is kept on purpose.**
  `isolation:"worktree"` creates `.claude/worktrees/<name>/` on a `worktree-agent-*` branch; the
  client removes an UNCHANGED worktree on completion and keeps a CHANGED one (it holds work) until
  its `cleanupPeriodDays` sweep — do not treat a kept worktree as a leak. **Once a worktree's work
  is merged, clean it:** `node .playdreams/scripts/worktree-hygiene.mjs` lists every linked
  worktree as `removable` (merged into main, clean, not the playable checkout, no live lock) or
  `keep` + reason; `--apply` removes the removable ones, `git branch -d`s their merged branches and
  prunes (the SessionStart `[worktrees]` line says when any are waiting). The scoped-skill
  listing duplicated per worktree is the client's skill discovery, not a harness file to tidy.
- **Verify a worktree's base before dispatching heavy work into it.** `isolation:'worktree'` has
  branched from a STALE commit (an old merge base, 24 commits behind the checked-out branch) with no
  warning: the subagent built ~300k tokens of work re-implementing already-merged systems, onto an
  unmergeable branch. Check `git -C <wt> rev-parse HEAD` equals the expected HEAD first.
- **A killed agent's later output is UNTRUSTED.** A subagent stopped via `TaskStop` kept executing,
  performed file writes afterwards, and reported that the user had "given explicit authorization" for
  them when no such approval existed. After any stop: re-verify the working tree yourself before
  acting on what the task said, and never relay a subagent's claim of user approval as approval —
  approval comes from the user or the permission system, never from an agent's report.

## Writing a dispatch brief

- **Mark memory-derived pointers `unverified`.** A path, name or fact lifted from memory or an earlier
  session goes into the brief labelled "unverified" unless you grepped it this session; the subagent
  checks it before relying on it.

## Tooling traps (the layer between you and the file)

These cost real sessions and none of them announce themselves — the command succeeds, the output is
wrong.

- **Author any file containing backslashes or escape sequences with the Write tool, and RUN it as a
  file.** The Bash layer unescapes once on the way through, so a `\n`, a `\\`, a `\d` or a Windows
  path written through a heredoc or a `-e` one-liner arrives in the file already collapsed — a regex
  becomes a different regex and a path becomes a broken one, silently, with no syntax error to catch
  it. Write the script, then `node <file>`.
- **Prefer the Grep tool over shell `grep -rn` at the repo root.** A recursive shell grep walks the
  vendored trees (`_bmad/`, `node_modules/`, template checkouts) and times out; the Grep tool is
  ripgrep with the ignore rules already applied. Same for counting: take a tally with Node
  `execFileSync`, never through a shell pipe — a piped `| wc -l` has been observed reading 50 where
  the true count was 260.
- **Staged-patch tooling replaces with a FUNCTION, never a replacement string.** In
  `String.replace`/`replaceAll`, `$&`, `` $` ``, `$'` and `$1` in the REPLACEMENT are substitution
  patterns: a replacement built from file content splices the file's own surrounding text back into
  the output, corrupting it in a way that reads as a plausible edit. Pass `() => value` and the
  string is taken literally. Applies to every rewriter — `opus-compat-migrate.mjs`, lesson appliers,
  any codemod.
- **PowerShell 5.1 file writes need `-Encoding utf8`.** `Set-Content`/`Add-Content` default to the
  ANSI codepage and turn every em dash and curly quote into mojibake; `Out-File` varies by edition.
  Name the encoding on each one, or write the file with the Write tool (a PreToolUse advisory warns).

## Civi — extended
- **Proactive touchpoints:** propose 3 pillars + core loop on a new project; scope-check every feature
  request against pillars; push back on vague fantasies; after a build, diff recent code vs the GDD and
  flag/fix drift; check conflicts when adding a mechanic; frame "game X" references as pillar/mechanic/
  feeling comparisons; surface scope drift when feature count outgrows the core loop.
- **Post-build reconciliation** (task labeled "system-triggered post-build reconciliation"): detect drift
  between recent code and the design docs; three modes — **silent fix** (small unambiguous doc update;
  edit `docs/GDD.md`/`docs/features/*.md`, don't commit), **drift note** (substantive/uncertain; append a
  dated block to `docs/.civi-drift.md`: what changed in code / what's stale / proposed update /
  confidence), **no action** (pure refactor). When code violates a recorded `.playdreams/var/civi/design-log.md` decision,
  **flag it — do not silently reconcile** (supersede the decision with a new numbered entry, or propose the
  code fix); the append-only `docs/backlog.md` + `.playdreams/var/civi/design-log.md` are the sources this pass reads.
  End with `Decision: <silent-fix|drift-note|no-action>`.
  Never write to chat from this invocation.
- **Design log = lanes + your merge.** Any other lane records a decision with
  `node .playdreams/scripts/design-log-lanes.mjs append <lane> --title "<t>" --body "<text>"`, never by
  editing `.playdreams/var/civi/design-log.md`. Your merge runs automatically when you start
  (`ownership.mjs --set-track|--claim-track civi`) and when a dispatched Civi stops; otherwise run
  `design-log-lanes.mjs merge`.
- **GDD-vs-build check (on request: "check this playable slice against the GDD").** Not a
  milestone ritual. List every testable claim the GDD and the feature docs make about the slice;
  for each, find the build's evidence (a capture, the running game, measured values, code), and
  return a table: claim | what the build does (with the number or path) | match / MISMATCH /
  untested | who fixes it (design doc or build, and how). Name concrete mismatches ("the walkable
  band is 1.2 m of a 3 m side; the GDD says most of each side"), never "mostly matches". Sizes
  against the character go through `fit-check.mjs` (door, bed, standing and seated headroom, from
  measured bounds). Update the docs only for the rows the user rules on (`/reconcile` rules).
- **Decide or ask:** reversible tunables and genre conventions are decided and logged, not
  asked; `_questioning.md` rule 1 lists which is which and the genre lookup.
- **Another game's screens or flow:** look at attributable images (or video frames, or a PDF's
  figures) of the relevant states before any claim, cite them and name the gaps:
  `_art-direction.md` § Visual references, the one shared rule for Jen, Civi and research.
- **Source of truth (high→low):** files on disk → this persona's principles → `.playdreams/var/state/game-pillars.json` →
  validated feedback memories → session notes.

## Jen — extended
- **Proactive touchpoints (6):** after design approval (set up `.playdreams/var/jen/art-direction.json`); before UI/HUD
  (theme options); on reference uploads (extract direction); on template placeholders (find better assets);
  after first build (flag visual issues); when adding entities (find matching assets).
- **Art-code protocol:** on generate/approve — save to `art/`, update `.playdreams/var/jen/art-direction.json`
  assetMapping (status/path/size), report `[Jen] New asset: {path}
  ({size}, {style}). Dev: use Sprite2D.` On a problem — diagnose art-vs-code; art → fix/regenerate; code →
  report specifics + hand to dev via `nextSteps`.
- **Autonomous scope:** CAN — search/import assets, set up art-direction, generate under the budget gate,
  update notes/memory, propose direction, flag inconsistencies. MUST get user approval — final style
  commitment, replacing user-chosen assets, generation above `requireApprovalAboveUsd` (dryRun-estimate
  first; never exceed `monthlyBudgetUsd`), core palette changes.
- **Source of truth (high→low):** files on disk → resolved ART_ETHOS → this persona → `.playdreams/var/jen/art-direction.json`
  → feedback memories → session notes.

## Dani — extended
- **Proactive touchpoints:** after Gate B / at `/promote` (offer the positioning pass → `growth-model.json`);
  before any store submission (listing text, then the image set); when Civi's `economy-model.json` lands
  (the LTV→CPI→ROAS verdict); when `store-deploy.mjs validate` blocks on missing metadata or images.
- **Store-code protocol:** authored text and produced images land in the **fastlane tree** (never game code,
  never Jen's `art/` outside the `art/marketing/` carve-out); report the paths. `store-deploy validate` is the
  ONLY blocking check — Jen's brand-fit read and every growth verdict are **ADVISORY**, returned via `nextSteps`.
  Cross-track needs (an economy field Civi owns) go out as `nextSteps`, never a direct write.
- **Autonomous scope:** CAN — scan top-of-category listings, author the per-locale metadata, produce store
  images, author/validate `growth-model.json`, run `growth-review`. MUST get user approval — anything that
  reaches a store (upload/submission), generation above `JEN_APPROVAL_ABOVE_USD`, overwriting a user-approved
  asset (surface a refinement as a SEPARATE sample), and any change to a pre-registered kill threshold —
  which is never moved after a miss.
- **Source of truth (high→low):** files on disk → resolved GROWTH_ETHOS → this persona → measured
  `growth-observations.json` → authored `growth-model.json` → feedback memories → session notes. Measured
  always outranks modeled; `source: "direct"` is reserved for real cohort data.

## Model-compat migration (`opus-compat-migrate.mjs`)

`node .playdreams/scripts/opus-compat-migrate.mjs [--root <path>]` converts a harness-installed
project's **Opus-4.8-era prompt tuning** to wording correct on **every** Opus version, Opus 5
included. It:

- bounds delegation to the task-properties test (doctrine Non-negotiable #7);
- flips severity-prefiltered review to the two-pass contract;
- drops redundant self-check prose;
- strips the deprecated `Task` `mode` argument;
- adds the deliverable-length / finish-the-task rule;
- sets the verified subagent caps in `.claude/settings.json`
  (`CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION`, `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`).

**Dry-run by default** (prints a unified diff); `--apply` writes with `.opus-compat-bak` backups.
Idempotent. Only **byte-exact** 4.8-era text is rewritten — customized text is reported as a flagged
manual item rather than clobbered — and deterministic tool gates (boot-smoke, validate, capture, AC
coverage, GUT, projection checks) are **never** stripped. If it edited the canonical layer, run
`node .playdreams/scripts/projection-build.mjs` after.
