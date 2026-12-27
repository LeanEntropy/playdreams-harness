# Companion — the visual human↔AI communication site

`.playdreams/var/companion/` is a shared, git-tracked static site where Jen (art) and Civi (design) communicate
visually with the user: art iterations, before/after, galleries, diagrams, flowcharts, decision rounds —
all kept as browsable history. It's **bi-directional**: the user responds *through* the page
(approve / request-changes / comment), which lands in `replies.events` for the agent to read.

It is a communication surface + audit trail, **not** the source of truth (canonical stays
`.playdreams/var/jen/art-direction.json`, `docs/GDD.md`, `.playdreams/var/state/game-pillars.json`).

## Layout

```
.playdreams/var/companion/
  index.html              generated — one evolving index, newest first
  <slug>.html             generated page (from pages/<slug>.page.json)
  round-<N>.html          generated decision-round detail
  assets/companion.{css,js}   the one owned stylesheet + client (copied on build)
  pages/<slug>.page.json  authored page SOURCE  (tracked)
  diagrams/<name>.svg     pre-rendered diagrams/flowcharts (tracked)
  decisions.events        decision rounds, agent-tagged (tracked)
  replies.events          human→AI write-back, server-written (tracked)
  archive.json            {entryId: archivedAt} — which entries are archived (tracked)
```

Generated `*.html` + `assets/` are gitignored (reproducible); the `.page.json`, `.events`, and
`diagrams/` **sources** are committed — that's the history. Shared space, partitioned by filename:
Jen owns `art-*`, Civi owns `design-*`. The build owns the generated HTML.

## Review sessions — the PRIMARY surface (v2)

Don't "write a page" — **open a session to answer ONE question.** Write
`.playdreams/var/companion/sessions/<id>.session.json`, then build. Modes: `visual-choice` (2 options default, 3
max; each gets a big image + Choose button + pinnable comments), `revision-review` (previous vs current
compare), `design-question` / `playtest` (question blocks; playtest adds `play`), `reference` (plain
block page — the old model, for info only).

**A decision page is a SLIDE, not an essay.** A human should glance and decide:
- **`title` = a few words** ("Pick a Tile Back", "Combat HUD") — never a sentence, never a paragraph.
  The renderer caps a long title to a short head and spills the rest into the body, but write it short.
- **`question` = ONE short prompt** (the renderer keeps only the first sentence in the big heading and
  drops the rest below it). Put the *why / detail* in `context` bullets or a `prose`/`document` block —
  not in the question.
- **For "which one?" use a real options layout** — `visual-choice` (A/B/C images side-by-side with
  Choose buttons) or a `compare` block with `choose:true` — so the options are visually distinct and
  labelled. Don't describe A vs B in prose under `reference` mode; the human can't compare prose.
- **Don't hide decision content behind muted styling.** `context` bullets and the question detail render
  at FULL contrast on purpose. If the reviewer must read it, say it plainly here; if they don't need it,
  cut it. (Only genuine asides — `rationale`, `recommendation` — collapse.)

```json
{ "id": "combat-hud-7", "mode": "visual-choice", "agent": "jen", "date": "2026-06-11",
  "title": "Combat HUD", "question": "Which direction gives better combat readability?",
  "options": [
    { "id": "a", "label": "Framed HUD", "image": "art/reviews/hud-a.webp", "sourceType": "generated-concept",
      "context": "art/reviews/hud-a-in-screen.png", "contextLabel": "Combat screen", "prompt": "framed combat HUD, brass corners, …" },
    { "id": "b", "label": "Integrated HUD", "image": "art/reviews/hud-b.webp", "sourceType": "generated-concept" } ],
  "rationale": "…(collapsed)…", "recommendation": "…(collapsed until they choose)…" }
```

Rules: `sourceType` is required on every game-screen image (`godot-capture | generated-concept | mockup
| paintover | reference | production-asset`) — a concept must never pass as an implemented screen; one
question per session (≤140 chars; build warns); humans can pin comments to image coordinates (replies
gain `anchor:{x,y}`). Replies with `ref:"ask"` are QUESTIONS to you — answer with
`node .playdreams/scripts/decision-companion.mjs answer --agent jen --scope session:<id> --message "…"`;
when you've acted on feedback, ack it:
`… ack --agent jen --scope session:<id> --applied-in "session combat-hud-8" --message "Raised health-bar contrast"`
— the page shows "✓ applied" and the inbox moves it to Done. The index is a review inbox: **Needs your
attention / Agent working / Done**.

