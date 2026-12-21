---
name: inspiration
description: Jen's protocol for proposing creative directions without averaging to the obvious — Prime, Widen (seeded wildcard cards), Choose (2 to 5 mutually exclusive directions plus discards), Board. Run before every proposal of looks or directions — Gate A art direction, UI concepts, a VFX plan — and whenever the user asks for inspiration, a moodboard or "something less generic".
---
<!-- GENERATED from .playdreams/skills/inspiration/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Inspiration

Asked for inspiration, an agent averages: the most typical answer for the brief. This protocol
trades that for four phases and leaves a record the orchestrator checks.

## 1. Prime (before any search)

Write down: **Locked** (constraints that cannot move), **Open** (the one axis up for decision),
**Hit** (a checkable sentence: "regions read apart in grayscale", not "feels premium"), and **both
reflexes** — the obvious answer and the answer of someone merely avoiding it. Both are out. Run the
literal query once and keep it as the **baseline** to beat.

## 2. Widen

- **Randomize the operator, never the subject.** Operators: constraint inversion (drop or negate one
  unstated rule), constraint injection (add one arbitrary obligation), bisociation (collide with a
  rule-rich far frame), blend, purpose over surface (hold the function, change the mechanism), nth
  association (ban the top three associates by name).
- **Draw wildcards, don't invent them:** `node .playdreams/scripts/jen-wildcard.mjs --count 4 --json`.
  Use each card as a lens on the SAME subject.
- **Ask yourself for a distribution:** write 5 to 10 candidates with your own likelihood estimate,
  discard the head out loud, build options from below it.
- Lanes: the user's three loves and one hate (ask; unattended, take them from the brief), the
  project's own assets, the CC0 Assets Library, the open web.
- **Look at every reference, never just read about it** (research rule, binding): open the images
  with Read, extract and open video frames (`video-read`), open image-search results as images. List
  what you opened in the record's `visualSources.examined`. None reachable → stop and tell the user;
  text-only solely on their explicit words (`visualSources.textOnlyApprovedByUser`). How:
  `_art-direction.md` § Visual references.

## 3. Choose

- Name the **axis**, then 2 to 5 **positions** on it (3 or 4 by default). Each direction: title,
  position, intent, 2 or 3 references, **wins for** (its constituency), **fails when**, and **gives
  up** (what picking it rules out). An option that gives up nothing is not an option.
- **No decoys:** delete any option worse than another on every stated dimension.
- **Show the discards** and why, and offer an **escape hatch** ("none of these: say what is missing").
- Unattended: pick the option that best meets the Hit line, say why, mark it provisional.

## 4. Board

The pick becomes a board of 3 to 6 references, each with a job (light, colour, composition,
material, shape, subject, environment). One lighting world per board. Anti-references are tagged.

## Record and check (structural)

Write `.playdreams/var/jen/inspiration/<slug>.json` (shape: `.playdreams/ui-schemas/inspiration-schema.json`;
`surface` is `art-direction`, `ui-concept`, `vfx-plan` or `other`), then run
`node .playdreams/scripts/jen-inspiration-check.mjs <record.json>` until it passes (it fails directions
that cite `references` with no existing image/frame in `visualSources`). Present directions only after
it passes, naming the visuals examined. Before Gate A the orchestrator runs
`jen-inspiration-check.mjs --surface art-direction`.

Adapted from scenario-labs/skills `skills/scenario-inspiration` (MIT, (c) 2026 Scenario).
