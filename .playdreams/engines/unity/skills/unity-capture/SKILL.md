---
name: unity-capture
description: Capture a Unity 6 Game View screenshot via the Unity MCP to verify a visible feature; guards stale frames; returns the PNG path for Jen. Run after the PlayMode smoke passes on a visible Unity feature.
---

# Unity capture

The Unity analog of the Godot screenshot loop (`capture-screenshot` / `run-capture.mjs`).
It drives the **running Unity editor** through the `unity` MCP to render the Game
View, captures a PNG, and hands it to **Jen** for a verdict against
`.playdreams/var/jen/art-direction.json` — exactly like the Godot loop hands `pngPath` to Jen.

## When to use
- After the implementation dispatch (or Jen) builds a **visible** Unity feature: a UGUI screen,
  in-scene layout, sprite/material, effect.
- NOT for pure logic — that's `unity-validate` + tests.
- Only when `config.json` engine is **unity**. For Godot use `capture-screenshot`.

## Preconditions
Same as `unity-validate`: engine is **unity**, the **Unity editor is open**, and the
`unity` MCP is reachable (its tools are in your tool list). If the bridge isn't connected,
report it as infrastructure and stop — never a feature failure.

## Steps
**Play mode goes through the wrapper**, which picks the tool the installed plugin lists (RQL on
plugin 1.0+): `node .playdreams/engines/unity/mcp-wrap/cli.mjs play-state enter|exit|get --path
<unityProjectDir>`. Open the real scene first with `rql-mutate`
`editor | call OpenScene("Assets/…/Main.unity")`. `screenshot-game-view` is hidden in 1.x+ but
runs when called by name; its PNG is base64 in `content[].data` (`type:"image"`).

1. **Run `unity-validate` first** — never screenshot a project that doesn't compile.
2. **Enter play mode** — `cli.mjs play-state enter --path <unityProjectDir>`. This triggers a domain reload, so immediately run
   `node .playdreams/engines/unity/mcp-wrap/cli.mjs wait-for-ready --path <unityProjectDir> --timeout 60000`
   (`<unityProjectDir>` = `<repo root>/<config.unityProjectDir>`, default `.`) before the
   next call. It runs the project-local `unity-mcp-cli` from `.playdreams/mcp-external`
   (PATH only as the labelled fallback) — never call a bare `unity-mcp-cli`.
3. **Drive to the target state** — set the screen / construct the state directly via
   `csharp-exec` (older plugins: `script-execute`; param is `csharpCode`; `isMethodBody:true` wraps a `void Main()`
   so you can't `return` — `Debug.Log(...)` and read it back). The **runtime scene
   state is the source of truth** — query it, don't assume.
4. **Verify it's live, not paused** — `cli.mjs play-state get` must report
   `isPlaying: true` AND `isPaused: false`. A paused
   or unfocused editor returns **stale, byte-identical** screenshots.
5. **Force a fresh render** — in a `csharp-exec` call:
   `Canvas.ForceUpdateCanvases(); UnityEditorInternal.InternalEditorUtility.RepaintAllViews();`
6. **Capture** — call the MCP `screenshot-game-view` tool; save the PNG under
   `screenshots/<label>.png` and note the returned absolute path. (The reported image
   size is the *actual* Game View resolution, not your requested dimensions.) Then run the
   same blank/low-variance **pixel-floor** check the Godot capture gate uses (`judgePngFile`
   in `.playdreams/scripts/pixel-verdict.mjs`, zero-dep decode via `png-codec.mjs`) — reject a
   near-empty or near-uniform frame before handing to Jen (a black/empty frame is a failed
   capture, distinct from the stale-frame check in step 4).
7. **Record the capture (MANDATORY — never hand-write the record).** The turn-end gate reads
   `.playdreams/var/state/feature-verify.json`; Unity has no Node runner, so the wrap-CLI authors the
   record from the ACTUAL PNG:
   ```bash
   node .playdreams/scripts/unity-verify-record.mjs --png "<absolute pngPath>"
   ```
   It re-decodes the file, runs the same pixel floor as step 6, and writes the `capture` section
   stamped with the active `feature.id` + the run time. **Fails closed:** a blank/undecodable frame
   records NOTHING and exits 1 — so a black screenshot can never read as a verified capture. (The gate
   also re-judges the recorded PNG at turn end, so a path that goes stale/blank later still fails.)
8. **Exit play mode** when done (`cli.mjs play-state exit`), then `wait-for-ready`.

## Hand to Jen
Report the returned **absolute PNG path** (and the play-mode state you verified). The
orchestrator hands that path to **Jen** for a verdict vs `art-direction.json`; on
reject, fix dispatches spend the per-feature fix budget (default 3, ledger-enforced;
exhausted → stop and ask) — identical to the Godot visual loop.
Jen's verdict is the **Visual Scorecard** (`ART_ETHOS.md`) — same rubric as the Godot loop. Jen records it
with `node .playdreams/scripts/jen-verdict.mjs --verdict accepted|rejected --png <capture pngPath> --feature <id>` — when a started feature changed Jen-class files, the turn-end gate blocks `done` until an
accepted verdict on the current UI is recorded (`_art-direction.md` § Recording the verdict).

## Output
- **PASS** — screenshot captured at a verified `isPlaying && !isPaused` state; include
  the absolute `pngPath`. Hand to Jen.
- **STALE** — repeated calls return identical bytes despite changed scene state: the
  editor is paused/unfocused/modal-blocked. Re-check play state, force a repaint, or
  ask the user to click into the Game View. Trust the runtime scene query over the
  image when they disagree.
- **UNAVAILABLE** — editor not open / bridge not connected. Report as infrastructure.

## Gotchas
- **No element-rects sidecar yet.** The Godot and web runners write `<name>.rects.json` (text rects,
  font px, colour) for `mobile-ui-check.mjs capture`; Unity does not, so text-over-image contrast is
  unverifiable on a Unity capture and stays in the visual verdict.
- **Runtime `csharp-exec` changes vanish at play-mode exit** — they mutate the
  scene instance, not the prefab. To persist, bake into the prefab via an idempotent
  editor menu item (`PrefabUtility.LoadPrefabContents` → mutate → `SaveAsPrefabAsset`).
- Take the exact MCP tool names from your tool list — they vary by package version.