**Channel telemetry.** Site replies (`replies.events`) are measured for free at report time (used a
response widget vs free-text comment). When a round is instead answered in the **regular prompt** (bypassing
the site), log it so the channel mix is complete: `node .playdreams/scripts/telemetry.mjs companion-resp
--channel prompt --scope <round/session>`. The `--companion` report then shows how often the interactive
options are actually used (see `_telemetry.md`).

**Per-candidate fields (sessions AND decision rounds):** `context` — a screenshot of the target screen
(gameplay/menu) with this candidate placed, so the user sees how it'll look in-game (+ optional
`contextLabel`); `prompt` — the generation prompt (renders in its OWN foldable container under the asset);
`generatedAt` — ISO time the asset was produced (shown as "generated YYYY-MM-DD HH:MM"; rounds fall back to
the event `ts`). The user's sent comments render under each asset in their own tinted container, each with
its date+time; long comments fold to the first 300 chars. New pages/rounds/sessions appear FIRST (newest)
in Home's entries browser. There is no left sidebar on any page: every Companion page (and every
Art Studio page) has ONE header row with the studio nav — Home · Gallery · Images · Sprites · the Settings gear, from
`scripts/studio-nav.mjs` — and Home's content holds the entries browser (filter, Workspace links,
entries by author).

```js
import('./.playdreams/scripts/companion-page.mjs').then(m => m.writePage({
  slug: 'art-mood-v2', title: 'Mood exploration v2', author: 'jen',
  summary: 'Why we went warmer', status: 'review',   // review|approved|changes|info
  blocks: [ /* see below */ ],
}))
```

### Block vocabulary (the whole set)

- `{ type:'prose', md:'**Why warmer:** round 1 read cold…' }` — Markdown (headings, bold/italic, code, links, ordered/unordered lists, **tables**, blockquotes, rules, inline images). Theme-colored (inherits the page palette).
- `{ type:'document', md:'<full markdown>' }` (alias `doc`) — a whole **design document** on a forced HIGH-CONTRAST paper surface (dark ink on white, its own colors for tables/code/quotes) — **readable regardless of the Companion theme**. Same markdown as prose + GFM pipe tables (`| H |`/`|:-:|` alignment), inline images/gifs, and a leading YAML `---` frontmatter block is stripped. Use this for GDDs/specs; use `prose` for short in-theme notes.
- `{ type:'art-version', img:'art/v2.png', version:2, current:true, caption:'…', history:[{img:'art/v1.png',version:1,note:'clinical'}] }` — one image with a version badge + collapsible earlier versions.
- `{ type:'compare', mode:'slider'|'side-by-side', a:'art/v1.png', b:'art/v2.png', labelA:'v1', labelB:'v2', choose:true, caption:'…' }` — slider for same-shot tweaks, side-by-side for alternatives. For a **pick-one** decision add `choose:true`: it renders per-side *Choose v1 / Choose v2 / neither* buttons that record WHICH side won (`verdict` = `choose:<label>`). A plain compare gives one ambiguous approve/reject — for any "which do you prefer?" use `choose:true` (or a decision round), never a bare compare.
- `{ type:'gallery', cols:3, items:[{img:'art/a.png',caption:'A'}, …] }` — exploration grid.
- `{ type:'media', src:'art/loop.mp4', poster:'art/p.png', loop:true, caption:'…' }` — video; gif/animated-svg just use an `img` ref.
- `{ type:'diagram', svg:'.playdreams/var/companion/diagrams/loop.svg', caption:'core loop' }` — **pre-render flowcharts to SVG** (offline-first). `img` also works; raw `mermaid:'…'` text degrades to a code block (no 2.9 MB client lib shipped).
- `{ type:'play', src:'export/web/index.html', caption:'try the new jump', width:960, height:540 }` — the game itself, embedded (Godot web export, project-relative). Only runs when served (`companion-serve.mjs` sends the COOP/COEP headers Godot needs); as a plain file it shows an offline hint.
- `{ type:'question', id:'jump-feel', q:'Which jump feels best?', kind:'choice'|'scale'|'text', options:['A','B'], max:5 }` — structured micro-survey; the answer posts through the normal reply channel (`verdict` = the pick, `comment` = typed text, `ref` = the question `id`).
- `{ type:'decision-table', id:'polish', options:['Yes','No'], default:'Yes', rows:[{ id:'r1', proposal:'…', default?, feature?, changesClauses?:['B16.1'] }] }` — one proposal per row, each its own reply control (`ref` = `<id>/<row id>`). `default` pre-selects an option. A row with a non-empty `changesClauses` changes an agreed feature design: it prints `CHANGE TO <feature> DESIGN — not built` and is never pre-selected. Label only; the author states the clauses (`_feature-contracts.md`).

