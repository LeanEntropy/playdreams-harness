<!-- on-demand: shared-asset semantics for the web engine lane's multi-prototype workspace —
copy-vs-import, the provenance manifest format, placeholder-first doctrine. Read before adding any
shared asset, wiring an asset import in a prototype, or generating art for a web-lane prototype.
Source: web engine lane design (2026-07-03), harness source repo. -->
# Shared assets — the web engine lane

Companion to `_web-template-contract.md` (code contract) and `_web-art-sourcing.md` /
`_image-generation.md` (how art gets sourced/generated). This file is the semantics of the
**shared asset library** in the multi-prototype workspace repo (`shared/assets/`) — what goes in
it, how a prototype uses it, and what happens to it on promotion.

## Copy-vs-import

Two different rules for two different kinds of shared thing:

- **Shared code** (`shared/prototype-kit/`) is an npm workspace package — prototypes **import** it
  (`@prototypes/kit`). Ordinary module resolution; a change to the package is live for every
  prototype that imports it.
- **Shared assets** (`shared/assets/`) are **referenced**, not imported through the package system
  — a prototype points at a file in the shared library plus records where it came from (the
  provenance manifest, below). The asset itself still lives in one place; prototypes don't fork
  copies of it while iterating.
- **On promotion** (`/promote --to godot|unity`, design Phase 4), every referenced asset is
  **snapshot-copied** into the rebuild pack. The promoted game is never left pointing back at the
  prototypes workspace.

Why the split: prototypes want to iterate fast and share — ten prototypes reusing the same
placeholder tileset shouldn't carry ten copies, and a fix to a shared sprite should show up
everywhere without a find-and-replace. A promoted game is the opposite: it must be **self-contained
and immutable** — it ships without the prototypes workspace, so nothing it depends on can live
outside its own tree, and nothing upstream can move or delete an asset out from under a shipped
game after the fact.

## Provenance manifest

Every shared asset pack (`shared/assets/<pack>/`) carries a `manifest.json` alongside its files:

```json
{
  "schemaVersion": 1,
  "pack": "placeholder-shapes",
  "assets": [
    {
      "file": "circle-16.png",
      "kind": "sprite",
      "source": "generated",
      "license": "CC0",
      "origin": "generate.mjs",
      "createdAt": "2026-07-03T00:00:00Z"
    }
  ]
}
```

Fields:

- `file` — path relative to the pack directory.
- `kind` — `sprite | audio | texture | model | font`.
- `source` — `generated | web-cc0 | asset-bank | hand-made`.
- `license` — the asset's license (`CC0`, `CC-BY`, etc.). Matches the asset-bank/web-CC0 license
  vocabulary already in use (`_asset-bank.md`, `_web-art-sourcing.md`) — don't invent a new one.
- `origin` — traceability, shaped by `source`: a generator script path (`generated`), the source
  URL (`web-cc0`), the asset-bank pack id (`asset-bank`), or a short note (`hand-made`). For
  Jen-generated art specifically, `origin` is the **prompt hash** (see Placeholder-first, below).
- `createdAt` — ISO 8601.

**Every asset MUST have `source` + `license`.** An asset with no license, or an unclear one, is
refused entry into `shared/assets/` — same license gate `_web-art-sourcing.md` already enforces for
web-fetched art (CC0/public-domain/CC-BY only; skip anything share-alike, non-commercial, or
all-rights-reserved). This is a doctrine rule today; a future write-path script can enforce it
mechanically the same way `jen-fetch-web.mjs` enforces it for single-asset web fetches.

Manifests are written by **whoever adds the asset** — an agent or a human — at the time they add
it. There is no separate registration step and no single owner; the rule is "no asset without a
manifest entry," not "only X may write manifests."

## Placeholder-first doctrine

Every web template ships with **zero binary assets** — the template contract already requires
procedural placeholders generated at boot (`_web-template-contract.md`, `src/render/textures.ts` in
`phaser-vite`). That doesn't change here. A prototype starts on its template's placeholders and
stays there until real art earns its place.

Real (generated) art enters a prototype through exactly one door: the shared library, with a
manifest entry. There is no path where generated art lands directly in a prototype's own
`public/assets/` untracked — if it's real art, it's a shared-library asset first, referenced
second.

Generation itself is **batched and async** — it never blocks the inner edit-play loop (dev-server
HMR, `advanceTime`/`injectInput` iteration). Placeholders keep the loop moving while art generates
in the background; swap-in happens when a batch lands, not synchronously mid-edit.

Generation is **cached**, keyed by the prompt hash: re-requesting the same asset (same prompt,
same params) reuses the existing file instead of regenerating and duplicating it. The prompt hash
is recorded as `origin` in the manifest entry precisely so the cache key and the provenance record
are the same value — a cache lookup is "does any manifest entry have this `origin`?" The actual
`jen-generate` cache implementation (hashing, storage, invalidation) is a later phase; what lands
now is this doctrine plus the manifest shape it depends on.

## Using a shared asset from a prototype (Vite)

Recommended mechanism: reference the shared file with a `new URL(...)` asset import, relative from
the prototype's source file to `shared/assets/`:

```ts
// prototypes/<slug>/src/render/textures.ts
const circleUrl = new URL(
  "../../../../shared/assets/placeholder-shapes/circle-16.png",
  import.meta.url,
).href;

this.load.image("circle", circleUrl);
```

This is Vite's built-in "explicit URL import" pattern — Vite resolves it at build time whether the
target is inside or outside the app root. It is the recommended mechanism (not copying into
`public/assets/`) because:

- **No sync step.** `public/assets/` is static-copied verbatim into `dist/`; keeping a shared asset
  there means either duplicating the file per prototype or scripting a copy that can drift from the
  source. `new URL(...)` reads the shared file directly — one copy, always current.
- **It resolves outside the project root in this exact layout, verified.** This workspace is npm
  workspaces (root `package.json` has a `workspaces` field); Vite auto-detects that root as the
  dev-server's allowed filesystem root, and `shared/` is a sibling workspace under it — so both
  `vite build` (reads the file directly, no fs restriction applies at build time) and `vite dev`
  (serves it under `/@fs/…`, permitted because it's inside the detected workspace root) work
  without any extra `server.fs.allow` config. Tested: a throwaway prototype copy referencing
  `shared/assets/placeholder-shapes/circle-16.png` this way built cleanly with `vite build`.
- **Matches the copy-vs-import rule above.** The prototype references the shared file in place;
  promotion is the only step that snapshot-copies it, and it copies a real file that already has a
  manifest entry to draw provenance from — not a `public/assets/` copy nobody tracked back to a
  source.

Don't copy a shared asset into a prototype's own `public/assets/` as the default move. That folder
is still the right place for a prototype's **own** one-off binary assets that were never shared and
never will be (per the template contract) — it just isn't how you reach into `shared/assets/`.
