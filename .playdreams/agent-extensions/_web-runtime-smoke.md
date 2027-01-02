# Web runtime render smoke (orchestrator-run, Playwright MCP)

An HTML5 export that **builds** can still fail to **boot**: COOP/COEP missing,
wrong `.wasm`/`.pck` MIME, `SharedArrayBuffer is not defined`, or a JS exception
on load. Headless boot-smoke (GUT) runs in the engine and cannot see any of these
browser-only failures. This check closes that gap for the **web** target.

**When:** the project declares `web` in `scope-state.targets` and you're verifying
a visible feature in-browser. It complements (does not replace) the headless
runtime gate — validate + boot-smoke + GUT stay the merge gates; this is the
in-browser render check for web builds. **Orchestrator-run**, because Playwright
MCP needs a live browser — it is **not** a `node:test` unit test.

## Procedure

1. **Export the Web build** (must succeed first):
   ```
   node .playdreams/scripts/export-smoke.mjs .
   ```
   or directly: `<godot> --headless --path <project> --export-debug Web <project>/.export/web/index.html`
   (the output folder must already exist — `export-smoke.mjs` creates it).

   `export-smoke.mjs` builds only the targets this project **declares** in `scope-state.targets` that
   are also buildable on this box, and reports through the shared verdict contract (`verdict.mjs`) —
   "nothing built" is never a pass. Two cases come back `unverifiable`, not `ok:true`: no `targets`
   declared in scope-state at all (the harness assumes none by default), or every declared target
   skipped as not-buildable-on-this-box (e.g. no export templates installed). The verdict line reads
   `N of M declared target(s) built` — confirm `web` is actually among the `N` built before trusting
   the export as real.

2. **Serve it with COOP/COEP** (these headers are what enable `SharedArrayBuffer`,
   which the Godot web runtime needs). Reuse the Companion server, pointed at the
   export dir, with the site build skipped:
   ```
   node .playdreams/scripts/companion-serve.mjs --root <project>/.export/web --no-build --port 4178
   ```
   It already sends `Cross-Origin-Opener-Policy: same-origin` +
   `Cross-Origin-Embedder-Policy: require-corp` and the correct `.wasm`/`.pck` MIME.

3. **Navigate** (Playwright MCP): `browser_navigate` → `http://127.0.0.1:4178/index.html`.
   Give the wasm a moment to fetch and the engine to boot (`browser_wait_for`).

4. **Read the console** (Playwright MCP): `browser_console_messages`. **FAIL** on any of:
   - an uncaught error / unhandled rejection,
   - `SharedArrayBuffer is not defined` (COOP/COEP not applied),
   - a failed `.wasm` / `.pck` fetch (404 / wrong MIME),
   - any Godot `ERROR:` / `SCRIPT ERROR:` line surfaced to the console.

5. **Capture** (Playwright MCP): `browser_take_screenshot` → hand the path to Jen for
   the visual verdict against `art-direction.json` (same as the boot-smoke capture loop).

6. **Stop the server** when done.

## Canvas shape — portrait game in a landscape browser

Godot's default web export shell sets `canvas_resize_policy=2` (**Adaptive** — the canvas fills the
whole browser viewport). With stretch `aspect=expand`, a **landscape desktop browser** therefore renders
the game landscape-wide, so a portrait-authored board is centered in a huge horizontal expanse and looks
tiny. `expand` itself is correct and needs **no change** — it fills whatever aspect the canvas has; the
problem is the *canvas* aspect, not the stretch mode.

**Fix in the export shell, not the game:** constrain the canvas element to a **portrait box (≤ 3:4)**,
centered, with a decorative surround filling the rest of the page. Then `expand` fills that portrait box
correctly — same layout the mobile build shows. In the (auto-generated) web preset's HTML shell, cap the
canvas via CSS (max-width/aspect-ratio, `margin: auto`) and give the page body the surround; do not touch
`aspect`. Nailing the **widest supported ratio (~3:4, tablet)** as the canvas box doubles as the web
play-area shape — the same widest ratio the responsive-layout matrix targets
(`engines/godot/agent-extensions/_godot-responsive-layout.md`). Re-run the render smoke after: a
landscape browser should now show the portrait game centered in its surround, board full-size.

## Notes

- Optional, never an automated gate — it requires the live browser. Run it for
  web-target projects after the headless gates are green, especially before a
  staging deploy.
- A green headless boot-smoke + a red web-runtime-smoke means a web-only failure
  (almost always COOP/COEP or MIME) — check the serve headers first.