Asset refs are **project-relative** (`art/hero.png`). Every art-bearing item gets a review control
(approve / request-changes / comment) unless you set `review:false`.

## Playtest rounds (the first-playable milestone offer)

When the earliest playable exists (boot-smoke green): export for web, author ONE page — a `play` block
+ 2–3 `question` blocks (e.g. choice "which feels better", scale "how fun 1–5", text "what confused
you") + a short prose block on what changed — then build with `--notify` and log the milestone:
`node .playdreams/scripts/milestones.mjs log --phase first-playable [--note "…"]` (the one writer of
`.playdreams/var/tracking/milestones.jsonl`). **Keep working — this is an offer, never a gate**; pivot/kill belong as
choice options in a question, not as blockers. For text options in design rounds use
`payloadKind:'card'` with the option body (markdown) in `comment` — renders as a card, not a raw ref.

**Round discipline:** the prose block states the round's objective — the ONE thing this round should
teach — plus known issues to ignore (so noise doesn't read as feedback). Default questions when unsure:
overall impression (text) · "what moment stood out?" (text) · "would you play again — why?" (choice +
text). Read replies for five signals and note WHERE each happened: confusion (stalled), frustration
(repeated attempts), engagement ("one more try"), boredom (drop-off point), discovery ("oh!" moment).

**Web-lane prototypes** use the SAME `playtest` session mode (not a new mechanism), via
`node .playdreams/scripts/web-playtest-publish.mjs --prototype <id> --dir <abs-prototype-dir>
[--question "…"]... [--notify]`. Vite emits root-absolute asset refs (`src="/assets/x.js"`), which 404
once embedded anywhere but the build's own webroot — companion-serve.mjs serves the whole PROJECT ROOT,
not a prototype's `dist/`. The script copies `dist/` into
`.playdreams/var/web/companion-builds/<prototypeId>/` (gitignored, reproducible — same treatment as the
rest of `.playdreams/var/web/`), without its source maps, rewrites the copy's `src=`/`href=` to relative, then writes
`sessions/<prototypeId>-playtest.session.json` (`play.src` pointing at the copy) and rebuilds the site.
Defaults to a fresh build (drop `--no-build` to reuse an existing `dist/`); no COOP/COEP concerns —
Phaser/three need no cross-origin isolation, and the headers companion-serve always sends are harmless
same-origin. A map inside a script or page (`build.sourcemap: "inline"`) stops both this script and
`companion-publish.mjs`, with the file named. Publishing never deletes what is already in the bucket:
maps from older playtests must be deleted by the user (`docs/publishing.md`, "Web playtests").

## Decision rounds (best pick + 2 alternatives)

Append one event per option (default path `.playdreams/var/companion/decisions.events`):

```js
m.appendEvent({ agent:'jen', round:5, optionId:'B', payloadKind:'image',
                payloadRef:'art/b.png', verdict:'keep', comment:'this one',
                group:'Board tiles', context:'art/b-in-board.png', contextLabel:'Board',
                prompt:'isometric ruby tile, flat key', generatedAt:'2026-06-13T08:00:00Z' })
```

`verdict` is an open string (Jen: `keep|reject|modify`; Civi: `pick|reject|defer`; empty = undecided).
On a *modify → regenerate*, append a fresh event with `supersedes:'<oldId>'` — the old option renders
faded with a `→ newId` arrow; the chosen one is ringed. `group` folds rounds of the same
stage/process/asset under ONE browser entry (e.g. all "Board tiles" rounds). `context` / `contextLabel`,
`prompt`, `generatedAt` behave as in sessions (above); the human's replies render under each option.
All these fields are additive — omit them and old logs read unchanged.

## Art-asset plan — assets required in advance, by development stage

See what art the game will need *before* building it, broken by stage. **Civi owns the asset-requirements
plan; Jen owns producing the assets.** Why Civi: the *list of what's needed* flows from design (the GDD,
features, and screen-flow decide which assets each upcoming stage/feature/screen requires) — it mirrors the
replication asset-census split (Civi = functional requirement, Jen = visual production). So the plan is a
Civi `design-asset-plan` page (filename `design-*`, appears under **Civi** in the Home browser); Jen's candidate
rounds/sessions appear under **Jen**.

Author it as a `document` block page with one table section per stage; keep it forward-looking and update
status as Jen produces (`needed → in-production → approved`):

```
| Stage / feature | Asset | Category | Purpose | Status |
|---|---|---|---|---|
| S4 · board   | tile base | tile   | the cell every piece sits on (generated PNG, never code-drawn) | needed |
| S4 · board   | ruby gem  | sprite | match piece, 1 of 6 colors                                    | needed |
| S4 · shop    | coin icon | icon   | currency in the HUD + shop                                    | needed |
```

Tile/board bases are **generated transparent PNGs, never drawn in code**. The plan lets the user see (and
re-prioritize) the whole art backlog up front, and gives Jen a stage-ordered production queue.

## UI-template registry — `art-ui-templates` (Jen)

Same `document`-table pattern as the asset plan, for tracking Jen's popup/screen → engine-agnostic
template consolidation (the `ui-template-consolidate` skill). A Jen `art-*` page, published NON-BLOCKING
(no `--notify`, `status: "review"`) so it lands in "Needs your attention" without interrupting a build.
One row per screen, status lifecycle **candidate → drafted → approved → applied**:

```
| Screen | Proposed template | Shared elements | Source | Status |
|---|---|---|---|---|
| pause_screen | confirm-dialog | overlay, panel, title, 2-button row | code-built .gd | candidate |
| game_over    | results-panel  | overlay, panel, title, score, primary | .tscn         | drafted   |
```

Per-screen before/after approval rides a `revision-review` session (previous = pre-refactor capture,
current = post-regen capture) — that session is the gate for a row to flip to `applied`.

## Hybrid hosting — reads 24/7, replies queue when the PC is down

When `COMPANION_CLOUDFLARE_ENABLED=true`, the hosted `<game>-companion.<zone>` snapshot (zone = `COMPANION_CLOUDFLARE_BASE_DOMAIN`, no default)
(refreshed on every `companion-serve` build by `companion-publish.mjs`, into a private Cloudflare
R2 bucket) serves **reads** even with the PC fully off — the `companion-auth` Worker answers every
`GET`/`HEAD` straight from R2, no tunnel needed. **Writes** (`POST /api/reply` + the manage actions)
still forward through the tunnel to the local `companion-serve.mjs`, so they only succeed while the
PC is up. When a reply POST fails (PC down, or the tunnel/router isn't running), `companion.js`
queues it client-side (`localStorage`) and flushes automatically on the next page load or `online`
event — no reply is lost, it just lands once the machine is back. Manage actions (archive/unarchive/
delete) are never queued; they still show "failed — is the server running?" on a down PC. That is the
companion hybrid-hosting model — reads served from R2, writes forwarded through the tunnel (this section).

**Write guard.** `companion-serve.mjs` accepts a write only from a page it served itself: loopback
`Host` (`127.0.0.1`, `localhost`, `*.localhost`), `Origin` equal to that host (or, with no `Origin`,
`Sec-Fetch-Site: same-origin`), and the per-server-start token it injects into every served HTML page
(`X-Companion-Token`, sent by `companion.js`). Anything else gets 403 — so another web page open in the
browser cannot post to it, and a hosted R2 snapshot (no token, public host) is read-only. A reply that
fails this way stays in the client queue and lands after a reload from the local server.

**Read guard.** Reads need a loopback `Host` or, with Cloudflare on, this project's own public host;
anything else gets 403. Secret files answer 404 like a missing file: the names the secret guard protects
(`.playdreams/hooks/lib/secret-names.mjs`), the declared publisher file and `.git/`, whatever the
spelling or link. **Not covered yet:** hard links, a copy
under an unrelated name, and what a publish uploads. So never point a page at a secret, and never copy
one under another name.

## Agent core + Game Design — always-viewable canonical docs (generated)

The build also surfaces each agent's CANONICAL contract files + the game-design docs as **read-only,
always-current pages** (regenerated from source every build by `companion-core-docs.mjs`, so they never
go stale — no authoring needed):

- **AGENT CORE** — pinned to the top of their agent's browser group with a special-coloured "AGENT
  CORE" tag: **Jen** = Art Ethos (`art-ethos.md`, else canonical `personas/jen/ART_ETHOS.md`) +
  Art Direction (`art-direction.json`); **Civi** = Game Pillars (`game-pillars.json`) + Design Log
  (`design-log.md`). JSON renders pretty-printed; markdown as a high-contrast `document`.
- **GAME DESIGN** — its own Home-browser section + a home-page strip, with exactly two nav entries: **GDD**
  (`docs/GDD.md`) and **Features Docs** — a single INDEX page listing every `docs/features/*.md` with its
  FULL title (a feature's title is its own first `# H1`, far more recognizable than the filename). The
  individual feature pages are still generated, but reached THROUGH the index — they are never dumped into
  the Home browser one-by-one (a game has many features). Each feature page leads with its name (the `# H1`
  becomes the page heading; the duplicate is stripped from the body).

These are reference, not review items: they're excluded from the inbox feed / Recent and carry no
archive/delete controls. Each appears only when its source file exists.

## Managing entries + the home page (human, in the browser)

These are reviewer controls on the served site (they POST to the local server, which
mutates sources + rebuilds — so they need `companion-serve.mjs`, disabled on a file:// open):

- **Archive / Delete.** Every entry (page, round, session) has an **Archive** button (feed
  card + its detail page). Archiving moves it out of the inbox/feed/Recent and into its
  author's **Archived** sub-folder in the Home browser (internal `group` hierarchy preserved). An
  archived entry's detail page then offers **Unarchive** and **Delete** — delete is hard
  (removes the `.page.json` / `.session.json` or the round's `decisions.events` lines + the
  generated html; recoverable via git) and only available once archived (two-step gate; the
  server rejects a delete on a non-archived entry). State lives in `archive.json`.
- **Home page** shows, above the inbox: a centered **Latest Build** link and a **Recent Pages**
  strip (the 5 most recently generated/updated non-archived entries). Every entry carries a precise
  `updatedAt` stamp — pages on write, rounds = their latest event, sessions = file mtime — which
  drives newest-first ordering and shows on each detail page. Home's browser has a **Latest Build** link in its Workspace row.
  Latest Build opens `COMPANION_BUILD_URL` (env) or `/.export/web/index.html` served by
  `companion-serve.mjs` (which sets the COOP/COEP headers Godot web needs); muted when no build exists.
- **Index lifecycle (declutter — derived at render, NO state writes).** The home feed leads with the
  OPEN decisions. An item created/updated within the recency window (`COMPANION_LIFECYCLE_DAYS`,
  default 3; `0` = off) always shows. Past the window the rule is PROGRESS-based, not time-only: an
  **approved** decision stays visible and its older superseded siblings on the same `group` fold into a
  collapsed **Closed / superseded** shelf; an **open/unresolved** item stays visible (it still needs
  you); a **resolved-but-never-approved** item folds into Closed. Plain **reference**-mode sessions and
  `info` pages go to the `reference` shelf: never the inbox, and **not on the home page at all** —
  they stay in the Home browser and at their own URLs. "Approved" = a round's keep/pick
  verdict, or the latest resolved verdict on the item being an approve-family verdict (approve/keep/
  pick/choose…). All derived at build time from the RESOLVED reply set (`companion-lifecycle.mjs`) —
  replying to an item resets its clock and un-folds it; nothing is written to `archive.json`, and the
  manual Archive/Delete controls are unaffected. The Closed shelf is stamped "derived as of `<now>`" so
  a static file:// snapshot is honest about when its math ran.

## Build, serve, read replies

- **Build:** `node .playdreams/scripts/render-companion-site.mjs` → writes `.playdreams/var/companion/index.html`. Run after any page/round/verdict; hand the path to the user. Add `--notify` when presenting something NEW for review — pings Telegram (if `JEN_TELEGRAM_ENABLED`) so the human knows a round awaits.
- **`--notify` with no channel is LOUD, and there is no fallback.** Telegram is the only push
  surface the harness has. When it's disabled or the send fails, the build prints a multi-line
  `!!! COMPANION NOT NOTIFIED` banner to stderr instead of a one-line skip. **If you see that banner,
  say so in your reply to the user and paste the URL** — the round is otherwise invisible and an
  approval can stall unseen for days. Never report "notified" on a skip.
- **Publishing from a git WORKTREE:** asset refs are project-relative, and the server serves the MAIN
  repo's root — so art that only exists in the worktree 404s. Copy it in as part of the build:
  `node .playdreams/scripts/render-companion-site.mjs --from-worktree <abs worktree root>`. It walks
  the companion sources (pages, sessions, rounds), copies every referenced asset the served root is
  missing (never overwriting one it already has), and prints anything still missing — those WILL 404.
- **Serve (write-back):** `node .playdreams/scripts/companion-serve.mjs` → localhost only; open the printed `http://127.0.0.1:4178/.playdreams/var/companion/index.html`. The page works opened as a plain file too — write-back just goes inert (it copies the reply to the clipboard instead).
- **Keeping it up — the server gets REAPED.** A `run_in_background` server dies with the session or
  agent that started it; this was observed twice within minutes from the **main** session, not only
  from subagents. Pick a launch mode honestly:
  1. **The user runs it in their own terminal** (`node .playdreams/scripts/companion-serve.mjs`) — the
     only mode nothing in the harness can kill. Ask for this when the site must stay up for hours.
  2. **`--detach`** — `node .playdreams/scripts/companion-serve.mjs --detach` re-launches the server in
     its OWN process group with stdio to a log in `.playdreams/var/state/`, waits for it to answer, prints the URL, and exits
     non-zero if it failed to come up. It survives the launching shell being reaped; it does NOT
     survive a machine reboot or a kill of the process itself.
  3. `run_in_background` from the main session — **unreliable**; use only for a few minutes of live review.
- **Never hand over a URL you haven't proven.** `node .playdreams/scripts/companion-serve.mjs --status`
  prints `{alive, pid, port, url, reason}` and exits **1** when the server is not actually serving
  (no record / pid gone — reaped / port not answering). Run it before telling the user to open a link,
  and if it says NOT RUNNING, report the dead server and restart it rather than printing a URL that 404s.
- **Sync live-review vs async notify-and-wait (two modes).** The default round is **async**: publish with `--notify`, the human reviews whenever, replies land in the inbox. During a **large blast-radius change**, a **sync live-review** is highly effective and encouraged: with `companion-serve.mjs` running and the user watching, stream captures in as you make each change and react to real-time feedback (*"still left-aligned"*) — no notify-and-wait round-trip. Reach for it when a wide change needs many quick visual corrections; keep the async round for discrete decisions and when the user isn't watching.
- **Read replies:** `node .playdreams/scripts/decision-companion.mjs --unread` → only replies newer than your cursor, as JSON `{ts, id, scope, ref, verdict, comment}`. Act on each (regenerate, fold a pick into the canonical file, advance a gate), then `--mark-read` to advance the cursor. The SessionStart hook prints an unread banner, so a fresh session never misses the inbox. (`--replies [sinceTs]` lists the RAW, unfolded log for audit.) Replies are an inbox, never the source of truth — on conflict, the canonical contract file wins until the owning agent folds the reply in.
- **Resolved feedback is the canonical reply view.** A reply now carries a stable `id`, and an edit/withdrawal is an additive amendment row (`amends` = the id it edits; `withdrawn` = drop the whole chain; `origin:"composer"` = a general note). `resolveFeedback(readRepliesRaw(...))` in `decision-companion.mjs` folds the append-only log by root chain (latest-by-append-order wins; a withdrawal anywhere drops the root; legacy no-id rows pass through unchanged) — and it, **never** the raw log, is what every renderer + `--unread` + `deriveStatus` consume. `readRepliesRaw()` is audit/history only.
- **"Your feedback" page** (`your-feedback.html`, a fixed Workspace link on Home with a pending-count badge): the aggregated pending set — every non-withdrawn resolved reply as an editable textarea (an "update" posts an `amends` row) + a "withdraw" (posts a `withdrawn` row), plus a persistent "add a note" composer. All ride the same `.review` client + POST `/api/reply` — no new endpoint.
