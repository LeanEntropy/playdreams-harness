# THE MATERIALITY RULE — a game may not exist only at runtime

Read on demand. The always-on doctrine carries at most a pointer to this file, because doctrine is
loaded into every session of every project and has a byte budget.

**Director, 2026-08-15, verbatim:**

> "Screens must be scenes. popups must be scenes. Gameplay objects must be saved as objects files.
> textures must be saved as images. A game *cannot* be something only generated in runtime! Levels
> should be saved as parameters that can be edited. UI elements and icons must be saved as images or
> scenes or prefabs. a HUD must be saved as a scene or prefab. This is a RULE for every time you
> generate parts of a game or a full one from images and video, and certainly true for the whole
> /start-from-reference workflow."

It is a rule for **Godot, Unity and Web alike**.

| Thing | Must exist on disk as | Godot | Unity | Web |
|---|---|---|---|---|
| Screen, popup, HUD | a scene / prefab | `.tscn` `.scn` | `.prefab` / `.unity` | serialised scene or DOM description (`.json` / `.html`) |
| Gameplay object | an object file | `.tscn` / `.tres` | `.prefab` / `.asset` | sprite + object descriptor (JSON) |
| Texture, icon, UI element | an image (or scene / prefab) | `.png` etc | `.png` etc | image file |
| Level | **editable parameters, not code** | `.tres` / `.json` / `.csv` | `.asset` / data | JSON |

The authoritative copy of that table is `ENGINE_ARTIFACTS` in `materiality.mjs` — one concept table,
three engines. The rule is engine-agnostic; only its spellings differ.

**Procedural generation stays legal — AT AUTHOR TIME.** Generate, then **bake to disk and commit the
result**. The generator remains the regeneration source; it must not be the only place the asset
lives. A re-runnable, idempotent bake tool is the sanctioned shape, and `materiality-gate.mjs`
exempts producers by name and by content precisely so the fix is never blocked.

**Why it is a rule and not a preference.** It was violated completely on the R&D run that produced
this file, and every gate passed: two stub scene files, zero data resources, zero textures, every
mesh, material, gameplay piece and screen constructed in script at launch, and the editor scene tree
empty until play. Nothing was inspectable, nothing tweakable, no artist or designer could
contribute, and the only way to see the game was to run it and take a screenshot.

## ONE visual-asset directory, and it is `art/`

`assets/`, `sprites/`, `textures/`, `images/` must **not** exist beside it. If wanted at all they are
*subdirectories*: `art/textures/`, `art/materials/`, `art/ui/`.

`art` and not `assets` because **Unity's project root is mandatorily `Assets/`**, so an `assets/`
convention produces `Assets/assets/`. `art/` composes cleanly on all three engines and is already the
harness's vocabulary (the art director; `art-direction.json`).

Resolved per engine against `config.gameDir`: Godot `<gameDir>/art` · Unity `<gameDir>/Assets/art` ·
Web `<gameDir>/art`. A visual-asset root **outside the engine project is also a violation** — Godot
imports only under `res://`, so the engine cannot see it.

## How it is enforced — three blocking points, not a document

```
node .playdreams/scripts/materiality.mjs [--root <dir>] [--docs <dir>] [--json <out>]
```

Exits 0 only when every concept is satisfied; an unrecognised flag exits 2. Each concept prints
`[V]` satisfied, `[X]` violated or `[?]` undetermined, and the summary line names the engine, the
`gameDir` and the file/scene/object/image counts the walk actually found.

Expectations are **derived, never listed**: the screens and popups come from the screens flowchart's
own inventory table, the gameplay-object families from the GDD's `Piece` / `Piece family` tables, the
level count from the level reference table. A hardcoded list would drift from the design and, worse,
would make the check pass for a game it had never read.

1. **`workRemaining`** — every violation is outstanding work (`materialityWork` feeds
   `reference-work.mjs`), so `reference-stages.mjs` reports **`mayFinish: false`** while the rule is
   broken.
2. **`reference-route.mjs`** — the `materiality` row is a declared check with **no `needs`**, so
   there is no argument to omit and no way for it to degrade into a silent N/A. It is in
   `COMPLETION_CHECKS` (`reference-vocabulary.mjs`), so a failure makes the route result `ok: false`
   and `mayClaimVerified: false`, and completion becomes unreachable.
3. **`materiality-gate.mjs`** (PreToolUse) — denies three classes of write: a **completion record**
   while the rule is violated (the route result, and the feature/release verify records); a file
   under a **second visual-asset root**; and game code adding **more runtime-built visuals** for a
   screen, popup or piece family the design names and the build has no artifact for. Bake producers,
   tests, the harness, design documents, and the scene/prefab/image the gate is asking for are never
   gated — the way out is always open.

**What a match proves, and what it does not.** A concept is satisfied when an artifact of the right
KIND exists whose path carries the thing's NAME. That is a presence check — it cannot tell a real
scene from a one-node stub. It catches the failure that actually happened: a screen the design names
with no scene file anywhere. Whether the screen is built out of the *right parts* and *looks like*
the reference is the sibling rule's question — `_ui-fidelity.md`.

**Fail closed, everywhere.** An unknown engine, no engine project under `config.gameDir`, a design
document that cannot be found or whose table cannot be parsed, and an enumeration that came out empty
are each `unknown`, and `unknown` is a **violation, never an exemption**. The shape being refused is
real and shipped more than once: a gate that opened with `if (!isEngineProject) return {block:false}`
sat inert for a whole project's life, disarmed by the exact condition it existed to catch; a perf
gate read `{}` budgets and asserted nothing. The single property this check must have is that
**"nothing was checked" can never look like "everything passed."**

> `materiality.mjs` reports `status: "unknown"` as a **public status**, printed `[?]`, and counts it
> among the violations. Its sibling `ui-fidelity.mjs` deliberately does not — it normalises
> undetermined to `status: "violated"` with `epistemic: "unknown"` beside it, so a consumer reading
> only the status field still gets the blocking answer. If you write a new consumer of this report,
> treat `unknown` as blocking; do not assume the sibling's shape.

**The one narrow exemption**, stated so it is not mistaken for a loophole: a screen the design records
as `[unknown]` — never filmed, never opened, possibly not a screen at all — is **excluded and
reported** (`excluded[]`, printed `[-]`), not demanded. Requiring a scene for something nobody has
established exists would be an invented requirement, the failure the absence list exists against. And
a concept that is a *partition* of a successfully-read enumeration may legitimately be empty (a game
whose flowchart names no popups owes no popup scenes); a source that could not be read never may.
