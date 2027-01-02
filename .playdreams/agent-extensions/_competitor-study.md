<!-- on-demand: how Jen, Civi and Dani study competitors — every screen of 3 to 5 of them, compared
to separate category convention from a deliberate choice, stopped at saturation, ending in a
patterns.md board that pattern-check.mjs board validates. Read before any competitor or reference
study (a screen, a flow, a feature, a store page). -->
# Competitor study — copy the pattern, not the pixels

A study answers one question ("how do match-3 shops present offers?", "what does a store page of a
cosy builder lead with?"). It ends in a board the next decision can cite, not a mood.

## The method

1. **Pick 3 to 5 competitors** that answer the question: the category leaders plus one outlier. Fewer
   than 3 cannot tell a convention from one studio's habit; more than 5 is cost without new signal.
2. **Study every screen of the flow in question, for each competitor.** Save each one as an image
   in the board (below) and open it with Read before you write a word about it (the visuals-first
   rule, `_art-direction.md` § Visual references). A text description of a screen is not a screen.
   pd-gdk reference screens count: `gdk-reference-screens.mjs <saved genre details> --fetch`.
3. **Compare across competitors, not within one.** A thing most of them do is **convention** (table
   stakes: leaving it out costs you). A thing one or two do is a **deliberate choice** (an edge
   feature: a reason to look closer, never a default). A thing that hurts players in several is a
   **common weakness** (your opening).
4. **Stop at saturation.** Keep adding screens until the last 3 changed no conclusion; record that
   count. Stopping earlier is guessing, going on is waste.
5. **Write the board's patterns.md** (template below) and run
   `node .playdreams/scripts/pattern-check.mjs board <board dir>` until it passes.

## Where the board lives (single-writer)

`.playdreams/var/<owner>/refs/<study>/` — Jen `var/jen/refs/`, Civi `var/civi/refs/`, Dani
`var/dani/refs/`. Each owner's `var/<owner>/` is already that owner's single-write path, so the
ownership guard covers the boards with no new rule, and the references stay out of the game
directory (they never ship in a build). Inside a board: `patterns.md`, `CREDITS.md` (source and
licence per competitor), and one folder per competitor slug holding its screens. Another owner
reads a board, never writes it; ask its owner via `nextSteps`.

## patterns.md template

```markdown
# <Study question>

## Competitors
- <slug> — <Game name> (<n> screens)

## Table stakes
- <what more than half of them do> [<slug>, <slug>]

## Edge features
- <what at least one but not all of them do, and why it may be deliberate> [<slug>]

## Common weaknesses
- <what hurts players, and where it was seen> [<slug>, <slug>]

## Saturation
Stopped after <N> screens; the last <K> changed no conclusion.
```

What the check enforces: 3 to 5 competitors, each claiming exactly as many screens as its folder
holds images; every item cites competitor slugs in a trailing `[...]`; a table-stakes item is cited
by more than half the competitors, an edge feature by at least one but not all, a weakness by at
least one; the saturation `<N>` equals the images on the board; `CREDITS.md` names every slug.
`<K>` of 3 or more is the method's rule, judged, not checked.

## Using a board

- **Jen:** a per-screen pattern spec (`ui-concept-generation` Step 1.6) cites board screens as
  `refs:<study>/<slug>/<file>` sources; its `pattern_not_pixels.must_differ` names what the
  board's competitors share that this game must not copy (art, palette, frames, characters).
- **Civi:** table stakes become feature-spec requirements; an edge feature enters the GDD only as a
  deliberate pillar choice; a common weakness is a candidate differentiator.
- **Dani:** table stakes set the store-page floor; edge features and weaknesses feed positioning.
